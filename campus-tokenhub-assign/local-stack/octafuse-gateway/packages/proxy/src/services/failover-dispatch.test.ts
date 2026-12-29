import { beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import type { GatewayRepositories } from '@octafuse/core';
import type { RouteResult } from './model-router';
import { EMPTY_USAGE, textStreamDispatchOptions } from './proxy';
import { failoverDispatch, isSuccessfulDispatchResponse } from './failover-dispatch';
import { UPSTREAM_HEADERS_TIMEOUT_MESSAGE_PREFIX } from './egress/upstream-fetch-timeout';
import { RequestTimingCollector } from './request-timing';
import {
	hasProviderCircuitEntryForTests,
	isProviderCircuitOpen,
	markProviderFailure,
	resetProviderCircuitStateForTests,
} from './provider-circuit-breaker';

function makeRoute(providerId: string, overrides: Partial<RouteResult> = {}): RouteResult {
	return {
		targetId: `target-${providerId}`,
		modelSurfaceId: null,
		routePoolId: 'pool-1',
		providerId,
		providerName: providerId,
		providerModelName: 'model-x',
		upstreamProtocol: 'openai',
		upstreamOperation: 'chat',
		adapter: 'passthrough',
		providerEndpoints: { openai: { base: 'https://example.com/v1' } },
		providerApiKey: `sk-${providerId}`,
		priceOverrideRaw: null,
		routeMeteredProfileJson: null,
		routeChargedProfileJson: null,
		customParams: null,
		routeGroup: 'default',
		routePriority: 0,
		routeWeight: 1,
		providerKeyId: providerId,
		providerKeyLabel: providerId,
		providerKeyFingerprint: `…${providerId.slice(-4)}`,
		...overrides,
	};
}

const emptyRepos = {} as GatewayRepositories;

const defaultOptions = {
	affinityKey: 'u|m|default|openai',
	tierKeyPrefix: 'm|default|openai',
	strategy: 'weight_priority' as const,
};

beforeEach(() => {
	resetProviderCircuitStateForTests();
});

describe('dispatch success response', () => {
	it('accepts Cloudflare WebSocket 101 responses in addition to HTTP 2xx', () => {
		assert.equal(
			isSuccessfulDispatchResponse({
				ok: false,
				status: 101,
				webSocket: {},
			} as Response),
			true
		);
	});
});

describe('failoverDispatch — all providers unavailable', () => {
	it('returns 429 + Retry-After when every provider is circuit-open (no upstream dispatch)', async () => {
		markProviderFailure('p1', 'rate_limit', 5_000);
		const dispatch = mock.fn();
		const routes = [makeRoute('p1')];

		const result = await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);

		assert.equal(dispatch.mock.callCount(), 0);
		assert.equal(result.response.status, 429);
		assert.ok(result.response.headers.get('Retry-After'));
		const retryAfter = Number(result.response.headers.get('Retry-After'));
		assert.ok(retryAfter > 0);
		assert.ok(retryAfter <= 5);
		const body = (await result.response.json()) as {
			error: { code: string; retry_after_seconds: number; message: string };
		};
		assert.equal(body.error.code, 'circuit.upstream_capacity_exhausted');
		assert.equal(body.error.retry_after_seconds, retryAfter);
		assert.match(body.error.message, /providers are cooling down/i);
		assert.equal(result.suppressErrorAlert, true);
		assert.deepEqual(result.circuitEvents, []);
	});

	it('dispatches when at least one provider is eligible', async () => {
		const dispatch = mock.fn(async () => ({
			response: new Response('ok', { status: 200 }),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
		}));
		const routes = [makeRoute('p1')];

		const result = await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);

		assert.equal(dispatch.mock.callCount(), 1);
		assert.equal(result.response.status, 200);
	});

	it('accepts mixed protocol targets for an adapter-backed surface', async () => {
		const dispatch = mock.fn(async () => ({
			response: new Response('ok', { status: 200 }),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
		}));
		const routes = [
			makeRoute('dashscope', {
				upstreamProtocol: 'dashscope',
				providerEndpoints: {
					dashscope: { base: 'https://workspace.example/api/v1' },
				},
			}),
		];

		const result = await failoverDispatch(
			emptyRepos,
			routes,
			['openai', 'dashscope'],
			dispatch,
			undefined,
			defaultOptions
		);

		assert.equal(dispatch.mock.callCount(), 1);
		assert.equal(result.chosenRoute.upstreamProtocol, 'dashscope');
	});

	it('returns 404 gateway.no_route when no routes match the expected protocol', async () => {
		const dispatch = mock.fn();
		const routes = [
			makeRoute('anthropic', {
				upstreamProtocol: 'anthropic',
				providerEndpoints: {
					anthropic: { base: 'https://example.com' },
				},
			}),
		];

		const result = await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);

		assert.equal(dispatch.mock.callCount(), 0);
		assert.equal(result.response.status, 404);
		assert.equal(result.response.headers.get('X-OctaFuse-Error-Code'), 'gateway.no_route');
		const body = (await result.response.json()) as { error: string; code: string };
		assert.equal(body.error, 'No available route');
		assert.equal(body.code, 'gateway.no_route');
	});

	it('returns 404 gateway.no_route when the candidate list is empty', async () => {
		const dispatch = mock.fn();
		const result = await failoverDispatch(emptyRepos, [], 'openai', dispatch, undefined, defaultOptions);

		assert.equal(dispatch.mock.callCount(), 0);
		assert.equal(result.response.status, 404);
		const body = (await result.response.json()) as { error: string; code: string };
		assert.equal(body.error, 'No available route');
		assert.equal(body.code, 'gateway.no_route');
	});
});

describe('failoverDispatch — image abort (no failover)', () => {
	it('does not try next provider when meta.imageAbortReason is client_abort', async () => {
		const dispatch = mock.fn(async () => ({
			response: new Response(
				JSON.stringify({
					error: { message: 'cancelled', abort_reason: 'client_abort' },
				}),
				{ status: 504 }
			),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
			meta: { imageAbortReason: 'client_abort' as const, parsedBody: { error: {} }, imageUsage: null },
		}));
		const routes = [makeRoute('p1'), makeRoute('p2')];

		const result = await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);

		assert.equal(dispatch.mock.callCount(), 1);
		assert.equal(result.response.status, 504);
		assert.equal(result.meta?.imageAbortReason, 'client_abort');
	});

	it('does not try next provider when meta.imageAbortReason is gateway_timeout', async () => {
		const dispatch = mock.fn(async () => ({
			response: new Response(
				JSON.stringify({
					error: { message: 'timeout', abort_reason: 'gateway_timeout' },
				}),
				{ status: 504 }
			),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
			meta: {
				imageAbortReason: 'gateway_timeout' as const,
				parsedBody: { error: {} },
				imageUsage: null,
			},
		}));
		const routes = [makeRoute('p1'), makeRoute('p2')];

		const result = await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);

		assert.equal(dispatch.mock.callCount(), 1);
		assert.equal(result.response.status, 504);
	});

	it('still retries ordinary 504 without imageAbortReason', async () => {
		let calls = 0;
		const dispatch = mock.fn(async () => {
			calls += 1;
			if (calls === 1) {
				return {
					response: new Response('gateway timeout', { status: 504 }),
					usagePromise: Promise.resolve(EMPTY_USAGE),
					upstreamRequestId: null,
				};
			}
			return {
				response: new Response('ok', { status: 200 }),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
			};
		});
		const routes = [makeRoute('p1'), makeRoute('p2')];

		const result = await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);

		assert.equal(dispatch.mock.callCount(), 2);
		assert.equal(result.response.status, 200);
	});
});

describe('failoverDispatch — soft server failures', () => {
	it('does not open circuit after upstream 524 so the next request still dispatches', async () => {
		let calls = 0;
		const dispatch = mock.fn(async () => {
			calls += 1;
			if (calls === 1) {
				return {
					response: new Response('timeout', { status: 524 }),
					usagePromise: Promise.resolve(EMPTY_USAGE),
					upstreamRequestId: null,
				};
			}
			return {
				response: new Response('ok', { status: 200 }),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
			};
		});
		const routes = [makeRoute('p1')];

		const first = await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);
		assert.equal(first.response.status, 524);
		assert.equal(isProviderCircuitOpen('p1'), false);
		assert.equal(isProviderCircuitOpen('p1', Date.now(), 'model-x'), false);

		const second = await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);
		assert.equal(dispatch.mock.callCount(), 2);
		assert.equal(second.response.status, 200);
	});

	it('does not open circuit after fetch failure so the next request still dispatches', async () => {
		let calls = 0;
		const dispatch = mock.fn(async () => {
			calls += 1;
			if (calls === 1) throw new Error('network reset');
			return {
				response: new Response('ok', { status: 200 }),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
			};
		});
		const routes = [makeRoute('p1')];

		const first = await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);
		assert.equal(first.response.status, 502);
		assert.equal(isProviderCircuitOpen('p1'), false);
		assert.equal(isProviderCircuitOpen('p1', Date.now(), 'model-x'), false);

		const second = await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);
		assert.equal(dispatch.mock.callCount(), 2);
		assert.equal(second.response.status, 200);
	});

	it('does not block the next request after a single ordinary 5xx', async () => {
		let calls = 0;
		const dispatch = mock.fn(async () => {
			calls += 1;
			if (calls === 1) {
				return {
					response: new Response('error', { status: 503 }),
					usagePromise: Promise.resolve(EMPTY_USAGE),
					upstreamRequestId: null,
				};
			}
			return {
				response: new Response('ok', { status: 200 }),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
			};
		});
		const routes = [makeRoute('p1')];

		const first = await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);
		assert.equal(first.response.status, 503);
		assert.equal(isProviderCircuitOpen('p1'), false);
		assert.equal(isProviderCircuitOpen('p1', Date.now(), 'model-x'), false);

		const second = await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);
		assert.equal(dispatch.mock.callCount(), 2);
		assert.equal(second.response.status, 200);
	});

	it('returns 429 after three consecutive ordinary 5xx failures exhaust the only provider', async () => {
		const dispatch = mock.fn(async () => ({
			response: new Response('error', { status: 500 }),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
		}));
		const routes = [makeRoute('p1')];

		await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);
		await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);
		await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);

		const blocked = await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);
		assert.equal(dispatch.mock.callCount(), 3);
		assert.equal(blocked.response.status, 429);
		assert.equal(isProviderCircuitOpen('p1'), true);
		assert.equal(hasProviderCircuitEntryForTests('p1', 'model-x'), false);
		assert.equal(blocked.suppressErrorAlert, true);
	});

	it('records provider circuit event when upstream 429 opens circuit', async () => {
		const dispatch = mock.fn(async () => ({
			response: new Response('rate limited', { status: 429 }),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
		}));
		const routes = [makeRoute('p1')];

		const result = await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);

		assert.equal(result.response.status, 429);
		assert.equal(result.circuitEvents.length, 1);
		assert.equal(result.circuitEvents[0]?.kind, 'provider');
		assert.equal((result.circuitEvents[0] as { providerId: string }).providerId, 'p1');
		assert.equal(result.circuitEvents[0]?.failureKind, 'rate_limit');
		assert.equal(result.circuitEvents[0]?.openedOrExtended, true);
		assert.equal(result.suppressErrorAlert, false);
	});

	it('skips same providerId mid-request after first target opens circuit', async () => {
		let calls = 0;
		const dispatch = mock.fn(async (route: RouteResult) => {
			calls += 1;
			if (calls === 1) {
				return {
					response: new Response('rate limited', {
						status: 429,
						headers: { 'Retry-After': '30' },
					}),
					usagePromise: Promise.resolve(EMPTY_USAGE),
					upstreamRequestId: null,
				};
			}
			return {
				response: new Response('ok', { status: 200 }),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
			};
		});
		// Two targets on same provider, then a different provider
		const routes = [
			makeRoute('p1', { targetId: 't1', routePriority: 10 }),
			makeRoute('p1', { targetId: 't2', routePriority: 10 }),
			makeRoute('p2', { targetId: 't3', routePriority: 1 }),
		];

		const result = await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);

		assert.equal(dispatch.mock.callCount(), 2);
		assert.equal(result.response.status, 200);
		assert.equal(result.chosenRoute.providerId, 'p2');
		// 429 按模型键熔断：供应商键未写，模型键打开
		assert.equal(isProviderCircuitOpen('p1'), false);
		assert.equal(isProviderCircuitOpen('p1', Date.now(), 'model-x'), true);
	});

	it('failovers across providers in priority order', async () => {
		const seen: string[] = [];
		const dispatch = mock.fn(async (route: RouteResult) => {
			seen.push(route.providerId);
			if (route.providerId === 'high') {
				return {
					response: new Response('error', { status: 503 }),
					usagePromise: Promise.resolve(EMPTY_USAGE),
					upstreamRequestId: null,
				};
			}
			return {
				response: new Response('ok', { status: 200 }),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
			};
		});
		const routes = [makeRoute('low', { routePriority: 1 }), makeRoute('high', { routePriority: 10 })];

		const result = await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);

		assert.deepEqual(seen, ['high', 'low']);
		assert.equal(result.response.status, 200);
		assert.equal(result.chosenRoute.providerId, 'low');
	});
});

describe('failoverDispatch — attempt context', () => {
	it('reports canFailover=false once every remaining candidate is cooling down', async () => {
		const seen: Array<[string, boolean | undefined]> = [];
		const dispatch = mock.fn(
			async (
				route: RouteResult,
				_signal?: AbortSignal,
				_timing?: RequestTimingCollector | null,
				_attempt?: unknown,
				context?: { canFailover: boolean }
			) => {
				seen.push([route.targetId, context?.canFailover]);
				return {
					response:
						route.providerId === 'p1'
							? new Response('rate limited', { status: 429, headers: { 'Retry-After': '30' } })
							: new Response('error', { status: 503 }),
					usagePromise: Promise.resolve(EMPTY_USAGE),
					upstreamRequestId: null,
				};
			}
		);
		// t1 的 429 让 p1 熔断，t2 之后只剩同 provider 的 t3
		const routes = [
			makeRoute('p1', { targetId: 't1', routePriority: 30 }),
			makeRoute('p2', { targetId: 't2', routePriority: 20 }),
			makeRoute('p1', { targetId: 't3', routePriority: 10 }),
		];

		await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);

		assert.deepEqual(seen, [
			['t1', true],
			['t2', false],
		]);
	});

	it('maps an upstream headers timeout to failure kind timeout and 504', async () => {
		const timing = new RequestTimingCollector();
		const dispatch = mock.fn(async () => {
			throw new Error(`${UPSTREAM_HEADERS_TIMEOUT_MESSAGE_PREFIX} after 60000ms`);
		});

		const result = await failoverDispatch(emptyRepos, [makeRoute('p1')], 'openai', dispatch, undefined, {
			...defaultOptions,
			timing,
		});

		assert.equal(result.response.status, 504);
		const metadata = JSON.parse(timing.snapshot().timingMetadata ?? '{}') as {
			attempts?: Array<{ failure_kind: string | null }>;
		};
		assert.equal(metadata.attempts?.[0]?.failure_kind, 'timeout');
		assert.equal(isProviderCircuitOpen('p1'), false);
		assert.equal(isProviderCircuitOpen('p1', Date.now(), 'model-x'), false);
	});
});

describe('textStreamDispatchOptions', () => {
	const firstEvent = { timeoutMs: 60_000, groups: '*' as const };
	const options = { firstChunkTimeoutMs: 120_000, idleTimeoutMs: 90_000, headersTimeoutMs: 60_000 };

	it('keeps fast-fail timeouts while another candidate is available', () => {
		const resolved = textStreamDispatchOptions(firstEvent, 'default', options, { canFailover: true });
		assert.equal(resolved.firstEventTimeoutMs, 60_000);
		assert.equal(resolved.headersTimeoutMs, 60_000);
	});

	it('drops the first-event timeout and widens the headers wait on the last candidate', () => {
		const resolved = textStreamDispatchOptions(firstEvent, 'default', options, { canFailover: false });
		assert.equal(resolved.firstEventTimeoutMs, 0);
		assert.equal(resolved.headersTimeoutMs, 120_000);
	});

	it('leaves the headers wait unlimited when it is not configured', () => {
		const resolved = textStreamDispatchOptions(
			firstEvent,
			'default',
			{ firstChunkTimeoutMs: 120_000 },
			{ canFailover: false }
		);
		assert.equal(resolved.headersTimeoutMs, undefined);
	});
});

describe('failoverDispatch — provider sticky', () => {
	const stickyRepoExtras = {
		deleteStaleBefore: mock.fn(async () => 0),
	};

	it('tries sticky low-priority target before higher priority tiers', async () => {
		const now = Date.now();
		const seen: string[] = [];
		// expires far enough that last-touch approximation is outside 60s throttle window
		const getBinding = mock.fn(async () => ({
			route_pool_id: 'pool-1',
			affinity_hash: 'x',
			route_target_id: 'low-target',
			binding_token: 'tok-1',
			pool_epoch: 0,
			expires_at: new Date(now + (3_600 - 120) * 1000).toISOString(),
		}));
		const touchBinding = mock.fn(async () => true);
		const repos = {
			routePoolSticky: {
				getBinding,
				touchBinding,
				tryBind: mock.fn(),
				clearBinding: mock.fn(),
				...stickyRepoExtras,
			},
		} as unknown as GatewayRepositories;
		const dispatch = mock.fn(async (route: RouteResult) => {
			seen.push(route.targetId);
			return {
				response: new Response('ok', { status: 200 }),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
			};
		});
		const routes = [
			makeRoute('high', { targetId: 'high-target', routePriority: 10 }),
			makeRoute('low', { targetId: 'low-target', routePriority: 1 }),
		];

		const result = await failoverDispatch(repos, routes, 'openai', dispatch, undefined, {
			...defaultOptions,
			routePoolId: 'pool-1',
			sticky: { enabled: true, idleTtlSeconds: 3600, epoch: 0 },
		});

		assert.deepEqual(seen, ['low-target']);
		assert.equal(result.response.status, 200);
		const trace = await result.stickyTrace!();
		assert.equal(trace.lookup, 'hit');
		assert.equal(trace.result, 'kept');
		assert.ok(result.stickyMutationPromise);
		await result.stickyMutationPromise;
		assert.equal(touchBinding.mock.callCount(), 1);
	});

	it('clears sticky on provider failure and continues normal plan without retrying same target', async () => {
		const now = Date.now();
		const seen: string[] = [];
		const clearBinding = mock.fn(async () => true);
		const tryBind = mock.fn(async () => true);
		const repos = {
			routePoolSticky: {
				getBinding: async () => ({
					route_pool_id: 'pool-1',
					affinity_hash: 'x',
					route_target_id: 'low-target',
					binding_token: 'tok-1',
					pool_epoch: 0,
					expires_at: new Date(now + 3_600_000).toISOString(),
				}),
				clearBinding,
				tryBind,
				touchBinding: mock.fn(async () => true),
				...stickyRepoExtras,
			},
		} as unknown as GatewayRepositories;
		const dispatch = mock.fn(async (route: RouteResult) => {
			seen.push(route.targetId);
			if (route.targetId === 'low-target') {
				return {
					response: new Response('busy', { status: 429 }),
					usagePromise: Promise.resolve(EMPTY_USAGE),
					upstreamRequestId: null,
				};
			}
			return {
				response: new Response('ok', { status: 200 }),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
			};
		});
		const routes = [
			makeRoute('high', { targetId: 'high-target', routePriority: 10 }),
			makeRoute('low', { targetId: 'low-target', routePriority: 1 }),
		];

		const result = await failoverDispatch(repos, routes, 'openai', dispatch, undefined, {
			...defaultOptions,
			routePoolId: 'pool-1',
			sticky: { enabled: true, idleTtlSeconds: 3600, epoch: 0 },
		});

		assert.deepEqual(seen, ['low-target', 'high-target']);
		assert.equal(result.response.status, 200);
		assert.equal(clearBinding.mock.callCount(), 1);
		const trace = await result.stickyTrace!();
		assert.equal(trace.result, 'rebound');
		assert.ok(result.stickyMutationPromise);
		await result.stickyMutationPromise;
		assert.equal(tryBind.mock.callCount(), 1);
	});

	it('does not clear sticky on 400 client errors', async () => {
		const now = Date.now();
		const clearBinding = mock.fn(async () => true);
		const repos = {
			routePoolSticky: {
				getBinding: async () => ({
					route_pool_id: 'pool-1',
					affinity_hash: 'x',
					route_target_id: 't1',
					binding_token: 'tok-1',
					pool_epoch: 0,
					expires_at: new Date(now + 3_600_000).toISOString(),
				}),
				clearBinding,
				tryBind: mock.fn(),
				touchBinding: mock.fn(),
				...stickyRepoExtras,
			},
		} as unknown as GatewayRepositories;
		const dispatch = mock.fn(async () => ({
			response: new Response('bad request', { status: 400 }),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
		}));
		const routes = [makeRoute('p1', { targetId: 't1' }), makeRoute('p2', { targetId: 't2' })];

		const result = await failoverDispatch(repos, routes, 'openai', dispatch, undefined, {
			...defaultOptions,
			routePoolId: 'pool-1',
			sticky: { enabled: true, idleTtlSeconds: 3600, epoch: 0 },
		});

		assert.equal(dispatch.mock.callCount(), 1);
		assert.equal(result.response.status, 400);
		assert.equal(clearBinding.mock.callCount(), 0);
		const trace = await result.stickyTrace!();
		assert.equal(trace.lookup, 'hit');
	});

	it('binds on first success when sticky enabled and storage miss', async () => {
		const tryBind = mock.fn(async () => true);
		const repos = {
			routePoolSticky: {
				getBinding: async () => null,
				tryBind,
				touchBinding: mock.fn(),
				clearBinding: mock.fn(),
				...stickyRepoExtras,
			},
		} as unknown as GatewayRepositories;
		const dispatch = mock.fn(async () => ({
			response: new Response('ok', { status: 200 }),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
		}));
		const result = await failoverDispatch(
			repos,
			[makeRoute('p1', { targetId: 't1' })],
			'openai',
			dispatch,
			undefined,
			{
				...defaultOptions,
				routePoolId: 'pool-1',
				sticky: { enabled: true, idleTtlSeconds: 3600, epoch: 3 },
			}
		);
		const trace = await result.stickyTrace!();
		assert.equal(trace.lookup, 'miss');
		assert.equal(trace.result, 'bound');
		assert.equal(trace.attempted_target, 't1');
		await result.stickyMutationPromise;
		assert.equal(tryBind.mock.callCount(), 1);
		const bindArgs = tryBind.mock.calls[0]?.arguments[0] as { poolEpoch: number };
		assert.equal(bindArgs.poolEpoch, 3);
	});

	it('records unchanged when tryBind loses CAS', async () => {
		const tryBind = mock.fn(async () => false);
		const repos = {
			routePoolSticky: {
				getBinding: async () => null,
				tryBind,
				touchBinding: mock.fn(),
				clearBinding: mock.fn(),
				...stickyRepoExtras,
			},
		} as unknown as GatewayRepositories;
		const dispatch = mock.fn(async () => ({
			response: new Response('ok', { status: 200 }),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
		}));
		const result = await failoverDispatch(
			repos,
			[makeRoute('p1', { targetId: 't1' })],
			'openai',
			dispatch,
			undefined,
			{
				...defaultOptions,
				routePoolId: 'pool-1',
				sticky: { enabled: true, idleTtlSeconds: 3600, epoch: 0 },
			}
		);
		const trace = await result.stickyTrace!();
		assert.equal(trace.lookup, 'miss');
		assert.equal(trace.result, 'unchanged');
	});

	it('skips rebind when sticky target is circuit-open but another provider succeeds', async () => {
		resetProviderCircuitStateForTests();
		const now = Date.now();
		markProviderFailure('p-sticky', 'rate_limit', 60_000);
		const tryBind = mock.fn(async () => true);
		const repos = {
			routePoolSticky: {
				getBinding: async () => ({
					route_pool_id: 'pool-1',
					affinity_hash: 'x',
					route_target_id: 'sticky-target',
					binding_token: 'tok-1',
					pool_epoch: 0,
					expires_at: new Date(now + 3_600_000).toISOString(),
				}),
				clearBinding: mock.fn(),
				tryBind,
				touchBinding: mock.fn(),
				...stickyRepoExtras,
			},
		} as unknown as GatewayRepositories;
		const dispatch = mock.fn(async () => ({
			response: new Response('ok', { status: 200 }),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
		}));
		const result = await failoverDispatch(
			repos,
			[
				makeRoute('p-sticky', { targetId: 'sticky-target', routePriority: 1 }),
				makeRoute('p-other', { targetId: 'other-target', routePriority: 10 }),
			],
			'openai',
			dispatch,
			undefined,
			{
				...defaultOptions,
				routePoolId: 'pool-1',
				sticky: { enabled: true, idleTtlSeconds: 3600, epoch: 0 },
			}
		);
		assert.equal(result.response.status, 200);
		assert.equal(result.chosenRoute.targetId, 'other-target');
		assert.equal(tryBind.mock.callCount(), 0);
		const trace = await result.stickyTrace!();
		assert.equal(trace.lookup, 'invalid_circuit');
		assert.equal(trace.result, 'unchanged');
		resetProviderCircuitStateForTests();
	});

	it('skips sticky attempt when all candidates are circuit-open and leaves binding untouched', async () => {
		resetProviderCircuitStateForTests();
		const now = Date.now();
		markProviderFailure('p1', 'rate_limit', 60_000);
		const clearBinding = mock.fn(async () => true);
		const tryBind = mock.fn(async () => true);
		const repos = {
			routePoolSticky: {
				getBinding: async () => ({
					route_pool_id: 'pool-1',
					affinity_hash: 'x',
					route_target_id: 't1',
					binding_token: 'tok-1',
					pool_epoch: 0,
					expires_at: new Date(now + 3_600_000).toISOString(),
				}),
				clearBinding,
				tryBind,
				touchBinding: mock.fn(),
				...stickyRepoExtras,
			},
		} as unknown as GatewayRepositories;
		const dispatch = mock.fn(async () => ({
			response: new Response('ok', { status: 200 }),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
		}));

		const result = await failoverDispatch(
			repos,
			[makeRoute('p1', { targetId: 't1' })],
			'openai',
			dispatch,
			undefined,
			{
				...defaultOptions,
				routePoolId: 'pool-1',
				sticky: { enabled: true, idleTtlSeconds: 3600, epoch: 0 },
			}
		);

		assert.equal(dispatch.mock.callCount(), 0);
		assert.equal(clearBinding.mock.callCount(), 0);
		assert.equal(tryBind.mock.callCount(), 0);
		const trace = await result.stickyTrace!();
		assert.equal(trace.lookup, 'invalid_circuit');
		resetProviderCircuitStateForTests();
	});
});

function captureWarns(): { warns: string[]; restore: () => void } {
	const warns: string[] = [];
	const original = console.warn;
	console.warn = (...args: unknown[]) => {
		warns.push(args.map((part) => String(part)).join(' '));
	};
	return {
		warns,
		restore: () => {
			console.warn = original;
		},
	};
}

describe('failoverDispatch — failover logs', () => {
	it('logs the upstream error and the next provider, and keeps the failed body readable', async () => {
		const timing = new RequestTimingCollector();
		const dispatch = mock.fn(async (route: RouteResult) => {
			if (route.providerId === 'p1') {
				return {
					response: new Response(
						JSON.stringify({ error: { message: 'rate limit exceeded for model-x' } }),
						{ status: 429, headers: { 'content-type': 'application/json' } }
					),
					usagePromise: Promise.resolve(EMPTY_USAGE),
					upstreamRequestId: null,
				};
			}
			return {
				response: new Response('ok', { status: 200 }),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
			};
		});
		const logs = captureWarns();
		try {
			const result = await failoverDispatch(
				emptyRepos,
				[makeRoute('p1', { providerName: 'Alpha' }), makeRoute('p2', { providerName: 'Beta' })],
				'openai',
				dispatch,
				undefined,
				{ ...defaultOptions, timing }
			);
			assert.equal(result.response.status, 200);
			assert.equal(result.chosenRoute.providerId, 'p2');
		} finally {
			logs.restore();
		}

		const failover = logs.warns.find((line) => line.includes('trying next candidate'));
		assert.ok(failover, logs.warns.join('\n'));
		assert.match(failover!, /candidate=1\/2/);
		assert.match(failover!, /providerId=p1/);
		assert.match(failover!, /provider=Alpha/);
		assert.match(failover!, /target=target-p1/);
		assert.match(failover!, /status=429/);
		assert.match(failover!, /kind=rate_limit/);
		assert.match(failover!, /circuit=open/);
		assert.match(failover!, /nextProviderId=p2/);
		assert.match(failover!, /nextProvider=Beta/);
		assert.match(failover!, /nextTarget=target-p2/);
		assert.match(failover!, /rate limit exceeded for model-x/);

		const metadata = JSON.parse(timing.snapshot().timingMetadata ?? '{}') as {
			attempts: Array<{
				provider_id: string;
				target_id: string | null;
				status: number | null;
				error: string | null;
				failure_kind: string | null;
				selected: boolean;
			}>;
		};
		assert.equal(metadata.attempts[0]?.failure_kind, 'rate_limit');
		assert.equal(metadata.attempts[0]?.target_id, 'target-p1');
		assert.match(metadata.attempts[0]?.error ?? '', /rate limit exceeded/);
		assert.equal(metadata.attempts[1]?.selected, true);
		assert.equal(metadata.attempts[1]?.failure_kind, null);
		assert.equal(metadata.attempts[1]?.error, null);
	});

	it('logs auth failures once, with the upstream message and no second non-OK line', async () => {
		const dispatch = mock.fn(async (route: RouteResult) => {
			if (route.providerId === 'p1') {
				return {
					response: new Response(JSON.stringify({ error: { message: 'invalid api key' } }), {
						status: 401,
						headers: { 'content-type': 'application/json' },
					}),
					usagePromise: Promise.resolve(EMPTY_USAGE),
					upstreamRequestId: null,
				};
			}
			return {
				response: new Response('ok', { status: 200 }),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
			};
		});
		const logs = captureWarns();
		try {
			const result = await failoverDispatch(
				emptyRepos,
				[makeRoute('p1'), makeRoute('p2')],
				'openai',
				dispatch,
				undefined,
				defaultOptions
			);
			assert.equal(result.response.status, 200);
		} finally {
			logs.restore();
		}

		const auth = logs.warns.filter((line) => line.includes('provider auth or quota issue'));
		assert.equal(auth.length, 1);
		assert.match(auth[0]!, /trying next provider/);
		assert.match(auth[0]!, /status=401/);
		assert.match(auth[0]!, /kind=auth/);
		assert.match(auth[0]!, /invalid api key/);
		assert.equal(
			logs.warns.filter((line) => line.includes('provider non-OK')).length,
			0
		);
	});

	it('logs fetch failures with the next candidate and does not say a next hop exists on the last one', async () => {
		const dispatch = mock.fn(async (route: RouteResult) => {
			if (route.providerId === 'p1') throw new Error('connect ECONNREFUSED 10.0.0.8:443');
			return {
				response: new Response('upstream down', {
					status: 503,
					headers: { 'content-type': 'text/plain' },
				}),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
			};
		});
		const logs = captureWarns();
		try {
			const result = await failoverDispatch(
				emptyRepos,
				[makeRoute('p1', { providerName: 'Alpha' }), makeRoute('p2', { providerName: 'Beta' })],
				'openai',
				dispatch,
				undefined,
				defaultOptions
			);
			assert.equal(result.response.status, 503);
			const body = await result.response.text();
			assert.equal(body, 'upstream down');
		} finally {
			logs.restore();
		}

		const fetchLine = logs.warns.find((line) => line.includes('fetch failed'));
		assert.ok(fetchLine);
		assert.match(fetchLine!, /trying next candidate/);
		assert.match(fetchLine!, /kind=fetch/);
		assert.match(fetchLine!, /circuit=none/);
		assert.match(fetchLine!, /nextProviderId=p2/);
		assert.match(fetchLine!, /ECONNREFUSED/);

		const last = logs.warns.find((line) => line.includes('no remaining candidate'));
		assert.ok(last);
		assert.match(last!, /providerId=p2/);
		assert.match(last!, /status=503/);
		assert.match(last!, /kind=server/);
		assert.match(last!, /circuit=closed/);
		assert.match(last!, /next=none/);
		assert.match(last!, /upstream down/);
		assert.doesNotMatch(last!, /trying next/);
	});

	it('does not log a failover hop when the failure must stop immediately', async () => {
		const dispatch = mock.fn(async () => ({
			response: new Response(JSON.stringify({ error: { message: 'bad request' } }), {
				status: 400,
				headers: { 'content-type': 'application/json' },
			}),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
		}));
		const logs = captureWarns();
		try {
			const result = await failoverDispatch(
				emptyRepos,
				[makeRoute('p1'), makeRoute('p2')],
				'openai',
				dispatch,
				undefined,
				defaultOptions
			);
			assert.equal(result.response.status, 400);
			assert.equal(dispatch.mock.callCount(), 1);
		} finally {
			logs.restore();
		}
		assert.equal(
			logs.warns.filter((line) => line.includes('trying next') || line.includes('no remaining candidate')).length,
			0
		);
	});
});

describe('failoverDispatch — 模型键熔断接线', () => {
	it('中途复查按模型键：同 provider 不同 model 的后续候选不被跳过', async () => {
		const seen: string[] = [];
		const dispatch = mock.fn(async (route: RouteResult) => {
			seen.push(`${route.providerId}/${route.providerModelName}`);
			if (seen.length === 1) {
				return {
					response: new Response('rate limited', { status: 429 }),
					usagePromise: Promise.resolve(EMPTY_USAGE),
					upstreamRequestId: null,
				};
			}
			return {
				response: new Response('ok', { status: 200 }),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
			};
		});
		const routes = [
			makeRoute('p1', { targetId: 't1', providerModelName: 'model-x', routePriority: 10 }),
			makeRoute('p1', { targetId: 't2', providerModelName: 'model-y', routePriority: 10 }),
		];

		const result = await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);

		assert.deepEqual(seen, ['p1/model-x', 'p1/model-y']);
		assert.equal(result.response.status, 200);
		assert.equal(result.chosenRoute.targetId, 't2');
		assert.equal(isProviderCircuitOpen('p1', Date.now(), 'model-x'), true);
		assert.equal(isProviderCircuitOpen('p1', Date.now(), 'model-y'), false);
		assert.equal(isProviderCircuitOpen('p1'), false);
	});

	it('成功清零按模型键：只清本次路由的模型键，其它模型键不受影响', async () => {
		const now = Date.now();
		markProviderFailure('p1', 'rate_limit', 60_000, now, 'model-x');
		const dispatch = mock.fn(async () => ({
			response: new Response('ok', { status: 200 }),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
		}));

		const result = await failoverDispatch(
			emptyRepos,
			[makeRoute('p1', { providerModelName: 'model-y' })],
			'openai',
			dispatch,
			undefined,
			defaultOptions
		);

		assert.equal(result.response.status, 200);
		assert.equal(dispatch.mock.callCount(), 1);
		assert.equal(isProviderCircuitOpen('p1', now, 'model-x'), true);
		assert.equal(hasProviderCircuitEntryForTests('p1', 'model-y'), false);
	});

	it('circuitEvents 带 modelKey', async () => {
		const dispatch = mock.fn(async () => ({
			response: new Response('rate limited', { status: 429 }),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
		}));

		const result = await failoverDispatch(
			emptyRepos,
			[makeRoute('p1', { providerModelName: 'model-x' })],
			'openai',
			dispatch,
			undefined,
			defaultOptions
		);

		assert.equal(result.circuitEvents.length, 1);
		const event = result.circuitEvents[0] as { modelKey?: string; failureKind: string };
		assert.equal(event.modelKey, 'model-x');
		assert.equal(event.failureKind, 'rate_limit');
	});

	it('canFailover 不把同模型已熔断的后续候选算作可切换', async () => {
		const seen: Array<[string, boolean | undefined]> = [];
		const dispatch = mock.fn(
			async (
				route: RouteResult,
				_signal?: AbortSignal,
				_timing?: RequestTimingCollector | null,
				_attempt?: unknown,
				context?: { canFailover: boolean }
			) => {
				seen.push([route.targetId, context?.canFailover]);
				return {
					response:
						route.targetId === 't1'
							? new Response('rate limited', { status: 429 })
							: new Response('error', { status: 503 }),
					usagePromise: Promise.resolve(EMPTY_USAGE),
					upstreamRequestId: null,
				};
			}
		);
		const routes = [
			makeRoute('p1', { targetId: 't1', providerModelName: 'model-x', routePriority: 30 }),
			makeRoute('p2', { targetId: 't2', providerModelName: 'model-y', routePriority: 20 }),
			makeRoute('p1', { targetId: 't3', providerModelName: 'model-x', routePriority: 10 }),
		];

		await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, defaultOptions);

		assert.deepEqual(seen, [
			['t1', true],
			['t2', false],
		]);
	});

	it('regression: 供应商级失败（401 / 403 / 5xx / 未标明模型未开通的 402）仍按供应商维度', async () => {
		for (const status of [401, 403, 402, 500]) {
			resetProviderCircuitStateForTests();
			const dispatch = mock.fn(async () => ({
				response: new Response('upstream failure', { status }),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
			}));
			const result = await failoverDispatch(
				emptyRepos,
				[makeRoute('p1', { providerModelName: 'model-x' })],
				'openai',
				dispatch,
				undefined,
				defaultOptions
			);
			assert.equal(result.response.status, status);
			const event = result.circuitEvents[0] as { modelKey?: string } | undefined;
			assert.equal(event?.modelKey, undefined, `status=${status}`);
			assert.equal(hasProviderCircuitEntryForTests('p1', 'model-x'), false, `status=${status}`);
			if (status !== 500) {
				assert.equal(isProviderCircuitOpen('p1'), true, `status=${status}`);
			}
		}
		resetProviderCircuitStateForTests();
	});

	/**
	 * OV3-4：`meta.failureScope === 'model'`（如「模型未开通」401007）时，
	 * 覆写责任在 failover-dispatch —— alertOnKeySwitch 必须被覆写为 false、只写模型键、供应商键不受影响。
	 */
	it('OV3-4：模型级 402 不触发凭证切换告警、只写模型键、供应商键不受影响', async () => {
		const dispatch = mock.fn(async () => ({
			response: new Response(JSON.stringify({ error: { code: 401007, message: 'model not enabled' } }), {
				status: 402,
				headers: { 'content-type': 'application/json' },
			}),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
			meta: { failureScope: 'model' as const },
		}));
		const logs = captureWarns();
		let result;
		try {
			result = await failoverDispatch(
				emptyRepos,
				[makeRoute('p1', { providerModelName: 'model-x' })],
				'openai',
				dispatch,
				undefined,
				defaultOptions
			);
		} finally {
			logs.restore();
		}

		assert.equal(result.response.status, 402);
		// 只写模型键，供应商键不受影响
		assert.equal(hasProviderCircuitEntryForTests('p1'), false);
		assert.equal(hasProviderCircuitEntryForTests('p1', 'model-x'), true);
		assert.equal(isProviderCircuitOpen('p1', Date.now(), 'model-x'), true);
		// 告警事件带 modelKey 与「模型未开通」原因
		assert.equal(result.circuitEvents.length, 1);
		const event = result.circuitEvents[0] as { modelKey?: string; reason?: string };
		assert.equal(event.modelKey, 'model-x');
		assert.equal(event.reason, 'model_not_enabled');
		// 日志 headline 不复用「provider auth or quota issue」
		assert.equal(logs.warns.filter((line) => line.includes('provider auth or quota issue')).length, 0);
	});

	/** OV3-1：网关自造错误不写任何熔断键、不计入供应商键 5xx 失败计数、不 push circuitEvents。 */
	it('OV3-1：gatewayOriginated 失败不写熔断、不计入 5xx 计数、不产生告警事件', async () => {
		const dispatch = mock.fn(async () => ({
			response: new Response('gateway guard rejected', { status: 502 }),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
			meta: { gatewayOriginated: true },
		}));

		for (let i = 0; i < 3; i += 1) {
			const result = await failoverDispatch(
				emptyRepos,
				[makeRoute('p1', { providerModelName: 'model-x' })],
				'openai',
				dispatch,
				undefined,
				defaultOptions
			);
			assert.equal(result.response.status, 502);
			assert.deepEqual(result.circuitEvents, []);
		}
		assert.equal(dispatch.mock.callCount(), 3);
		assert.equal(hasProviderCircuitEntryForTests('p1'), false);
		assert.equal(hasProviderCircuitEntryForTests('p1', 'model-x'), false);
		assert.equal(isProviderCircuitOpen('p1'), false);
	});
});

describe('failoverDispatch — 退避重试', () => {
	const retryOptions = {
		affinityKey: 'u|m|default|openai',
		tierKeyPrefix: 'm|default|openai',
		strategy: 'weight_priority' as const,
	};

	function recordingSleep(waits: number[]): (ms: number) => Promise<void> {
		return async (ms: number) => {
			waits.push(ms);
		};
	}

	it('does not retry when no retry option is passed (behavior unchanged)', async () => {
		const dispatch = mock.fn(async () => ({
			response: new Response('rate limited', { status: 429 }),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
		}));

		const result = await failoverDispatch(
			emptyRepos,
			[makeRoute('p1')],
			'openai',
			dispatch,
			undefined,
			defaultOptions
		);

		assert.equal(dispatch.mock.callCount(), 1);
		assert.equal(result.response.status, 429);
		assert.equal(isProviderCircuitOpen('p1', Date.now(), 'model-x'), true);
	});

	it('retries first and only writes the circuit once after retries are exhausted', async () => {
		const waits: number[] = [];
		const dispatch = mock.fn(async () => ({
			response: new Response('rate limited', { status: 429 }),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
		}));
		const timing = new RequestTimingCollector();

		const result = await failoverDispatch(
			emptyRepos,
			[makeRoute('p1')],
			'openai',
			dispatch,
			undefined,
			{ ...retryOptions, timing, retry: { sleep: recordingSleep(waits), random: () => 0.5 } }
		);

		assert.equal(dispatch.mock.callCount(), 3);
		assert.equal(waits.length, 2);
		assert.equal(result.response.status, 429);
		assert.equal(result.circuitEvents.length, 1);
		// 重试次数审计走既有 upstream_attempt_count（每次重试新建 timing attempt）
		assert.equal(timing.snapshot().upstreamAttemptCount, 3);
		assert.equal('retry_count' in result, false);
	});

	it('stops retrying as soon as an attempt succeeds and writes no circuit', async () => {
		const waits: number[] = [];
		let calls = 0;
		const dispatch = mock.fn(async () => {
			calls += 1;
			if (calls < 3) {
				return {
					response: new Response('rate limited', { status: 429 }),
					usagePromise: Promise.resolve(EMPTY_USAGE),
					upstreamRequestId: null,
				};
			}
			return {
				response: new Response('ok', { status: 200 }),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
			};
		});

		const result = await failoverDispatch(
			emptyRepos,
			[makeRoute('p1')],
			'openai',
			dispatch,
			undefined,
			{ ...retryOptions, retry: { sleep: recordingSleep(waits), random: () => 0.5 } }
		);

		assert.equal(dispatch.mock.callCount(), 3);
		assert.equal(result.response.status, 200);
		assert.deepEqual(result.circuitEvents, []);
		assert.equal(hasProviderCircuitEntryForTests('p1', 'model-x'), false);
	});

	it('rechecks the circuit before every retry and gives up without another upstream call', async () => {
		const waits: number[] = [];
		const dispatch = mock.fn(async () => ({
			response: new Response('rate limited', { status: 429 }),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
		}));

		const result = await failoverDispatch(
			emptyRepos,
			[makeRoute('p1', { providerModelName: 'model-x' })],
			'openai',
			dispatch,
			undefined,
			{
				...retryOptions,
				retry: {
					random: () => 0.5,
					sleep: async (ms: number) => {
						waits.push(ms);
						// 退避期间其他请求写入本次路由的模型键熔断
						markProviderFailure('p1', 'rate_limit', 60_000, Date.now(), 'model-x');
					},
				},
			}
		);

		assert.equal(dispatch.mock.callCount(), 1);
		assert.equal(waits.length, 1);
		assert.equal(result.response.status, 429);
		// 放弃时不再额外写熔断
		assert.deepEqual(result.circuitEvents, []);
	});

	it('does not retry when the client disconnected', async () => {
		const controller = new AbortController();
		const dispatch = mock.fn(async () => {
			controller.abort();
			return {
				response: new Response('rate limited', { status: 429 }),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
			};
		});

		const result = await failoverDispatch(
			emptyRepos,
			[makeRoute('p1')],
			'openai',
			dispatch,
			controller.signal,
			{ ...retryOptions, retry: { sleep: async () => undefined, random: () => 0.5 } }
		);

		assert.equal(dispatch.mock.callCount(), 1);
		assert.equal(result.response.status, 429);
	});

	it('OV3-1: does not retry gateway-originated failures (upstream called once)', async () => {
		const waits: number[] = [];
		const dispatch = mock.fn(async () => ({
			response: new Response('gateway guard rejected', { status: 502 }),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
			meta: { gatewayOriginated: true },
		}));

		const result = await failoverDispatch(
			emptyRepos,
			[makeRoute('p1')],
			'openai',
			dispatch,
			undefined,
			{ ...retryOptions, retry: { sleep: recordingSleep(waits), random: () => 0.5 } }
		);

		assert.equal(dispatch.mock.callCount(), 1);
		assert.equal(waits.length, 0);
		assert.equal(result.response.status, 502);
		assert.deepEqual(result.circuitEvents, []);
	});

	it('shares retry count and budget across candidates', async () => {
		const waits: number[] = [];
		const seen: string[] = [];
		const dispatch = mock.fn(async (route: RouteResult) => {
			seen.push(route.providerId);
			return {
				response: new Response('rate limited', { status: 429 }),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
			};
		});
		const routes = [makeRoute('p1', { routePriority: 10 }), makeRoute('p2', { routePriority: 1 })];

		const result = await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, {
			...retryOptions,
			retry: { sleep: recordingSleep(waits), random: () => 0.5 },
		});

		// 候选 1 用完 2 次重试后，候选 2 不再获得新的重试
		assert.deepEqual(seen, ['p1', 'p1', 'p1', 'p2']);
		assert.equal(waits.length, 2);
		assert.equal(result.response.status, 429);
	});

	it('OV3-3: keeps the final failure body readable when later candidates are skipped by circuit', async () => {
		const body = JSON.stringify({ error: { message: 'rate limit exceeded' } });
		const dispatch = mock.fn(async (route: RouteResult) => {
			if (route.targetId === 't1') {
				return {
					response: new Response(body, {
						status: 429,
						headers: { 'content-type': 'application/json' },
					}),
					usagePromise: Promise.resolve(EMPTY_USAGE),
					upstreamRequestId: null,
				};
			}
			return {
				response: new Response('should not be reached', { status: 200 }),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
			};
		});
		const routes = [
			makeRoute('p1', { targetId: 't1', providerModelName: 'model-x', routePriority: 30 }),
			makeRoute('p1', { targetId: 't2', providerModelName: 'model-x', routePriority: 20 }),
			makeRoute('p1', { targetId: 't3', providerModelName: 'model-x', routePriority: 10 }),
		];

		const result = await failoverDispatch(emptyRepos, routes, 'openai', dispatch, undefined, {
			...retryOptions,
			retry: { sleep: async () => undefined, random: () => 0.5 },
		});

		assert.equal(result.response.status, 429);
		assert.equal(dispatch.mock.callCount(), 3);
		assert.equal(await result.response.text(), body);
	});

	it('OV3-2: non-2xx attempts never carry audioEmitted and retry does not read it', async () => {
		const emittedFlags: Array<boolean | undefined> = [];
		const dispatch = mock.fn(async () => {
			emittedFlags.push(false);
			return {
				response: new Response('rate limited', { status: 429 }),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
				meta: { audioEmitted: false },
			};
		});

		await failoverDispatch(
			emptyRepos,
			[makeRoute('p1')],
			'openai',
			dispatch,
			undefined,
			{ ...retryOptions, retry: { sleep: async () => undefined, random: () => 0.5 } }
		);

		// 不变量：非 2xx 时恒为 false；重试判定不读该字段（3 次尝试照常发生）
		assert.equal(dispatch.mock.callCount(), 3);
		assert.deepEqual(emittedFlags, [false, false, false]);
	});

	it('does not retry auth / client errors / 524 / fetch failures', async () => {
		for (const status of [401, 403, 402, 400, 524]) {
			const dispatch = mock.fn(async () => ({
				response: new Response('nope', { status }),
				usagePromise: Promise.resolve(EMPTY_USAGE),
				upstreamRequestId: null,
			}));
			await failoverDispatch(
				emptyRepos,
				[makeRoute('p1')],
				'openai',
				dispatch,
				undefined,
				{ ...retryOptions, retry: { sleep: async () => undefined, random: () => 0.5 } }
			);
			assert.equal(dispatch.mock.callCount(), 1, `status=${status}`);
			resetProviderCircuitStateForTests();
		}

		const throwing = mock.fn(async () => {
			throw new Error('network reset');
		});
		await failoverDispatch(
			emptyRepos,
			[makeRoute('p1')],
			'openai',
			throwing,
			undefined,
			{ ...retryOptions, retry: { sleep: async () => undefined, random: () => 0.5 } }
		);
		assert.equal(throwing.mock.callCount(), 1);
	});

	it('logs retry=n on retried attempts', async () => {
		const dispatch = mock.fn(async () => ({
			response: new Response('rate limited', { status: 429 }),
			usagePromise: Promise.resolve(EMPTY_USAGE),
			upstreamRequestId: null,
		}));
		const logs = captureWarns();
		try {
			await failoverDispatch(
				emptyRepos,
				[makeRoute('p1')],
				'openai',
				dispatch,
				undefined,
				{ ...retryOptions, retry: { sleep: async () => undefined, random: () => 0.5 } }
			);
		} finally {
			logs.restore();
		}
		assert.ok(logs.warns.some((line) => line.includes('retry=1')));
		assert.ok(logs.warns.some((line) => line.includes('retry=2')));
	});
});

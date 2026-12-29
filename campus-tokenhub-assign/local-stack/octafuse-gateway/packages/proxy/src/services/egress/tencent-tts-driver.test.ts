/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-22.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * TokenHub TTS driver 单测（MiniMax 形态）。
 *
 * 断言层级约定：
 * - 「上游只被调用 1 次 / 熔断表无写入 / 不产生 `circuitEvents`」属调度层行为
 *   （`failover-dispatch.ts`），MUST NOT 写在本文件，见 `failover-dispatch.test.ts`。
 * - 4096 / 4097 字符边界属路由层（`routes/v1/audio.ts` 的 `parseSpeechRequest`），
 *   本文件只断言 driver MUST NOT 实现上游 `text` < 10000 的前置校验。
 * - 响应字段名（`data.audio` / `usage.chars` / `extra_info.usage_characters`）为暂定，
 *   以任务组 13 的实测为准；实测不符时先回填 driver 与本测试。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { RouteResult } from '../model-router';
import { AUDIO_MAX_BYTES } from './audio-bytes';
import { dispatchTencentMinimaxTts, dispatchTencentTenlaiTts } from './tencent-tts-driver';
import type { NormalizedAudioSpeechRequest } from './audio-speech-driver';

const SPEECH_URL = 'https://tokenhub.example/v1/wand/minimax-tts/sync_tts';
const TENLAI_SPEECH_URL = 'https://tokenhub.example/v1/tenlai/ttsproxy/text_to_voice';

function route(overrides: Partial<RouteResult> = {}): RouteResult {
	return {
		targetId: 'target-tencent-tts',
		modelSurfaceId: 'surface-tencent-tts',
		routePoolId: 'pool-tencent-tts',
		providerId: 'tokenhub',
		providerName: 'TokenHub',
		providerModelName: 'minimax-speech-02-hd',
		upstreamProtocol: 'tencent',
		upstreamOperation: 'audio.speech',
		adapter: 'tencent-tts-minimax',
		providerEndpoints: {
			tencent: {
				endpoints: {
					'audio.speech': SPEECH_URL,
					'audio.speech.tenlai': TENLAI_SPEECH_URL,
				},
			},
		},
		providerApiKey: 'sk-test',
		priceOverrideRaw: null,
		routeMeteredProfileJson: null,
		routeChargedProfileJson: null,
		customParams: null,
		routeGroup: 'default',
		routePriority: 1,
		routeWeight: 1,
		...overrides,
	};
}

function request(overrides: Partial<NormalizedAudioSpeechRequest> = {}): NormalizedAudioSpeechRequest {
	return {
		input: '你好',
		voice: 'male-qn-qingse',
		responseFormat: 'mp3',
		speed: 1,
		streamFormat: 'audio',
		...overrides,
	};
}

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' },
	});
}

async function dispatch(
	upstream: (url: string, init: RequestInit | undefined) => Promise<Response> | Response,
	options: { request?: NormalizedAudioSpeechRequest; route?: RouteResult } = {},
) {
	const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
	const result = await dispatchTencentMinimaxTts(
		options.route ?? route(),
		options.request ?? request(),
		undefined,
		null,
		undefined,
		{
			fetchImpl: async (input, init) => {
				const url = typeof input === 'string' ? input : String(input);
				calls.push({ url, init });
				return await upstream(url, init);
			},
		},
	);
	return { result, calls };
}

describe('tencent MiniMax TTS request mapping', () => {
	it('maps text, voice_setting, audio_setting and output_format', async () => {
		const { calls } = await dispatch(() =>
			json({ data: { audio: '0102' }, usage: { chars: 2 } }),
		);
		assert.equal(calls.length, 1);
		assert.equal(calls[0]!.url, SPEECH_URL);
		const body = JSON.parse(String(calls[0]!.init?.body)) as Record<string, unknown>;
		assert.equal(body.text, '你好');
		assert.deepEqual(body.voice_setting, { voice_id: 'male-qn-qingse', speed: 1 });
		assert.deepEqual(body.audio_setting, { format: 'mp3' });
		assert.equal(body.output_format, 'hex');
	});

	it('does not pre-validate the upstream text < 10000 limit', async () => {
		const longText = '字'.repeat(10000);
		const { calls, result } = await dispatch(
			() => json({ data: { audio: '0102' }, usage: { chars: 10000 } }),
			{ request: request({ input: longText }) },
		);
		assert.equal(calls.length, 1);
		assert.equal(result.response.status, 200);
		const body = JSON.parse(String(calls[0]!.init?.body)) as Record<string, unknown>;
		assert.equal(body.text, longText);
	});
});

describe('tencent MiniMax TTS response handling', () => {
	it('decodes inline hex audio into a binary response', async () => {
		const { result } = await dispatch(() => json({ data: { audio: '0102' } }));
		assert.equal(result.response.status, 200);
		assert.equal(result.response.headers.get('content-type'), 'audio/mpeg');
		assert.deepEqual(new Uint8Array(await result.response.arrayBuffer()), new Uint8Array([1, 2]));
	});

	it('reads characters from usage.chars', async () => {
		const { result } = await dispatch(() =>
			json({ data: { audio: '0102' }, usage: { chars: 7 } }),
		);
		const usage = await result.usagePromise;
		assert.equal(usage.audio_characters, 7);
		assert.equal(result.meta?.audioCharactersSource, 'upstream');
	});

	it('reads characters from extra_info.usage_characters', async () => {
		const { result } = await dispatch(() =>
			json({ data: { audio: '0102' }, extra_info: { usage_characters: 9 } }),
		);
		const usage = await result.usagePromise;
		assert.equal(usage.audio_characters, 9);
		assert.equal(result.meta?.audioCharactersSource, 'upstream');
	});

	it('marks the character source as estimated when upstream has no usage', async () => {
		const { result } = await dispatch(() => json({ data: { audio: '0102' } }));
		const usage = await result.usagePromise;
		assert.equal(usage.audio_characters, undefined);
		assert.equal(result.meta?.audioCharactersSource, 'estimated');
	});

	it('returns 502 without audio bytes when a 2xx response has no audio', async () => {
		const { result } = await dispatch(() => json({ data: {} }));
		assert.equal(result.response.status, 502);
		assert.equal(result.meta?.gatewayOriginated, true);
		assert.equal((await result.response.text()).includes('0102'), false);
	});

	it('rejects inline hex over the audio byte limit without decoding', async () => {
		const oversized = '0'.repeat((AUDIO_MAX_BYTES + 1) * 2);
		const { result } = await dispatch(() => json({ data: { audio: oversized } }));
		assert.equal(result.response.status, 502);
		assert.equal(result.meta?.gatewayOriginated, true);
		const text = await result.response.text();
		assert.equal(text.includes(oversized), false);
	});

	it('rejects invalid hex without throwing', async () => {
		for (const audio of ['010', 'zz']) {
			const { result } = await dispatch(() => json({ data: { audio } }));
			assert.equal(result.response.status, 502, audio);
			assert.equal(result.meta?.gatewayOriginated, true, audio);
		}
	});
});

describe('tencent MiniMax TTS upstream failures', () => {
	it('produces no audio bytes for a non-2xx upstream response', async () => {
		const { result } = await dispatch(() =>
			json({ error: { code: '500', message: 'upstream failed' } }, 500),
		);
		assert.equal(result.response.status, 500);
		assert.equal(result.meta?.gatewayOriginated, undefined);
		const text = await result.response.text();
		assert.equal(text.includes('0102'), false);
	});

	it('marks model-scoped failures for the model-not-enabled error code', async () => {
		const { result } = await dispatch(() =>
			json({ error: { code: '401007', message: 'model not enabled' } }, 402),
		);
		assert.equal(result.response.status, 402);
		assert.equal(result.meta?.failureScope, 'model');
	});

	it('does not mark other 402 responses as model-scoped', async () => {
		const { result } = await dispatch(() =>
			json({ error: { code: '1008', message: 'insufficient balance' } }, 402),
		);
		assert.equal(result.response.status, 402);
		assert.equal(result.meta?.failureScope, undefined);
	});

	it('redacts URL query strings and suspected secrets in the passthrough error body', async () => {
		const { result } = await dispatch(() =>
			json(
				{
					error: {
						code: '400',
						message:
							'failed https://tokenhub.example/v1/tts?signature=abc123&key=sk-secret-value with Bearer sk-another-secret',
					},
				},
				400,
			),
		);
		const text = await result.response.text();
		assert.equal(text.includes('signature=abc123'), false);
		assert.equal(text.includes('sk-secret-value'), false);
		assert.equal(text.includes('sk-another-secret'), false);
	});
});

describe('tencent MiniMax TTS endpoint resolution', () => {
	it('does not call upstream when the tencent speech endpoint is not configured', async () => {
		const { calls, result } = await dispatch(
			() => json({ data: { audio: '0102' } }),
			{ route: route({ providerEndpoints: {} }) },
		);
		assert.equal(calls.length, 0);
		assert.equal(result.response.status, 502);
		assert.equal(result.meta?.gatewayOriginated, true);
	});
});

/*
 * Tenlai 形态：按腾讯云《Tenlai 同步语音合成》官方契约提交 `voice_setting.voice_id`（数字音色编号）
 * 与 `audio_setting.sample_rate`，非流式返回 `data.audio_url`，由网关拉取后以二进制返回；
 * HTTP 200 中的 `Response.Error` 须显式识别并透传。
 * 「上游只被调用 1 次 / 熔断表无写入 / 不产生 `circuitEvents`」属调度层，MUST NOT 写在本文件。
 */
const AUDIO_URL = 'https://cdn.example.com/tts/abc.mp3?sig=secret-signature';
const PUBLIC_ADDRESS = '203.0.113.10';

function tenlaiRoute(overrides: Partial<RouteResult> = {}): RouteResult {
	return route({ adapter: 'tencent-tts-tenlai', providerModelName: 'tenlai-tts', ...overrides });
}

type TenlaiDispatchOptions = {
	request?: NormalizedAudioSpeechRequest;
	route?: RouteResult;
	audioFetch?: (url: string, init: RequestInit | undefined) => Promise<Response> | Response;
	resolveHost?: (hostname: string) => Promise<readonly string[]>;
	timeoutMs?: number;
	totalTimeoutMs?: number;
};

async function dispatchTenlai(
	upstream: (url: string, init: RequestInit | undefined) => Promise<Response> | Response,
	options: TenlaiDispatchOptions = {},
) {
	const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
	const audioCalls: Array<{ url: string; init: RequestInit | undefined }> = [];
	const result = await dispatchTencentTenlaiTts(
		options.route ?? tenlaiRoute(),
		options.request ?? request(),
		undefined,
		null,
		undefined,
		{
			fetchImpl: async (input, init) => {
				const url = typeof input === 'string' ? input : String(input);
				calls.push({ url, init });
				return await upstream(url, init);
			},
			audioFetchImpl: async (input, init) => {
				const url = typeof input === 'string' ? input : String(input);
				audioCalls.push({ url, init });
				if (!options.audioFetch) throw new Error(`unexpected audio fetch: ${url}`);
				return await options.audioFetch(url, init);
			},
			resolveHost: options.resolveHost ?? (async () => [PUBLIC_ADDRESS]),
			...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
			...(options.totalTimeoutMs === undefined ? {} : { totalTimeoutMs: options.totalTimeoutMs }),
		},
	);
	return { result, calls, audioCalls };
}

function audioBytes(bytes: Uint8Array, contentType = 'audio/mpeg'): Response {
	return new Response(bytes, { status: 200, headers: { 'Content-Type': contentType } });
}

function redirectTo(location: string): Response {
	return new Response(null, { status: 302, headers: { Location: location } });
}

function tenlaiPayload(audioUrl: string): Response {
	return json({ data: { audio_url: audioUrl } });
}

/** 永不返回、只在 signal abort 时拒绝的拉取实现（模拟超时）。 */
function hangingFetch(_url: string, init: RequestInit | undefined): Promise<Response> {
	return new Promise<Response>((_resolve, reject) => {
		// 保活 + 兜底：`AbortSignal.timeout` 的定时器不保活，没有引用句柄时事件循环会提前排空。
		const safety = setTimeout(() => reject(new Error('hanging fetch safety timeout')), 2000);
		const signal = init?.signal ?? null;
		if (!signal) return;
		const abort = () => {
			clearTimeout(safety);
			reject(new DOMException('aborted', 'AbortError'));
		};
		if (signal.aborted) {
			abort();
			return;
		}
		signal.addEventListener('abort', abort);
	});
}

/** 分块吐出超过 `AUDIO_MAX_BYTES` 的正文，验证守卫在超限时中止且不交付部分正文。 */
function oversizedAudioResponse(): Response {
	const chunk = new Uint8Array(4 * 1024 * 1024);
	let sent = 0;
	const stream = new ReadableStream<Uint8Array>({
		pull(controller) {
			if (sent > AUDIO_MAX_BYTES) {
				controller.close();
				return;
			}
			controller.enqueue(chunk);
			sent += chunk.byteLength;
		},
	});
	return new Response(stream, { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
}

/** 吐出一部分字节后正文流中断，验证不会交付部分正文。 */
function brokenAudioResponse(): Response {
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(new Uint8Array([1, 2, 3]));
			controller.error(new Error('audio stream broken'));
		},
	});
	return new Response(stream, { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
}

async function captureLogs<T>(run: () => Promise<T>): Promise<{ value: T; logs: string[] }> {
	const logs: string[] = [];
	const original = console.warn;
	console.warn = (...args: unknown[]) => {
		logs.push(args.map((arg) => String(arg)).join(' '));
	};
	try {
		return { value: await run(), logs };
	} finally {
		console.warn = original;
	}
}

describe('tencent Tenlai TTS request mapping', () => {
	it('maps text and output_format and returns the fetched audio as binary', async () => {
		const { result, calls, audioCalls } = await dispatchTenlai(() => tenlaiPayload(AUDIO_URL), {
			audioFetch: () => audioBytes(new Uint8Array([1, 2, 3])),
		});
		assert.equal(calls.length, 1);
		const body = JSON.parse(String(calls[0]!.init?.body)) as Record<string, unknown>;
		assert.equal(body.model, 'tenlai-tts');
		assert.equal(body.text, '你好');
		assert.equal(body.output_format, 'mp3');
		assert.deepEqual(body.voice_setting, { voice_id: 402000, speed: 1 });
		assert.deepEqual(body.audio_setting, { sample_rate: 16000 });
		assert.equal(audioCalls.length, 1);
		assert.equal(audioCalls[0]!.url, AUDIO_URL);
		assert.equal(result.response.status, 200);
		assert.equal(result.response.headers.get('content-type'), 'audio/mpeg');
		assert.deepEqual(new Uint8Array(await result.response.arrayBuffer()), new Uint8Array([1, 2, 3]));
	});

	it('passes an official 6-digit Tenlai voice id as a number', async () => {
		const { calls, result } = await dispatchTenlai(() => tenlaiPayload(AUDIO_URL), {
			request: request({ voice: '402001' }),
			audioFetch: () => audioBytes(new Uint8Array([1])),
		});
		const body = JSON.parse(String(calls[0]!.init?.body)) as Record<string, unknown>;
		assert.deepEqual(body.voice_setting, { voice_id: 402001, speed: 1 });
		assert.equal(result.response.status, 200);
	});

	it('falls back to the official default voice for OpenAI voice names', async () => {
		const { calls, result } = await dispatchTenlai(() => tenlaiPayload(AUDIO_URL), {
			request: request({ voice: 'alloy' }),
			audioFetch: () => audioBytes(new Uint8Array([1])),
		});
		const body = JSON.parse(String(calls[0]!.init?.body)) as Record<string, unknown>;
		assert.equal((body.voice_setting as Record<string, unknown>).voice_id, 402000);
		assert.equal(result.response.status, 200);
	});

	it('rejects text longer than 100 characters without calling upstream', async () => {
		const { result, calls, audioCalls } = await dispatchTenlai(() => tenlaiPayload(AUDIO_URL), {
			request: request({ input: '字'.repeat(101) }),
			audioFetch: () => audioBytes(new Uint8Array([1])),
		});
		assert.equal(calls.length, 0);
		assert.equal(audioCalls.length, 0);
		assert.equal(result.response.status, 400);
		assert.equal(result.meta?.gatewayOriginated, true);
	});

	it('accepts exactly 100 characters', async () => {
		const { result, calls } = await dispatchTenlai(() => tenlaiPayload(AUDIO_URL), {
			request: request({ input: '字'.repeat(100) }),
			audioFetch: () => audioBytes(new Uint8Array([1])),
		});
		assert.equal(calls.length, 1);
		assert.equal(result.response.status, 200);
	});

	it('only accepts mp3 and pcm output formats', async () => {
		for (const responseFormat of ['mp3', 'pcm'] as const) {
			const { calls, result } = await dispatchTenlai(() => tenlaiPayload(AUDIO_URL), {
				request: request({ responseFormat }),
				audioFetch: () => audioBytes(new Uint8Array([1])),
			});
			assert.equal(calls.length, 1, responseFormat);
			assert.equal(result.response.status, 200, responseFormat);
		}
		for (const responseFormat of ['wav', 'flac', 'aac', 'opus'] as const) {
			const { result, calls, audioCalls } = await dispatchTenlai(() => tenlaiPayload(AUDIO_URL), {
				request: request({ responseFormat }),
				audioFetch: () => audioBytes(new Uint8Array([1])),
			});
			assert.equal(calls.length, 0, responseFormat);
			assert.equal(audioCalls.length, 0, responseFormat);
			assert.equal(result.response.status, 400, responseFormat);
			assert.equal(result.meta?.gatewayOriginated, true, responseFormat);
		}
	});
});

describe('tencent Tenlai TTS audio URL guard', () => {
	it('does not fetch a non-https audio URL', async () => {
		const { result, audioCalls } = await dispatchTenlai(
			() => tenlaiPayload('http://cdn.example.com/tts/abc.mp3'),
			{ audioFetch: () => audioBytes(new Uint8Array([1])) },
		);
		assert.equal(audioCalls.length, 0);
		assert.equal(result.response.status, 502);
		assert.equal(result.meta?.gatewayOriginated, true);
	});

	it('does not fetch loopback, private, link-local, metadata, localhost or IPv4-mapped IPv6 targets', async () => {
		const blocked = [
			'https://127.0.0.1/a.mp3',
			'https://10.1.2.3/a.mp3',
			'https://172.16.0.1/a.mp3',
			'https://192.168.1.1/a.mp3',
			'https://169.254.169.254/latest/meta-data',
			'https://localhost/a.mp3',
			'https://[::1]/a.mp3',
			'https://[fe80::1]/a.mp3',
			'https://[fc00::1]/a.mp3',
			'https://[::ffff:127.0.0.1]/a.mp3',
			'https://[::ffff:169.254.169.254]/a.mp3',
			// 展开写法与 IPv4 兼容写法：必须与压缩写法同样被拒
			'https://[0:0:0:0:0:0:0:1]/a.mp3',
			'https://[0:0:0:0:0:0:0:0]/a.mp3',
			'https://[::127.0.0.1]/a.mp3',
			'https://[fe80:0000:0000:0000:0000:0000:0000:0001]/a.mp3',
			'https://[FC00::1]/a.mp3',
		];
		for (const audioUrl of blocked) {
			const { result, audioCalls } = await dispatchTenlai(() => tenlaiPayload(audioUrl), {
				audioFetch: () => audioBytes(new Uint8Array([1])),
			});
			assert.equal(audioCalls.length, 0, audioUrl);
			assert.equal(result.response.status, 502, audioUrl);
			assert.equal(result.meta?.gatewayOriginated, true, audioUrl);
		}
	});

	it('rejects a public domain that resolves to a private or metadata address', async () => {
		for (const address of ['10.1.2.3', '169.254.169.254', '127.0.0.1', '0:0:0:0:0:0:0:1', '::127.0.0.1']) {
			const { result, audioCalls } = await dispatchTenlai(() => tenlaiPayload(AUDIO_URL), {
				resolveHost: async () => [address],
				audioFetch: () => audioBytes(new Uint8Array([1])),
			});
			assert.equal(audioCalls.length, 0, address);
			assert.equal(result.response.status, 502, address);
			assert.equal(result.meta?.gatewayOriginated, true, address);
		}
	});

	it('allows a public domain that resolves to a public address', async () => {
		const { result, audioCalls } = await dispatchTenlai(() => tenlaiPayload(AUDIO_URL), {
			resolveHost: async () => [PUBLIC_ADDRESS],
			audioFetch: () => audioBytes(new Uint8Array([1])),
		});
		assert.equal(audioCalls.length, 1);
		assert.equal(result.response.status, 200);
	});

	it('re-checks every redirect hop and does not follow an illegal hop', async () => {
		const { result, audioCalls } = await dispatchTenlai(() => tenlaiPayload(AUDIO_URL), {
			audioFetch: (url) =>
				url === AUDIO_URL ? redirectTo('http://cdn.example.com/next.mp3') : audioBytes(new Uint8Array([1])),
		});
		assert.equal(audioCalls.length, 1);
		assert.equal(result.response.status, 502);
		assert.equal(result.meta?.gatewayOriginated, true);
	});

	it('stops after three redirect hops and never follows a 3xx loop forever', async () => {
		const { result, audioCalls } = await dispatchTenlai(() => tenlaiPayload(AUDIO_URL), {
			audioFetch: () => redirectTo('https://cdn.example.com/loop.mp3'),
		});
		assert.equal(audioCalls.length, 4);
		assert.equal(result.response.status, 502);
		assert.equal(result.meta?.gatewayOriginated, true);
	});

	it('returns 502 without partial bytes when the audio fetch times out', async () => {
		const { result } = await dispatchTenlai(() => tenlaiPayload(AUDIO_URL), {
			audioFetch: hangingFetch,
			timeoutMs: 5,
		});
		assert.equal(result.response.status, 502);
		assert.equal(result.meta?.gatewayOriginated, true);
		assert.equal(result.meta?.audioEmitted, undefined);
	});

	it('returns 502 when the overall deadline is exceeded across hops', async () => {
		const { result } = await dispatchTenlai(() => tenlaiPayload(AUDIO_URL), {
			audioFetch: (url, init) =>
				url === AUDIO_URL
					? Promise.resolve(redirectTo('https://cdn.example.com/next.mp3'))
					: hangingFetch(url, init),
			timeoutMs: 5000,
			totalTimeoutMs: 5,
		});
		assert.equal(result.response.status, 502);
		assert.equal(result.meta?.gatewayOriginated, true);
	});

	it('returns 502 without fetching when host resolution exceeds the remaining budget', async () => {
		const { result, audioCalls } = await dispatchTenlai(() => tenlaiPayload(AUDIO_URL), {
			resolveHost: () => new Promise<readonly string[]>(() => undefined),
			totalTimeoutMs: 5,
			audioFetch: () => audioBytes(new Uint8Array([1])),
		});
		assert.equal(audioCalls.length, 0);
		assert.equal(result.response.status, 502);
		assert.equal(result.meta?.gatewayOriginated, true);
	});

	it('returns 502 without partial bytes when the body exceeds the shared audio byte limit', async () => {
		const { result } = await dispatchTenlai(() => tenlaiPayload(AUDIO_URL), {
			audioFetch: () => oversizedAudioResponse(),
		});
		assert.equal(result.response.status, 502);
		assert.equal(result.meta?.gatewayOriginated, true);
		const text = await result.response.text();
		assert.equal(text.length < AUDIO_MAX_BYTES, true);
	});

	it('returns 502 without partial bytes when the audio body breaks mid-stream', async () => {
		const { result } = await dispatchTenlai(() => tenlaiPayload(AUDIO_URL), {
			audioFetch: () => brokenAudioResponse(),
		});
		assert.equal(result.response.status, 502);
		assert.equal(result.meta?.gatewayOriginated, true);
		assert.equal(result.meta?.audioEmitted, undefined);
	});

	it('rejects a non-audio content type', async () => {
		const { result } = await dispatchTenlai(() => tenlaiPayload(AUDIO_URL), {
			audioFetch: () => audioBytes(new Uint8Array([1, 2]), 'text/html'),
		});
		assert.equal(result.response.status, 502);
		assert.equal(result.meta?.gatewayOriginated, true);
	});

	it('logs only protocol, host and status code', async () => {
		const { value, logs } = await captureLogs(() =>
			dispatchTenlai(() => tenlaiPayload(AUDIO_URL), {
				audioFetch: () => audioBytes(new Uint8Array([1]), 'text/html'),
			}),
		);
		assert.equal(value.result.response.status, 502);
		assert.equal(logs.length > 0, true);
		for (const line of logs) {
			assert.equal(line.startsWith('[Gateway Audio]'), true, line);
			assert.equal(line.includes('secret-signature'), false, line);
			assert.equal(line.includes('/tts/abc.mp3'), false, line);
			assert.equal(line.includes('sk-test'), false, line);
		}
	});
});

describe('tencent Tenlai TTS usage and failures', () => {
	it('marks the character source as estimated when upstream has no usage', async () => {
		const { result } = await dispatchTenlai(() => tenlaiPayload(AUDIO_URL), {
			audioFetch: () => audioBytes(new Uint8Array([1])),
		});
		const usage = await result.usagePromise;
		assert.equal(usage.audio_characters, undefined);
		assert.equal(result.meta?.audioCharactersSource, 'estimated');
		assert.equal(result.meta?.audioEmitted, true);
	});

	it('reads characters from usage.chars', async () => {
		const { result } = await dispatchTenlai(
			() => json({ data: { audio_url: AUDIO_URL }, usage: { chars: 5 } }),
			{ audioFetch: () => audioBytes(new Uint8Array([1])) },
		);
		const usage = await result.usagePromise;
		assert.equal(usage.audio_characters, 5);
		assert.equal(result.meta?.audioCharactersSource, 'upstream');
	});

	it('surfaces Tencent Response.Error from a 200 response instead of a misleading no-audio 502', async () => {
		const { result, audioCalls } = await dispatchTenlai(
			() => json({ Response: { Error: { Code: 'InvalidParameterValue', Message: "invalid value for field 'VoiceType'" }, RequestId: 'req-1' } }),
			{ audioFetch: () => audioBytes(new Uint8Array([1])) },
		);
		assert.equal(audioCalls.length, 0);
		assert.equal(result.response.status, 400);
		assert.equal(result.meta?.gatewayOriginated, true);
		assert.match(await result.response.text(), /InvalidParameterValue/);
	});

	it('returns 502 for non-parameter Tencent Response.Error from a 200 response', async () => {
		const { result, audioCalls } = await dispatchTenlai(
			() => json({ Response: { Error: { Code: 'InternalError', Message: 'upstream busy' } } }),
			{ audioFetch: () => audioBytes(new Uint8Array([1])) },
		);
		assert.equal(audioCalls.length, 0);
		assert.equal(result.response.status, 502);
		assert.match(await result.response.text(), /InternalError/);
	});

	it('returns 502 without fetching when the 2xx response has no audio URL', async () => {
		const { result, audioCalls } = await dispatchTenlai(() => json({ data: {} }), {
			audioFetch: () => audioBytes(new Uint8Array([1])),
		});
		assert.equal(audioCalls.length, 0);
		assert.equal(result.response.status, 502);
		assert.equal(result.meta?.gatewayOriginated, true);
	});

	it('produces no audio bytes for a non-2xx upstream response', async () => {
		const { result, audioCalls } = await dispatchTenlai(
			() => json({ error: { code: '500', message: 'upstream failed' } }, 500),
			{ audioFetch: () => audioBytes(new Uint8Array([1])) },
		);
		assert.equal(audioCalls.length, 0);
		assert.equal(result.response.status, 500);
		assert.equal(result.meta?.gatewayOriginated, undefined);
	});

	it('does not call upstream when the tencent speech endpoint is not configured', async () => {
		const { result, calls, audioCalls } = await dispatchTenlai(() => tenlaiPayload(AUDIO_URL), {
			route: tenlaiRoute({ providerEndpoints: {} }),
			audioFetch: () => audioBytes(new Uint8Array([1])),
		});
		assert.equal(calls.length, 0);
		assert.equal(audioCalls.length, 0);
		assert.equal(result.response.status, 502);
		assert.equal(result.meta?.gatewayOriginated, true);
	});

	it('posts to the dedicated audio.speech.tenlai template, not the MiniMax one', async () => {
		const { calls } = await dispatchTenlai(() => tenlaiPayload(AUDIO_URL), {
			audioFetch: () => audioBytes(new Uint8Array([1])),
		});
		assert.equal(calls.length, 1);
		assert.equal(calls[0]!.url, TENLAI_SPEECH_URL);
	});

	it('does not fall back to the MiniMax template when only audio.speech is configured', async () => {
		const { result, calls, audioCalls } = await dispatchTenlai(() => tenlaiPayload(AUDIO_URL), {
			route: tenlaiRoute({
				providerEndpoints: { tencent: { endpoints: { 'audio.speech': SPEECH_URL } } },
			}),
			audioFetch: () => audioBytes(new Uint8Array([1])),
		});
		assert.equal(calls.length, 0);
		assert.equal(audioCalls.length, 0);
		assert.equal(result.response.status, 502);
		assert.equal(result.meta?.gatewayOriginated, true);
	});
});

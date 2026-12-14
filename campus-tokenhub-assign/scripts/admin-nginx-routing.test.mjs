/**
 * 管理台 nginx 前缀剥离（4.2）。
 *
 * 约束（design D1 / spec「admin requests are stripped exactly once」）：
 * - 只有 `/tokenhub/admin/**` 被剥掉一次前缀，下游（Node 8789）收到根路径；
 * - query、请求体、Upgrade 头都不丢；
 * - `/tokenhub/admin` 与 `/tokenhub/admin/` 都不产生重定向循环；
 * - 同名非边界路径（`/tokenhub/administrator` 等）仍归推理网关；
 * - 门户（保留前缀）与推理网关（剥 `/tokenhub`）的 location 行为不变。
 *
 * 做法：用渲染后的真实配置启动隔离 nginx，配一个按端口分流的 **真读请求体** 的
 * Node 上游，直接断言“哪个上游收到了什么 URI / 方法 / 头 / body”，而不是解析配置
 * 文本，也不用 `$content_length` 这类只反映请求头的近似值。
 *
 * 依赖 Docker（本机需有 `nginx:1.27-alpine` 与 `node:22-alpine3.22`，可用
 * `NGINX_TEST_IMAGE` / `NGINX_TEST_UPSTREAM_IMAGE` 覆盖）；不触碰现有容器/网络/端口。
 * 运行：`npm run test:admin-nginx`（等价 `node --test scripts/admin-nginx-routing.test.mjs`）。
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TEMPLATE = join(ROOT, 'deploy', 'nginx.conf.template');
const NGINX_IMAGE = process.env.NGINX_TEST_IMAGE?.trim() || 'nginx:1.27-alpine';
const UPSTREAM_IMAGE = process.env.NGINX_TEST_UPSTREAM_IMAGE?.trim() || 'node:22-alpine3.22';

const suffix = `${Date.now()}-${process.pid}`;
const networkName = `octafuse-nginx-test-${suffix}`;
const echoName = `octafuse-nginx-echo-${suffix}`;
const gatewayName = `octafuse-nginx-gw-${suffix}`;

let workDir = '';
let gatewayPort = 0;

function docker(args) {
	const result = spawnSync('docker', args, { encoding: 'utf8' });
	if (result.status !== 0) {
		const stderr = typeof result.stderr === 'string' ? result.stderr.trim() : '';
		throw new Error(`docker ${args.join(' ')} failed (exit ${result.status})${stderr ? `: ${stderr}` : ''}`);
	}
	return typeof result.stdout === 'string' ? result.stdout.trim() : '';
}

function getFreePort() {
	return new Promise((resolve, reject) => {
		const server = createServer();
		server.listen(0, '127.0.0.1', () => {
			const address = server.address();
			const port = typeof address === 'object' && address ? address.port : 0;
			server.close((error) => (error ? reject(error) : resolve(port)));
		});
		server.on('error', reject);
	});
}

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 上游 echo：按端口区分 portal(3000) / proxy(8787) / admin(8789)，
 * 回显 nginx 真实转过来的 URI、方法、Upgrade 头和 **读完的请求体**。
 */
function echoServerSource() {
	return `import { createServer } from 'node:http';

const ports = (process.env.ECHO_PORTS || '3000,8787,8789').split(',');

for (const port of ports) {
	createServer((req, res) => {
		let body = '';
		req.setEncoding('utf8');
		req.on('data', (chunk) => {
			body += chunk;
		});
		req.on('end', () => {
			res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
			res.end(
				'upstream=' + port +
					'|uri=' + req.url +
					'|upgrade=' + (req.headers.upgrade || '') +
					'|method=' + req.method +
					'|body=' + body +
					// 客户端自带的伪造值若被 nginx 覆写，这里回显的就是真实来源地址
					'|cfip=' + String(req.headers['cf-connecting-ip'] || '')
			);
		});
	}).listen(Number(port), '0.0.0.0');
}
`;
}

function renderGatewayConfig() {
	const template = readFileSync(TEMPLATE, 'utf8');
	assert.ok(template.includes('${NGINX_PUBLIC_PROTO}'), 'template must use the NGINX_PUBLIC_PROTO placeholder');
	// envsubst 在容器里会把模板里所有占位符都替掉；这里必须一并渲染 NGINX_RESOLVER，
	// 否则 `resolver ${NGINX_RESOLVER}` 会以字面量进 nginx，nginx -t 直接报 host not found。
	return template
		.replaceAll('${NGINX_PUBLIC_PROTO}', 'https')
		.replaceAll('${NGINX_RESOLVER}', '127.0.0.11');
}

async function waitFor(label, check, timeoutMs = 30_000) {
	const startedAt = Date.now();
	let lastError = '';
	while (Date.now() - startedAt < timeoutMs) {
		try {
			if (await check()) return;
		} catch (error) {
			lastError = error instanceof Error ? error.message : String(error);
		}
		await sleep(250);
	}
	throw new Error(`${label} timed out${lastError ? ` (last error: ${lastError})` : ''}`);
}

async function probe(pathname, init) {
	const response = await fetch(`http://127.0.0.1:${gatewayPort}${pathname}`, init);
	const body = await response.text();
	return {
		status: response.status,
		location: response.headers.get('location'),
		setCookie: response.headers.get('set-cookie'),
		headers: Object.fromEntries(response.headers.entries()),
		body,
	};
}

/** undici 的 fetch 拒绝 `Upgrade` 头，升级相关断言走原始 http 客户端。 */
function rawProbe(pathname, headers) {
	return new Promise((resolve, reject) => {
		const request = httpRequest(
			{ host: '127.0.0.1', port: gatewayPort, path: pathname, method: 'GET', headers },
			(response) => {
				let body = '';
				response.setEncoding('utf8');
				response.on('data', (chunk) => {
					body += chunk;
				});
				response.on('end', () =>
					resolve({ status: response.statusCode, location: response.headers.location ?? null, body }),
				);
			},
		);
		request.on('error', reject);
		request.end();
	});
}

/** 上游 echo 的完整预期响应。 */
function expectEcho(port, uri, extra = {}) {
	const { upgrade = '', method = 'GET', body = '' } = extra;
	return `upstream=${port}|uri=${uri}|upgrade=${upgrade}|method=${method}|body=${body}`;
}

/** echo 末尾的 `|cfip=…` 是客户端地址，环境相关（docker 桥接网关），单独断言。 */
const CFIP_SUFFIX = /\|cfip=[^|]*$/;

function readCfip(body) {
	return /\|cfip=([^|]*)$/.exec(body)?.[1] ?? '';
}

function assertUpstream(probeResult, expected) {
	assert.equal(probeResult.status, 200, `expected 200, got ${probeResult.status}: ${probeResult.body}`);
	assert.equal(probeResult.location, null, `unexpected redirect to ${probeResult.location}`);
	const body = probeResult.body.replace(CFIP_SUFFIX, '');
	assert.equal(body, expected, `expected upstream echo "${expected}", got "${body}"`);
}

describe('admin nginx prefix strip', () => {
	before(async () => {
		// 必须放在 Docker Desktop 已共享的路径（仓库在 /Users 下）；/var/folders 的
		// TMPDIR 不在默认共享范围内，单文件 bind mount 会报 "not a directory"。
		workDir = join(ROOT, 'node_modules', '.cache', 'octafuse-nginx', suffix);
		mkdirSync(workDir, { recursive: true });
		writeFileSync(join(workDir, 'echo.mjs'), echoServerSource());
		writeFileSync(join(workDir, 'default.conf'), renderGatewayConfig());

		gatewayPort = await getFreePort();
		docker(['network', 'create', networkName]);
		docker([
			'run',
			'-d',
			'--name',
			echoName,
			'--network',
			networkName,
			'--network-alias',
			'portal',
			'--network-alias',
			'gateway-proxy',
			'--network-alias',
			'gateway-admin',
			'-v',
			`${join(workDir, 'echo.mjs')}:/echo.mjs:ro`,
			UPSTREAM_IMAGE,
			'node',
			'/echo.mjs',
		]);

		// 先做语法检查：渲染后的配置必须能被 nginx 接受。
		execFileSync(
			'docker',
			[
				'run',
				'--rm',
				'--network',
				networkName,
				'-v',
				`${join(workDir, 'default.conf')}:/etc/nginx/conf.d/default.conf:ro`,
				NGINX_IMAGE,
				'nginx',
				'-t',
			],
			{ encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
		);

		docker([
			'run',
			'-d',
			'--name',
			gatewayName,
			'--network',
			networkName,
			'-p',
			`127.0.0.1:${gatewayPort}:80`,
			'-v',
			`${join(workDir, 'default.conf')}:/etc/nginx/conf.d/default.conf:ro`,
			NGINX_IMAGE,
		]);

		await waitFor('gateway nginx', async () => (await probe('/nginx-health')).status === 200);
		// 上游是独立容器，起得比 nginx 慢；先确认三个端口都已监听，避免首个用例假失败。
		await waitFor('upstream echo', () => {
			for (const port of [3000, 8787, 8789]) {
				docker([
					'exec',
					echoName,
					'node',
					'-e',
					`fetch('http://127.0.0.1:${port}/warmup').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))`,
				]);
			}
			return true;
		});
	});

	after(() => {
		for (const name of [gatewayName, echoName]) {
			try {
				execFileSync('docker', ['rm', '-f', name], { stdio: 'ignore' });
			} catch {
				// ignore cleanup errors
			}
		}
		try {
			execFileSync('docker', ['network', 'rm', networkName], { stdio: 'ignore' });
		} catch {
			// ignore cleanup errors
		}
		if (workDir) rmSync(workDir, { recursive: true, force: true });
	});

	it('serves the admin root at "/" without a redirect', async () => {
		assertUpstream(await probe('/tokenhub/admin'), expectEcho(8789, '/'));
	});

	it('keeps the query string on the exact admin location', async () => {
		assertUpstream(await probe('/tokenhub/admin?from=mail&x=1'), expectEcho(8789, '/?from=mail&x=1'));
	});

	it('strips the prefix from admin pages, assets and API paths', async () => {
		assertUpstream(await probe('/tokenhub/admin/dashboard'), expectEcho(8789, '/dashboard'));
		assertUpstream(await probe('/tokenhub/admin/dashboard?tab=users'), expectEcho(8789, '/dashboard?tab=users'));
		assertUpstream(await probe('/tokenhub/admin/gateway/users/u-1'), expectEcho(8789, '/gateway/users/u-1'));
		assertUpstream(await probe('/tokenhub/admin/assets/index-abc.js'), expectEcho(8789, '/assets/index-abc.js'));
		assertUpstream(await probe('/tokenhub/admin/api/admin/models?limit=5'), expectEcho(8789, '/api/admin/models?limit=5'));
		assertUpstream(
			await probe('/tokenhub/admin/api/admin/playground/realtime?routeId=x'),
			expectEcho(8789, '/api/admin/playground/realtime?routeId=x'),
		);
	});

	it('does not loop when the request carries a trailing slash', async () => {
		assertUpstream(await probe('/tokenhub/admin/'), expectEcho(8789, '/'));
		assertUpstream(await probe('/tokenhub/admin/?tab=users'), expectEcho(8789, '/?tab=users'));
	});

	it('forwards the real request body and Upgrade header with the stripped path', async () => {
		const payload = JSON.stringify({ username: 'admin', password: 'x' });
		const posted = await probe('/tokenhub/admin/api/auth/login', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: payload,
		});
		assertUpstream(
			posted,
			expectEcho(8789, '/api/auth/login', { method: 'POST', body: payload }),
		);

		const upgraded = await rawProbe('/tokenhub/admin/api/admin/playground/realtime', {
			Upgrade: 'websocket',
			Connection: 'Upgrade',
		});
		assertUpstream(upgraded, expectEcho(8789, '/api/admin/playground/realtime', { upgrade: 'websocket' }));
	});

	it('keeps same-name non-boundary paths on the inference gateway', async () => {
		assertUpstream(await probe('/tokenhub/administrator'), expectEcho(8787, '/administrator'));
		assertUpstream(await probe('/tokenhub/adminfoo'), expectEcho(8787, '/adminfoo'));
	});

	it('seeds the Chinese default locale cookie only when the browser has none', async () => {
		const seeded = await probe('/tokenhub/admin/dashboard');
		assert.match(seeded.setCookie ?? '', /NEXT_LOCALE=zh/, 'first visit should seed NEXT_LOCALE=zh');
		assert.match(seeded.setCookie ?? '', /Path=\//, 'cookie must be readable by the admin SPA');

		const kept = await probe('/tokenhub/admin/dashboard', {
			headers: { cookie: 'NEXT_LOCALE=en' },
		});
		assert.equal(kept.setCookie, null, 'must not override an existing locale cookie');

		const exact = await probe('/tokenhub/admin');
		assert.match(exact.setCookie ?? '', /NEXT_LOCALE=zh/, 'exact admin entry should seed too');

		const portal = await probe('/tokenhub/portal/dashboard');
		assert.equal(portal.setCookie, null, 'portal responses must not carry the admin locale cookie');
	});

	it('adds security headers on every interface and overwrites a spoofed CF-Connecting-IP', async () => {
		const expectedHeaders = {
			'x-content-type-options': 'nosniff',
			'x-frame-options': 'DENY',
			'content-security-policy': "frame-ancestors 'none'",
			'referrer-policy': 'same-origin',
			'permissions-policy': 'camera=(), microphone=(), geolocation=()',
		};

		/** 断言某个响应带上全部安全头；label 只用于失败信息（body 里没有路径） */
		async function assertHeaders(label, pathname, init) {
			const result = await probe(pathname, init);
			for (const [name, value] of Object.entries(expectedHeaders)) {
				assert.equal(result.headers[name], value, `${label} 缺少 ${name}（${pathname}）`);
			}
			return result;
		}

		// server 层覆盖：门户、推理网关；三处自己写了 add_header 的 location 单独补
		await assertHeaders('portal', '/tokenhub/portal/dashboard');
		await assertHeaders('gateway', '/tokenhub/v1/models');
		await assertHeaders('admin exact', '/tokenhub/admin');
		await assertHeaders('admin prefix', '/tokenhub/admin/dashboard');
		await assertHeaders('health', '/nginx-health');
		// 302 也要带（旧成员前缀做的是 return 302，不是文档响应）
		await assertHeaders('member redirect', '/tokenhub/member', { redirect: 'manual' });

		// 上游收到的 CF-Connecting-IP 必须是真实来源（与不带伪造头时一致），否则
		// 换一个值就能换一个登录限流桶，审计 IP 也失去意义
		const plain = await probe('/tokenhub/admin/dashboard');
		const spoofed = await assertHeaders('admin spoofed', '/tokenhub/admin/dashboard', {
			headers: { 'cf-connecting-ip': '203.0.113.9' },
		});
		const realCfip = readCfip(plain.body);
		assert.ok(realCfip, `upstream should receive a client address: ${plain.body}`);
		assert.equal(readCfip(spoofed.body), realCfip);
		assert.notEqual(realCfip, '203.0.113.9');
		assertUpstream(spoofed, expectEcho(8789, '/dashboard'));
	});

	it('maps the legacy member prefix by sub-path', async () => {
		const opts = { redirect: 'manual' };

		const home = await probe('/tokenhub/member', opts);
		assert.equal(home.status, 302);
		assert.equal(home.location, '/tokenhub/portal/members');

		const list = await probe('/tokenhub/member/members', opts);
		assert.equal(list.status, 302);
		assert.equal(list.location, '/tokenhub/portal/members');

		// 深链必须保留剩余子路径与 query，不能被压平成成员列表页
		const deep = await probe('/tokenhub/member/members/review?x=1', opts);
		assert.equal(deep.status, 302);
		assert.equal(deep.location, '/tokenhub/portal/members/review?x=1');

		const settings = await probe('/tokenhub/member/settings', opts);
		assert.equal(settings.location, '/tokenhub/portal/settings');

		const admins = await probe('/tokenhub/member/admins', opts);
		assert.equal(admins.location, '/tokenhub/portal/settings/admins');

		const login = await probe('/tokenhub/member/login', opts);
		assert.equal(login.location, '/tokenhub/portal/login');

		// 旧接口不能返回 HTML（POST 被 302 成 GET 会丢 body），旧静态资源已不存在
		const api = await probe('/tokenhub/member/api/portal/members', { method: 'POST', redirect: 'manual' });
		assert.equal(api.status, 410);
		const asset = await probe('/tokenhub/member/_next/static/chunk.js', opts);
		assert.equal(asset.status, 404);

		const other = await probe('/tokenhub/member/whatever', opts);
		assert.equal(other.location, '/tokenhub/portal');
	});

	it('leaves the portal prefix and the gateway strip unchanged', async () => {
		assertUpstream(await probe('/tokenhub/portal/dashboard'), expectEcho(3000, '/tokenhub/portal/dashboard'));
		assertUpstream(await probe('/tokenhub/health'), expectEcho(8787, '/health'));
		assertUpstream(await probe('/tokenhub/v1/models?x=1'), expectEcho(8787, '/v1/models?x=1'));
	});

	it('keeps unknown public paths closed and the health endpoint local', async () => {
		const unknown = await probe('/');
		assert.equal(unknown.status, 404, `expected 404 for "/", got ${unknown.status}`);
		assert.equal((await probe('/nginx-health')).body, 'ok');
	});

	it('redirects the legacy host to the new domain with path and query intact', async () => {
		const legacy = await rawProbe('/tokenhub/portal/keys?x=1', {
			host: 'api.aiedu.tencent.com',
		});
		assert.equal(legacy.status, 308, `expected 308, got ${legacy.status}: ${legacy.body}`);
		assert.equal(legacy.location, 'https://zhiqi.woa.com/tokenhub/portal/keys?x=1');

		// 带端口也要命中（本地用老域名:8088 复现）
		const withPort = await rawProbe('/tokenhub/member/members', {
			host: 'api.aiedu.tencent.com:8088',
		});
		assert.equal(withPort.status, 308);
		assert.equal(withPort.location, 'https://zhiqi.woa.com/tokenhub/member/members');
	});

	it('keeps the model API on the legacy host', async () => {
		// 模型代理接口（/tokenhub/v1/*）的 base_url 已固化在学生端，老域名必须继续直通网关
		const models = await rawProbe('/tokenhub/v1/models?x=1', { host: 'api.aiedu.tencent.com' });
		assertUpstream(models, expectEcho(8787, '/v1/models?x=1'));

		// 带端口同样放行（本地用老域名:8088 复现）
		const chat = await rawProbe('/tokenhub/v1/chat/completions', {
			host: 'api.aiedu.tencent.com:8088',
		});
		assertUpstream(chat, expectEcho(8787, '/v1/chat/completions'));

		// 只有 /v1 这一层边界被放行，/v10 这类同名路径仍走整站跳转
		const nonBoundary = await rawProbe('/tokenhub/v10/models', { host: 'api.aiedu.tencent.com' });
		assert.equal(nonBoundary.status, 308);
		assert.equal(nonBoundary.location, 'https://zhiqi.woa.com/tokenhub/v10/models');
	});

	it('leaves the new host and unrelated hosts on normal routes', async () => {
		const current = await rawProbe('/tokenhub/portal/keys', { host: 'zhiqi.woa.com' });
		assertUpstream(current, expectEcho(3000, '/tokenhub/portal/keys'));
	});
});

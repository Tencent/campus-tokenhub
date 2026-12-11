import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	IP_ALLOWLIST_CONFIG_KEY,
	clientIpFromHeaders,
	ipRestrictedMessage,
	isIpAllowed,
	loadIpAllowlist,
	parseIpAllowlist,
	resetIpAllowlistCache,
} from './ip-allowlist';

describe('parseIpAllowlist', () => {
	it('空值 / 全空白 → null（不限制）', () => {
		assert.equal(parseIpAllowlist(''), null);
		assert.equal(parseIpAllowlist('   '), null);
		assert.equal(parseIpAllowlist(null), null);
	});

	it('支持逗号 / 换行 / 分号混合分隔与 CIDR', () => {
		const parsed = parseIpAllowlist('10.0.0.0/8, 192.168.1.10\n172.16.0.0/12;202.1.1.1');
		assert.ok(parsed);
		assert.equal(parsed.entries, 4);
		assert.equal(parsed.invalid, 0);
		assert.equal(isIpAllowed('10.2.3.4', parsed), true);
		assert.equal(isIpAllowed('192.168.1.10', parsed), true);
		assert.equal(isIpAllowed('192.168.1.11', parsed), false);
		assert.equal(isIpAllowed('172.20.0.1', parsed), true);
		assert.equal(isIpAllowed('8.8.8.8', parsed), false);
	});

	it('非法条目忽略；全部非法时按未配置处理', () => {
		const mixed = parseIpAllowlist('not-an-ip, 10.0.0.0/8');
		assert.ok(mixed);
		assert.equal(mixed.invalid, 1);
		assert.equal(mixed.entries, 1);

		assert.equal(parseIpAllowlist('abc, 300.1.1.1/8'), null);
	});

	it('支持 IPv6 前缀', () => {
		const parsed = parseIpAllowlist('2001:db8::/32');
		assert.ok(parsed);
		assert.equal(isIpAllowed('2001:db8::1', parsed), true);
		assert.equal(isIpAllowed('2001:db9::1', parsed), false);
	});
});

describe('clientIpFromHeaders', () => {
	it('优先级 cf-connecting-ip → x-real-ip → x-forwarded-for 首段', () => {
		assert.equal(
			clientIpFromHeaders({ cfConnectingIp: '1.1.1.1', realIp: '2.2.2.2', forwardedFor: '3.3.3.3, 4.4.4.4' }),
			'1.1.1.1'
		);
		assert.equal(clientIpFromHeaders({ realIp: '2.2.2.2', forwardedFor: '3.3.3.3' }), '2.2.2.2');
		assert.equal(clientIpFromHeaders({ forwardedFor: '3.3.3.3, 4.4.4.4' }), '3.3.3.3');
	});

	it('取不到合法 IP 时返回空串', () => {
		assert.equal(clientIpFromHeaders({}), '');
		assert.equal(clientIpFromHeaders({ forwardedFor: 'unknown' }), '');
	});
});

describe('ipRestrictedMessage', () => {
	it('回显被拦截的来源 IP', () => {
		assert.equal(ipRestrictedMessage('203.0.113.5'), 'Access from this IP is not allowed: 203.0.113.5');
	});

	it('取不到 IP 时标注 unknown，不出现空尾巴', () => {
		assert.equal(ipRestrictedMessage(''), 'Access from this IP is not allowed: unknown');
	});
});

describe('loadIpAllowlist', () => {
	it('读配置失败按未配置处理（不因读不到配置挡住全校）', async () => {
		resetIpAllowlistCache();
		const repos = {
			systemConfig: {
				getConfig: async () => {
					throw new Error('db down');
				},
			},
		};
		assert.equal(await loadIpAllowlist(repos, 1), null);
	});

	it('30 秒内复用缓存', async () => {
		resetIpAllowlistCache();
		let calls = 0;
		const repos = {
			systemConfig: {
				getConfig: async (key: string) => {
					assert.equal(key, IP_ALLOWLIST_CONFIG_KEY);
					calls += 1;
					return '10.0.0.0/8';
				},
			},
		};
		await loadIpAllowlist(repos, 1_000);
		await loadIpAllowlist(repos, 2_000);
		assert.equal(calls, 1);
		await loadIpAllowlist(repos, 1_000 + 31_000);
		assert.equal(calls, 2);
	});
});

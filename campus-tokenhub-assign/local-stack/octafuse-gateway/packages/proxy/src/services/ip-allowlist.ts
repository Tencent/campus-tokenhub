/**
 * 模型接口的访问来源限制（全校级 CIDR 白名单）。
 *
 * 配置来源：`system_config.MODEL_API_IP_ALLOWLIST`，逗号或换行分隔的 CIDR/IP；
 * 留空或不配置 = 不限制（保持升级前后行为一致）。
 *
 * 语义：
 * - 只在「已通过 API Key 鉴权」的模型接口上校验，`/v1/me`、`/v1/models` 不拦；
 * - 命中拒绝时返回 403 `gateway.ip_restricted`，`error` 文案回显被拦截的来源 IP，
 *   同时打一条带 IP 与 keyId 的告警日志；
 * - 客户端 IP 取 `cf-connecting-ip` → `x-real-ip` → `x-forwarded-for` 首段，
 *   与 `routes/oauth-server.ts` 的取法保持一致。
 *
 * 缓存：白名单是低频变更的运维配置，进程内缓存 30 秒，避免每个请求都读库。
 */
import { BlockList, isIP } from 'node:net';

export const IP_ALLOWLIST_CONFIG_KEY = 'MODEL_API_IP_ALLOWLIST';

const CACHE_TTL_MS = 30_000;

export type ParsedIpAllowlist = {
	/** 原始条目数（仅用于日志） */
	entries: number;
	/** 非法条目数（写错格式时只告警，不阻断全站） */
	invalid: number;
	list: BlockList;
};

type CacheEntry = { readAt: number; value: ParsedIpAllowlist | null };

let cache: CacheEntry | null = null;

/** 解析配置值；空值返回 null（= 不限制） */
export function parseIpAllowlist(raw: string | null | undefined): ParsedIpAllowlist | null {
	const tokens = (raw ?? '')
		.split(/[\s,;]+/)
		.map((token) => token.trim())
		.filter(Boolean);
	if (tokens.length === 0) return null;

	const list = new BlockList();
	let invalid = 0;
	for (const token of tokens) {
		const slash = token.lastIndexOf('/');
		const address = slash > 0 ? token.slice(0, slash) : token;
		const family = isIP(address);
		if (family === 0) {
			invalid += 1;
			continue;
		}
		const type = family === 4 ? 'ipv4' : 'ipv6';
		if (slash > 0) {
			const prefix = Number(token.slice(slash + 1));
			const bits = family === 4 ? 32 : 128;
			if (!Number.isInteger(prefix) || prefix < 0 || prefix > bits) {
				invalid += 1;
				continue;
			}
			list.addSubnet(address, prefix, type);
		} else {
			list.addAddress(address, type);
		}
	}

	// 全部条目都写错时按「未配置」处理，避免把全校挡在门外；由日志提示管理员修正
	if (invalid === tokens.length) return null;
	return { entries: tokens.length - invalid, invalid, list };
}

/** 单个 IP 是否允许访问（未配置 = 允许） */
export function isIpAllowed(ip: string, allowlist: ParsedIpAllowlist | null): boolean {
	if (!allowlist) return true;
	const family = isIP(ip);
	if (family === 0) return false;
	return allowlist.list.check(ip, family === 4 ? 'ipv4' : 'ipv6');
}

/** 从请求头解析客户端 IP；取不到时返回空串 */
export function clientIpFromHeaders(headers: {
	cfConnectingIp?: string | null;
	realIp?: string | null;
	forwardedFor?: string | null;
}): string {
	const candidates = [
		headers.cfConnectingIp?.trim(),
		headers.realIp?.trim(),
		headers.forwardedFor?.split(',')[0]?.trim(),
	];
	return candidates.find((value) => value && isIP(value) !== 0) ?? '';
}

/**
 * 403 拒绝文案：回显被拦截的来源 IP。
 *
 * 用户多在校内 NAT 后面，自己并不知道出口 IP；不带这条，用户报障时只能凭猜。
 */
export function ipRestrictedMessage(ip: string): string {
	return `Access from this IP is not allowed: ${ip || 'unknown'}`;
}

type ConfigReader = { systemConfig: { getConfig(key: string): Promise<string | null | undefined> } };

/**
 * 读取并缓存白名单。
 *
 * 读库失败按「未配置」处理（不因为运维配置读不到就把所有人 403），只打告警。
 */
export async function loadIpAllowlist(
	repos: ConfigReader,
	now: number = Date.now()
): Promise<ParsedIpAllowlist | null> {
	if (cache && now - cache.readAt < CACHE_TTL_MS) return cache.value;
	try {
		const raw = await repos.systemConfig.getConfig(IP_ALLOWLIST_CONFIG_KEY);
		const parsed = parseIpAllowlist(raw);
		if (parsed?.invalid) {
			console.warn(
				`[Gateway IpAllowlist] ${parsed.invalid} 条配置无法解析，已忽略；生效 ${parsed.entries} 条`
			);
		}
		cache = { readAt: now, value: parsed };
		return parsed;
	} catch (error) {
		console.warn('[Gateway IpAllowlist] 读取配置失败，本次按未配置处理：', error);
		cache = { readAt: now, value: null };
		return null;
	}
}

/** 测试用：清空进程内缓存 */
export function resetIpAllowlistCache(): void {
	cache = null;
}

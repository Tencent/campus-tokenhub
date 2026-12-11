/**
 * SCRAM 挑战 state 与改密票据的签名/验签，以及登录失败限流。
 *
 * state 只用于防篡改与防重放，不承载“账号是否存在”的标记；
 * 载荷可被客户端 base64url 解码，因此字段白名单必须保持最小。
 */

import { bytesToBase64 } from './scram';

const encoder = new TextEncoder();

export type LoginStatePayload = {
	v: 1;
	kind: 'login';
	u: string;
	cn: string;
	sn: string;
	exp: number;
	sid?: string;
	purpose: 'login' | 'change';
};

export type ChangeTicketPayload = {
	v: 1;
	kind: 'change';
	uid: string;
	u: string;
	sid: string;
	pv: string;
	exp: number;
};

export type ScramTokenPayload = LoginStatePayload | ChangeTicketPayload;

export class ChallengeError extends Error {
	readonly code: string;

	constructor(code: string, message: string) {
		super(message);
		this.name = 'ChallengeError';
		this.code = code;
	}
}

function secret(): string {
	const value = (process.env.PORTAL_SESSION_SECRET ?? '').trim();
	if (value.length < 32) {
		throw new ChallengeError(
			'secret_missing',
			'PORTAL_SESSION_SECRET 未配置或长度不足 32，无法签名 SCRAM 挑战'
		);
	}
	return value;
}

function base64url(bytes: Uint8Array): string {
	return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64url(value: string): Uint8Array {
	const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
	const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
	const binary = atob(padded);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

function asBufferSource(bytes: Uint8Array): BufferSource {
	return bytes as unknown as BufferSource;
}

async function hmac(data: Uint8Array): Promise<Uint8Array> {
	const key = await crypto.subtle.importKey(
		'raw',
		asBufferSource(encoder.encode(secret())),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign']
	);
	const signature = await crypto.subtle.sign('HMAC', key, asBufferSource(data));
	return new Uint8Array(signature);
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
	return diff === 0;
}

export async function signToken(payload: ScramTokenPayload): Promise<string> {
	const body = base64url(encoder.encode(JSON.stringify(payload)));
	const signature = base64url(await hmac(encoder.encode(body)));
	return `${body}.${signature}`;
}

export async function verifyToken<T extends ScramTokenPayload>(token: string): Promise<T> {
	const [body, signature, extra] = token.split('.');
	if (!body || !signature || extra !== undefined) {
		throw new ChallengeError('challenge_invalid', '挑战格式不正确');
	}
	const expected = base64url(await hmac(encoder.encode(body)));
	if (!timingSafeEqual(fromBase64url(signature), fromBase64url(expected))) {
		throw new ChallengeError('challenge_invalid', '挑战签名不正确');
	}
	let payload: T;
	try {
		payload = JSON.parse(new TextDecoder().decode(fromBase64url(body))) as T;
	} catch {
		throw new ChallengeError('challenge_invalid', '挑战内容不正确');
	}
	if (typeof payload.exp !== 'number' || payload.exp < Date.now()) {
		throw new ChallengeError('challenge_expired', '挑战已过期，请重新登录');
	}
	return payload;
}

export async function createLoginState(input: {
	username: string;
	clientNonce: string;
	serverNonce: string;
	purpose: 'login' | 'change';
	sid?: string;
	ttlMs?: number;
}): Promise<string> {
	return signToken({
		v: 1,
		kind: 'login',
		u: input.username,
		cn: input.clientNonce,
		sn: input.serverNonce,
		exp: Date.now() + (input.ttlMs ?? 2 * 60 * 1000),
		sid: input.sid,
		purpose: input.purpose,
	});
}

export async function createChangeTicket(input: {
	userId: string;
	username: string;
	sid: string;
	passwordUpdatedAt: string;
	ttlMs?: number;
}): Promise<string> {
	return signToken({
		v: 1,
		kind: 'change',
		uid: input.userId,
		u: input.username,
		sid: input.sid,
		pv: input.passwordUpdatedAt,
		exp: Date.now() + (input.ttlMs ?? 5 * 60 * 1000),
	});
}

type Bucket = { count: number; firstAt: number; blockedUntil: number };

export class LoginRateLimiter {
	private readonly buckets = new Map<string, Bucket>();

	constructor(
		private readonly maxAttempts = 5,
		private readonly windowMs = 5 * 60 * 1000,
		private readonly blockMs = 5 * 60 * 1000
	) {}

	check(key: string, now = Date.now()): { ok: true } | { ok: false; retryAfterMs: number } {
		const bucket = this.buckets.get(key);
		if (!bucket) return { ok: true };
		if (bucket.blockedUntil > now) {
			return { ok: false, retryAfterMs: bucket.blockedUntil - now };
		}
		if (now - bucket.firstAt > this.windowMs) {
			this.buckets.delete(key);
			return { ok: true };
		}
		return { ok: true };
	}

	fail(key: string, now = Date.now()): void {
		const bucket = this.buckets.get(key);
		if (!bucket || now - bucket.firstAt > this.windowMs) {
			this.buckets.set(key, { count: 1, firstAt: now, blockedUntil: 0 });
			return;
		}
		bucket.count += 1;
		if (bucket.count >= this.maxAttempts) {
			bucket.blockedUntil = now + this.blockMs;
		}
	}

	reset(key: string): void {
		this.buckets.delete(key);
	}

	clear(): void {
		this.buckets.clear();
	}
}

/**
 * 未知账号的确定性伪盐：同一用户名每次返回相同值，避免通过“盐是否稳定”枚举账号。
 * 不是真实凭据的盐，只用于让 SCRAM 交互看起来与真实账号一致。
 */
export async function deriveDummySalt(username: string): Promise<string> {
	const digest = await crypto.subtle.digest(
		'SHA-256',
		asBufferSource(encoder.encode(`${secret()}:dummy-salt:v1:${username}`))
	);
	return bytesToBase64(new Uint8Array(digest).slice(0, 16));
}

/**
 * 门户浏览器端 SCRAM-SHA-256（与网关共用 RFC 7677 向量）。
 * 只依赖 Web Crypto，不引入 Node 专用 API。
 */

/**
 * SCRAM-SHA-256（RFC 7677，无 channel binding）。
 *
 * 只依赖 Web Crypto（Node 22 与浏览器均可用），不引入第三方依赖。
 * 服务端只存 salt / iterations / StoredKey / ServerKey，永远不存明文口令。
 */

export const DEFAULT_SCRAM_ITERATIONS = 210_000;
export const MIN_SCRAM_ITERATIONS = 100_000;
export const MAX_SCRAM_ITERATIONS = 500_000;
export const SCRAM_SALT_BYTES = 16;
export const SCRAM_KEY_BYTES = 32;

export const BASE64URL_RE = /^[A-Za-z0-9+/]+={0,2}$/;

const encoder = new TextEncoder();

export type ScramVerifier = {
	salt: string;
	iterations: number;
	storedKey: string;
	serverKey: string;
};

export type ScramClientFirst = {
	bare: string;
	username: string;
	clientNonce: string;
};

export class ScramError extends Error {
	readonly code: string;

	constructor(code: string, message: string) {
		super(message);
		this.name = 'ScramError';
		this.code = code;
	}
}

function subtle(): SubtleCrypto {
	const value = globalThis.crypto?.subtle;
	if (!value) throw new ScramError('crypto_unavailable', '当前环境不支持 Web Crypto');
	return value;
}

function asBufferSource(bytes: Uint8Array): BufferSource {
	return bytes as unknown as BufferSource;
}

function randomBytes(length: number): Uint8Array {
	const bytes = new Uint8Array(length);
	globalThis.crypto.getRandomValues(bytes);
	return bytes;
}

export function bytesToBase64(bytes: Uint8Array): string {
	let binary = '';
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary);
}

export function base64ToBytes(value: string): Uint8Array {
	const binary = atob(value);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

export function normalizePassword(password: string): string {
	return password.normalize('NFKC');
}

function concat(...parts: Uint8Array[]): Uint8Array {
	const length = parts.reduce((sum, part) => sum + part.length, 0);
	const out = new Uint8Array(length);
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
}

async function hmac(keyBytes: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
	const key = await subtle().importKey('raw', asBufferSource(keyBytes), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
	const signature = await subtle().sign('HMAC', key, asBufferSource(data));
	return new Uint8Array(signature);
}

async function sha256(data: Uint8Array): Promise<Uint8Array> {
	const digest = await subtle().digest('SHA-256', asBufferSource(data));
	return new Uint8Array(digest);
}

async function saltedPassword(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
	const key = await subtle().importKey(
		'raw',
		asBufferSource(encoder.encode(normalizePassword(password))),
		'PBKDF2',
		false,
		['deriveBits']
	);
	const bits = await subtle().deriveBits(
		{ name: 'PBKDF2', salt: asBufferSource(salt), iterations, hash: 'SHA-256' },
		key,
		SCRAM_KEY_BYTES * 8
	);
	return new Uint8Array(bits);
}

export function assertIterations(iterations: number): void {
	if (!Number.isInteger(iterations) || iterations < MIN_SCRAM_ITERATIONS || iterations > MAX_SCRAM_ITERATIONS) {
		throw new ScramError('invalid_iterations', `迭代数必须在 ${MIN_SCRAM_ITERATIONS}–${MAX_SCRAM_ITERATIONS} 之间`);
	}
}

export async function deriveVerifier(input: {
	password: string;
	salt?: Uint8Array;
	iterations?: number;
}): Promise<ScramVerifier> {
	const iterations = input.iterations ?? DEFAULT_SCRAM_ITERATIONS;
	const salt = input.salt ?? randomBytes(SCRAM_SALT_BYTES);
	const salted = await saltedPassword(input.password, salt, iterations);
	const clientKey = await hmac(salted, encoder.encode('Client Key'));
	const storedKey = await sha256(clientKey);
	const serverKey = await hmac(salted, encoder.encode('Server Key'));
	return {
		salt: bytesToBase64(salt),
		iterations,
		storedKey: bytesToBase64(storedKey),
		serverKey: bytesToBase64(serverKey),
	};
}

export function parseClientFirst(message: string): ScramClientFirst {
	const value = message.trim();
	const bare = value.startsWith('n,,') ? value.slice(3) : value;
	const match = /^n=([^,]*),r=([^,]*)$/.exec(bare);
	if (!match) throw new ScramError('invalid_client_first', 'client-first 格式不正确');
	return {
		bare,
		username: match[1].replace(/=2C/g, ',').replace(/=3D/g, '='),
		clientNonce: match[2],
	};
}

export function buildServerFirst(input: {
	clientFirstBare: string;
	salt: string;
	iterations: number;
	serverNonce: string;
}): { serverFirst: string; nonce: string } {
	const parsed = parseClientFirst(input.clientFirstBare);
	const nonce = `${parsed.clientNonce}${input.serverNonce}`;
	return {
		serverFirst: `r=${nonce},s=${input.salt},i=${input.iterations}`,
		nonce,
	};
}

export function buildClientFinalWithoutProof(nonce: string): string {
	return `c=biws,r=${nonce}`;
}

export function buildAuthMessage(
	clientFirstBare: string,
	serverFirst: string,
	clientFinalWithoutProof: string
): string {
	return `${clientFirstBare},${serverFirst},${clientFinalWithoutProof}`;
}

export async function computeClientProof(input: {
	password: string;
	salt: string;
	iterations: number;
	clientFirstBare: string;
	serverFirst: string;
	clientFinalWithoutProof: string;
}): Promise<string> {
	const salted = await saltedPassword(input.password, base64ToBytes(input.salt), input.iterations);
	const clientKey = await hmac(salted, encoder.encode('Client Key'));
	const storedKey = await sha256(clientKey);
	const authMessage = encoder.encode(
		buildAuthMessage(input.clientFirstBare, input.serverFirst, input.clientFinalWithoutProof)
	);
	const clientSignature = await hmac(storedKey, authMessage);
	const proof = new Uint8Array(clientKey.length);
	for (let i = 0; i < clientKey.length; i += 1) proof[i] = clientKey[i] ^ clientSignature[i];
	return bytesToBase64(proof);
}

export async function verifyClientProof(input: {
	storedKey: string;
	clientFirstBare: string;
	serverFirst: string;
	clientFinalWithoutProof: string;
	proof: string;
}): Promise<boolean> {
	const authMessage = encoder.encode(
		buildAuthMessage(input.clientFirstBare, input.serverFirst, input.clientFinalWithoutProof)
	);
	const storedKey = base64ToBytes(input.storedKey);
	const clientSignature = await hmac(storedKey, authMessage);
	const proof = base64ToBytes(input.proof);
	if (proof.length !== clientSignature.length) return false;
	const clientKey = new Uint8Array(proof.length);
	for (let i = 0; i < proof.length; i += 1) clientKey[i] = proof[i] ^ clientSignature[i];
	const candidate = await sha256(clientKey);
	if (candidate.length !== storedKey.length) return false;
	let diff = 0;
	for (let i = 0; i < candidate.length; i += 1) diff |= candidate[i] ^ storedKey[i];
	return diff === 0;
}

export async function computeServerSignature(input: {
	serverKey: string;
	clientFirstBare: string;
	serverFirst: string;
	clientFinalWithoutProof: string;
}): Promise<string> {
	const authMessage = encoder.encode(
		buildAuthMessage(input.clientFirstBare, input.serverFirst, input.clientFinalWithoutProof)
	);
	return bytesToBase64(await hmac(base64ToBytes(input.serverKey), authMessage));
}

export function randomNonce(length = 24): string {
	return bytesToBase64(randomBytes(length)).replace(/[^A-Za-z0-9+/]/g, '').slice(0, length);
}

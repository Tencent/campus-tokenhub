/**
 * 本地账号 SCRAM 登录与改密票据服务。
 *
 * 门户只转发 start/finish；网关负责查 verifier、校验 proof、签发 challenge state。
 * 未知账号使用确定性伪盐 + dummy verifier，保持与真实账号相同的交互与错误码。
 */

import type { GatewayRepositories } from '@octafuse/core';
import { AdminServiceError, badRequest } from './errors';
import {
	LoginRateLimiter,
	ChallengeError,
	createChangeTicket,
	createLoginState,
	deriveDummySalt,
	verifyToken,
	type LoginStatePayload,
} from '../../local-auth/challenge';
import {
	createCredentials,
	findCredentialsByUsername,
	localAuthSql,
	normalizeUsername,
	replaceVerifier,
	type LocalCredentialRow,
} from '../../local-auth/credentials-store';
import {
	BASE64URL_RE,
	DEFAULT_SCRAM_ITERATIONS,
	buildAuthMessage,
	buildServerFirst,
	computeServerSignature,
	deriveVerifier,
	randomNonce,
	verifyClientProof,
	type ScramVerifier,
} from '../../local-auth/scram';

const loginLimiter = new LoginRateLimiter(5, 5 * 60 * 1000, 5 * 60 * 1000);

let dummyVerifierPromise: Promise<ScramVerifier> | null = null;
function dummyVerifier(): Promise<ScramVerifier> {
	return (dummyVerifierPromise ??= deriveVerifier({
		password: 'campus-tokenhub-dummy-password-not-a-real-account',
		iterations: DEFAULT_SCRAM_ITERATIONS,
	}));
}

export type LocalAuthUser = {
	id: string;
	username: string;
	name: string | null;
	email: string | null;
	departmentId: string | null;
	mustChangePassword: boolean;
};

export type LocalAuthStartResult = {
	state: string;
	serverFirst: string;
	salt: string;
	iterations: number;
};

export type LocalAuthFinishResult = {
	serverSignature: string;
	user: LocalAuthUser;
	changeTicket?: string;
};

function rateLimitError(retryAfterMs: number): AdminServiceError {
	return new AdminServiceError(
		429,
		`尝试次数过多，请在 ${Math.ceil(retryAfterMs / 1000)} 秒后重试`
	);
}

function toUser(row: LocalCredentialRow): LocalAuthUser {
	return {
		id: row.userId,
		username: row.username,
		name: row.name,
		email: row.email,
		departmentId: row.departmentId,
		mustChangePassword: row.mustChangePassword,
	};
}

function normalizeNonce(value: string): string {
	const nonce = value.trim();
	if (!/^[A-Za-z0-9+/=._-]{8,128}$/.test(nonce)) {
		throw badRequest('client_nonce is invalid');
	}
	return nonce;
}

function clientFirstBare(username: string, clientNonce: string): string {
	return `n=${username.replace(/=/g, '=3D').replace(/,/g, '=2C')},r=${clientNonce}`;
}

export async function startLocalLogin(
	repositories: GatewayRepositories,
	input: { username?: unknown; client_nonce?: unknown; purpose?: unknown; sid?: unknown }
): Promise<LocalAuthStartResult> {
	if (typeof input.username !== 'string' || !input.username.trim()) {
		throw badRequest('username is required');
	}
	if (typeof input.client_nonce !== 'string') {
		throw badRequest('client_nonce is required');
	}
	const purpose = input.purpose === 'change' ? 'change' : 'login';
	if (purpose === 'change' && typeof input.sid !== 'string') {
		throw badRequest('sid is required for password change');
	}

	let username: string;
	try {
		username = normalizeUsername(input.username);
	} catch {
		throw badRequest('username is invalid');
	}
	const clientNonce = normalizeNonce(input.client_nonce);
	const sid = typeof input.sid === 'string' ? input.sid : undefined;

	const limited = loginLimiter.check(`username:${username}`);
	if (!limited.ok) throw rateLimitError(limited.retryAfterMs);

	const sql = localAuthSql(repositories);
	const row = await findCredentialsByUsername(sql, username);
	const salt = row?.salt ?? (await deriveDummySalt(username));
	const iterations = row?.iterations ?? DEFAULT_SCRAM_ITERATIONS;
	const serverNonce = randomNonce(24);
	const server = buildServerFirst({
		clientFirstBare: clientFirstBare(username, clientNonce),
		salt,
		iterations,
		serverNonce,
	});
	const state = await createLoginState({
		username,
		clientNonce,
		serverNonce,
		purpose,
		sid,
	});
	return { state, serverFirst: server.serverFirst, salt, iterations };
}

export async function finishLocalLogin(
	repositories: GatewayRepositories,
	input: { state?: unknown; client_final?: unknown; proof?: unknown }
): Promise<LocalAuthFinishResult> {
	if (typeof input.state !== 'string' || typeof input.client_final !== 'string' || typeof input.proof !== 'string') {
		throw badRequest('state, client_final and proof are required');
	}
	let payload: LoginStatePayload;
	try {
		const verified = await verifyToken(input.state);
		if (verified.kind !== 'login') throw new ChallengeError('challenge_invalid', '挑战类型不正确');
		payload = verified;
	} catch (error) {
		if (error instanceof ChallengeError) {
			throw new AdminServiceError(error.code === 'challenge_expired' ? 400 : 401, error.message);
		}
		throw error;
	}

	if (payload.purpose === 'change' && !payload.sid) {
		throw badRequest('sid is required for password change');
	}

	const limited = loginLimiter.check(`username:${payload.u}`);
	if (!limited.ok) throw rateLimitError(limited.retryAfterMs);

	const sql = localAuthSql(repositories);
	const row = await findCredentialsByUsername(sql, payload.u);
	const verifier = row
		? { salt: row.salt, iterations: row.iterations, storedKey: row.storedKey, serverKey: row.serverKey }
		: await dummyVerifier();

	if (!BASE64URL_RE.test(input.proof)) {
		loginLimiter.fail(`username:${payload.u}`);
		throw new AdminServiceError(401, 'invalid_credentials');
	}

	const expectedNonce = `${payload.cn}${payload.sn}`;
	const serverFirst = `r=${expectedNonce},s=${verifier.salt},i=${verifier.iterations}`;
	const rawFinal = input.client_final.trim();
	const clientFinalWithoutProof = rawFinal.includes(',p=')
		? rawFinal.slice(0, rawFinal.indexOf(',p='))
		: rawFinal;
	if (!clientFinalWithoutProof.startsWith(`c=biws,r=${expectedNonce}`)) {
		loginLimiter.fail(`username:${payload.u}`);
		throw new AdminServiceError(401, 'invalid_credentials');
	}

	const authMessage = buildAuthMessage(
		clientFirstBare(payload.u, payload.cn),
		serverFirst,
		clientFinalWithoutProof
	);
	const ok = await verifyClientProof({
		storedKey: verifier.storedKey,
		clientFirstBare: clientFirstBare(payload.u, payload.cn),
		serverFirst,
		clientFinalWithoutProof,
		proof: input.proof,
	});
	if (!ok || !row) {
		loginLimiter.fail(`username:${payload.u}`);
		throw new AdminServiceError(401, 'invalid_credentials');
	}

	loginLimiter.reset(`username:${payload.u}`);
	const serverSignature = await computeServerSignature({
		serverKey: verifier.serverKey,
		clientFirstBare: clientFirstBare(payload.u, payload.cn),
		serverFirst,
		clientFinalWithoutProof,
	});

	const result: LocalAuthFinishResult = {
		serverSignature,
		user: toUser(row),
	};
	if (payload.purpose === 'change') {
		result.changeTicket = await createChangeTicket({
			userId: row.userId,
			username: row.username,
			sid: payload.sid!,
			passwordUpdatedAt: row.passwordUpdatedAt,
		});
	}
	return result;
}

/** 自助改密：换 verifier，并校验票据中的 userId / pv。 */
export async function changePasswordWithTicket(
	repositories: GatewayRepositories,
	input: {
		userId: string;
		changeTicket: string;
		verifier: ScramVerifier;
		currentSid?: string;
	}
): Promise<void> {
	const payload = await verifyToken(input.changeTicket).catch((error: unknown) => {
		if (error instanceof ChallengeError) {
			throw new AdminServiceError(error.code === 'challenge_expired' ? 400 : 401, error.message);
		}
		throw error;
	});
	if (payload.kind !== 'change') throw badRequest('change_ticket is invalid');
	if (payload.uid !== input.userId) throw new AdminServiceError(403, 'change_ticket does not belong to this user');
	if (input.currentSid && payload.sid !== input.currentSid) {
		throw new AdminServiceError(403, 'change_ticket does not belong to this session');
	}
	const sql = localAuthSql(repositories);
	await replaceVerifier(sql, {
		userId: input.userId,
		verifier: input.verifier,
		mustChangePassword: false,
		expectedUpdatedAt: payload.pv,
	});
}

/** 管理员重置：只接受 verifier，置强制改密。 */
export async function resetPassword(
	repositories: GatewayRepositories,
	input: { userId: string; verifier: ScramVerifier }
): Promise<void> {
	const sql = localAuthSql(repositories);
	await replaceVerifier(sql, {
		userId: input.userId,
		verifier: input.verifier,
		mustChangePassword: true,
	});
}

export { createCredentials, localAuthSql };

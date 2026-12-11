import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import {
	ChallengeError,
	LoginRateLimiter,
	createChangeTicket,
	createLoginState,
	signToken,
	verifyToken,
} from './challenge';

const previous = process.env.PORTAL_SESSION_SECRET;

before(() => {
	process.env.PORTAL_SESSION_SECRET = 'test-secret-0123456789abcdef0123456789';
});

after(() => {
	if (previous === undefined) delete process.env.PORTAL_SESSION_SECRET;
	else process.env.PORTAL_SESSION_SECRET = previous;
});

describe('SCRAM state 与改密票据', () => {
	it('签发并验签登录 state', async () => {
		const token = await createLoginState({
			username: 'student01',
			clientNonce: 'cn',
			serverNonce: 'sn',
			purpose: 'login',
			sid: 'sid-1',
		});
		const payload = await verifyToken(token);
		assert.equal(payload.kind, 'login');
		if (payload.kind !== 'login') return;
		assert.equal(payload.u, 'student01');
		assert.equal(payload.sid, 'sid-1');
		assert.equal(payload.purpose, 'login');
	});

	it('拒绝篡改与过期', async () => {
		const token = await createLoginState({
			username: 'student01',
			clientNonce: 'cn',
			serverNonce: 'sn',
			purpose: 'login',
		});
		const [body, signature] = token.split('.');
		await assert.rejects(
			() => verifyToken(`${body}x.${signature}`),
			(error: unknown) => error instanceof ChallengeError && error.code === 'challenge_invalid'
		);

		const expired = await createLoginState({
			username: 'student01',
			clientNonce: 'cn',
			serverNonce: 'sn',
			purpose: 'login',
			ttlMs: -1000,
		});
		await assert.rejects(
			() => verifyToken(expired),
			(error: unknown) => error instanceof ChallengeError && error.code === 'challenge_expired'
		);
	});

	it('改密票据绑定 userId / sid / pv', async () => {
		const token = await createChangeTicket({
			userId: 'u1',
			username: 'student01',
			sid: 'sid-1',
			passwordUpdatedAt: '2026-12-10T00:00:00.000Z',
		});
		const payload = await verifyToken(token);
		assert.equal(payload.kind, 'change');
		if (payload.kind !== 'change') return;
		assert.deepEqual(
			{ uid: payload.uid, sid: payload.sid, pv: payload.pv },
			{ uid: 'u1', sid: 'sid-1', pv: '2026-12-10T00:00:00.000Z' }
		);
	});

	it('缺少 secret 时拒绝签名', async () => {
		delete process.env.PORTAL_SESSION_SECRET;
		await assert.rejects(
			() =>
				signToken({
					v: 1,
					kind: 'login',
					u: 'u',
					cn: 'c',
					sn: 's',
					exp: Date.now() + 1000,
					purpose: 'login',
				}),
			(error: unknown) => error instanceof ChallengeError && error.code === 'secret_missing'
		);
		process.env.PORTAL_SESSION_SECRET = 'test-secret-0123456789abcdef0123456789';
	});

	it('登录失败限流按窗口与阻塞时间生效', () => {
		const limiter = new LoginRateLimiter(2, 1000, 5000);
		const t0 = 1_000_000;
		assert.equal(limiter.check('u', t0).ok, true);
		limiter.fail('u', t0);
		limiter.fail('u', t0 + 10);
		assert.equal(limiter.check('u', t0 + 20).ok, false);
		assert.equal(limiter.check('u', t0 + 6000).ok, true);
		limiter.reset('u');
		assert.equal(limiter.check('u', t0 + 6010).ok, true);
	});
});

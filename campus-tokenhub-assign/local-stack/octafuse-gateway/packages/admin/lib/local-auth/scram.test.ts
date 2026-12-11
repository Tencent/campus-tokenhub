import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	base64ToBytes,
	buildAuthMessage,
	buildClientFinalWithoutProof,
	buildServerFirst,
	computeClientProof,
	computeServerSignature,
	deriveVerifier,
	parseClientFirst,
	verifyClientProof,
} from './scram';

// RFC 7677 §3 官方示例
const RFC = {
	username: 'user',
	password: 'pencil',
	clientNonce: 'rOprNGfwEbeRWgbNEkqO',
	serverNonce: '%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0',
	salt: 'W22ZaJ0SNY7soEsUEjb6gQ==',
	iterations: 4096,
	clientFirstBare: 'n=user,r=rOprNGfwEbeRWgbNEkqO',
	serverFirst: 'r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096',
	clientFinalWithoutProof: 'c=biws,r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0',
	proof: 'dHzbZapWIk4jUhN+Ute9ytag9zjfMHgsqmmiz7AndVQ=',
	serverSignature: '6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4=',
} as const;

describe('SCRAM-SHA-256', () => {
	it('解析 client-first', () => {
		const parsed = parseClientFirst(`n,,${RFC.clientFirstBare}`);
		assert.equal(parsed.bare, RFC.clientFirstBare);
		assert.equal(parsed.username, 'user');
		assert.equal(parsed.clientNonce, RFC.clientNonce);
	});

	it('构造 server-first 与 client-final', () => {
		const server = buildServerFirst({
			clientFirstBare: RFC.clientFirstBare,
			salt: RFC.salt,
			iterations: RFC.iterations,
			serverNonce: RFC.serverNonce,
		});
		assert.equal(server.serverFirst, RFC.serverFirst);
		assert.equal(buildClientFinalWithoutProof(server.nonce), RFC.clientFinalWithoutProof);
	});

	it('按 RFC 7677 向量生成 verifier 与 client proof', async () => {
		const verifier = await deriveVerifier({
			password: RFC.password,
			salt: base64ToBytes(RFC.salt),
			iterations: RFC.iterations,
		});
		assert.equal(verifier.iterations, RFC.iterations);
		assert.equal(verifier.salt, RFC.salt);

		const proof = await computeClientProof({
			password: RFC.password,
			salt: RFC.salt,
			iterations: RFC.iterations,
			clientFirstBare: RFC.clientFirstBare,
			serverFirst: RFC.serverFirst,
			clientFinalWithoutProof: RFC.clientFinalWithoutProof,
		});
		assert.equal(proof, RFC.proof);

		assert.equal(
			await verifyClientProof({
				storedKey: verifier.storedKey,
				clientFirstBare: RFC.clientFirstBare,
				serverFirst: RFC.serverFirst,
				clientFinalWithoutProof: RFC.clientFinalWithoutProof,
				proof,
			}),
			true
		);

		const signature = await computeServerSignature({
			serverKey: verifier.serverKey,
			clientFirstBare: RFC.clientFirstBare,
			serverFirst: RFC.serverFirst,
			clientFinalWithoutProof: RFC.clientFinalWithoutProof,
		});
		assert.equal(signature, RFC.serverSignature);
	});

	it('错误口令的 proof 校验失败', async () => {
		const verifier = await deriveVerifier({
			password: RFC.password,
			salt: base64ToBytes(RFC.salt),
			iterations: RFC.iterations,
		});
		const badProof = await computeClientProof({
			password: 'wrong-pencil',
			salt: RFC.salt,
			iterations: RFC.iterations,
			clientFirstBare: RFC.clientFirstBare,
			serverFirst: RFC.serverFirst,
			clientFinalWithoutProof: RFC.clientFinalWithoutProof,
		});
		assert.equal(
			await verifyClientProof({
				storedKey: verifier.storedKey,
				clientFirstBare: RFC.clientFirstBare,
				serverFirst: RFC.serverFirst,
				clientFinalWithoutProof: RFC.clientFinalWithoutProof,
				proof: badProof,
			}),
			false
		);
	});

	it('authMessage 拼接顺序固定', () => {
		assert.equal(
			buildAuthMessage('a', 'b', 'c'),
			'a,b,c'
		);
	});
});

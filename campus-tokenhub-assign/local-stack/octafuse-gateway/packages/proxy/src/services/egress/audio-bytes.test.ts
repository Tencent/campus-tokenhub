/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-22.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	AUDIO_CONTENT_TYPES,
	AUDIO_MAX_BYTES,
	base64ToBytes,
	hexToBase64,
	hexToBytes,
	isValidHexAudio,
} from './audio-bytes';

describe('audio byte helpers', () => {
	it('exposes an independent 25MB audio byte limit', () => {
		assert.equal(AUDIO_MAX_BYTES, 25 * 1024 * 1024);
	});

	it('maps every response format to its content type', () => {
		assert.deepEqual(AUDIO_CONTENT_TYPES, {
			mp3: 'audio/mpeg',
			opus: 'audio/ogg',
			aac: 'audio/aac',
			flac: 'audio/flac',
			wav: 'audio/wav',
			pcm: 'application/octet-stream',
		});
	});

	it('decodes hex to base64 and bytes identically to the previous driver', () => {
		assert.equal(hexToBase64('0102'), 'AQI=');
		assert.deepEqual(base64ToBytes('AQI='), new Uint8Array([1, 2]));
		assert.deepEqual(hexToBytes('0102'), new Uint8Array([1, 2]));
	});

	it('rejects odd-length and non-hex input', () => {
		assert.equal(isValidHexAudio('0102'), true);
		assert.equal(isValidHexAudio('010'), false);
		assert.equal(isValidHexAudio('zz'), false);
		assert.throws(() => hexToBase64('010'));
		assert.throws(() => hexToBytes('zz'));
	});

	it('refuses to decode hex over the byte limit', () => {
		const oversized = '0'.repeat((AUDIO_MAX_BYTES + 1) * 2);
		assert.throws(() => hexToBytes(oversized), /byte limit/);
	});
});

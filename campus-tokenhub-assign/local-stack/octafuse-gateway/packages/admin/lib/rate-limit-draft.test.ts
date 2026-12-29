/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-23.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { concurrencyFallbackDimensions, parseRateLimitDraft } from './rate-limit-draft';

const EMPTY = {
	rateLimitRpm: '',
	rateLimitTpm: '',
	rateLimitMaxConcurrency: '',
	rateLimitImageConcurrency: '',
	rateLimitAudioConcurrency: '',
};

describe('rate limit draft parsing', () => {
	it('returns null when every dimension is blank', () => {
		assert.equal(parseRateLimitDraft(EMPTY), null);
		assert.equal(parseRateLimitDraft({ ...EMPTY, rateLimitTpm: '  ' }), null);
		assert.equal(parseRateLimitDraft({ rateLimitRpm: '' }), null);
	});

	it('only submits the dimensions that were filled in', () => {
		assert.deepEqual(parseRateLimitDraft({ ...EMPTY, rateLimitAudioConcurrency: '2' }), {
			audioConcurrency: 2,
		});
		assert.deepEqual(parseRateLimitDraft({ ...EMPTY, rateLimitImageConcurrency: '4' }), {
			imageConcurrency: 4,
		});
		assert.deepEqual(parseRateLimitDraft({ ...EMPTY, rateLimitMaxConcurrency: '3' }), {
			maxConcurrency: 3,
		});
	});

	it('keeps 0 as a valid value distinct from unlimited', () => {
		assert.deepEqual(parseRateLimitDraft({ ...EMPTY, rateLimitImageConcurrency: '0' }), {
			imageConcurrency: 0,
		});
		assert.deepEqual(
			parseRateLimitDraft({ ...EMPTY, rateLimitRpm: '0', rateLimitAudioConcurrency: '0' }),
			{ rpm: 0, audioConcurrency: 0 }
		);
	});

	it('serializes all five dimensions in gateway key order', () => {
		assert.deepEqual(
			parseRateLimitDraft({
				rateLimitRpm: '1',
				rateLimitTpm: '2',
				rateLimitMaxConcurrency: '3',
				rateLimitImageConcurrency: '4',
				rateLimitAudioConcurrency: '5',
			}),
			{
				rpm: 1,
				tpm: 2,
				maxConcurrency: 3,
				imageConcurrency: 4,
				audioConcurrency: 5,
			}
		);
		assert.deepEqual(
			Object.keys(
				parseRateLimitDraft({
					rateLimitRpm: '1',
					rateLimitTpm: '2',
					rateLimitMaxConcurrency: '3',
					rateLimitImageConcurrency: '4',
					rateLimitAudioConcurrency: '5',
				}) ?? {}
			),
			['rpm', 'tpm', 'maxConcurrency', 'imageConcurrency', 'audioConcurrency']
		);
	});

	it('throws with the offending dimension name for invalid values', () => {
		const invalid = ['-1', '1.5', 'Infinity', 'NaN', '4oops'];
		const fields = [
			['rateLimitRpm', 'rpm'],
			['rateLimitTpm', 'tpm'],
			['rateLimitMaxConcurrency', 'maxConcurrency'],
			['rateLimitImageConcurrency', 'imageConcurrency'],
			['rateLimitAudioConcurrency', 'audioConcurrency'],
		] as const;
		for (const [field, dimension] of fields) {
			for (const value of invalid) {
				assert.throws(
					() => parseRateLimitDraft({ ...EMPTY, [field]: value }),
					(error: unknown) => error instanceof Error && error.message === dimension
				);
			}
		}
	});
});

describe('concurrency fallback hints', () => {
	it('reports no fallback when maxConcurrency is blank', () => {
		assert.deepEqual(concurrencyFallbackDimensions(EMPTY), []);
		assert.deepEqual(
			concurrencyFallbackDimensions({ ...EMPTY, rateLimitImageConcurrency: '2' }),
			[]
		);
	});

	it('reports both new dimensions when only maxConcurrency is set', () => {
		assert.deepEqual(concurrencyFallbackDimensions({ ...EMPTY, rateLimitMaxConcurrency: '3' }), [
			'imageConcurrency',
			'audioConcurrency',
		]);
	});

	it('drops an explicitly configured dimension, including 0', () => {
		assert.deepEqual(
			concurrencyFallbackDimensions({
				...EMPTY,
				rateLimitMaxConcurrency: '3',
				rateLimitImageConcurrency: '0',
			}),
			['audioConcurrency']
		);
		assert.deepEqual(
			concurrencyFallbackDimensions({
				...EMPTY,
				rateLimitMaxConcurrency: '3',
				rateLimitImageConcurrency: '2',
				rateLimitAudioConcurrency: '2',
			}),
			[]
		);
	});

	it('treats whitespace-only drafts as blank', () => {
		assert.deepEqual(
			concurrencyFallbackDimensions({
				...EMPTY,
				rateLimitMaxConcurrency: ' 3 ',
				rateLimitImageConcurrency: ' ',
			}),
			['imageConcurrency', 'audioConcurrency']
		);
		assert.deepEqual(concurrencyFallbackDimensions({ ...EMPTY, rateLimitMaxConcurrency: '  ' }), []);
	});
});

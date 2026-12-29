/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-21.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ParsedPricingProfile } from '@octafuse/core/db/pricing-profile';
import { listStaticModelPresets } from '@/lib/model-preset';
import { listStaticModelPresetCatalogForAdmin } from './models-service';

/** 静态目录中已支持计费与路由的音频模型（不含日期快照）。 */
const EXPECTED_AUDIO_IDS = [
	'cosyvoice-v1',
	'cosyvoice-v2',
	'cosyvoice-v3-flash',
	'cosyvoice-v3-plus',
	'cosyvoice-v3.5-flash',
	'cosyvoice-v3.5-plus',
	'fun-asr',
	'fun-asr-realtime',
	'minimax-asr-1.0',
	'minimax-speech-2.8-hd',
	'minimax-speech-2.8-turbo',
	'qwen-audio-3.0-asr-flash',
	'qwen-audio-3.1-asr-flash',
	'qwen-audio-3.1-asr-flash-filetrans',
	'qwen-audio-3.1-asr-flash-message',
	'qwen-audio-3.1-asr-flash-streaming',
	'qwen-audio-3.1-tts-flash',
	'qwen-audio-3.1-tts-next',
	'qwen-audio-3.1-tts-plus',
	'qwen-audio-3.0-asr-flash-filetrans',
	'qwen-audio-3.0-asr-flash-streaming',
	'qwen-audio-3.0-tts-flash',
	'qwen-audio-3.0-tts-plus',
	'qwen3-asr-flash',
	'qwen3-asr-flash-filetrans',
	'qwen3-asr-flash-realtime',
].sort();

type PresetPricingJson = Partial<ParsedPricingProfile> & {
	tiers?: ParsedPricingProfile['tiers'];
};

const asPricing = (raw: unknown): PresetPricingJson => raw as PresetPricingJson;

function isAudioPresetPricing(usd: PresetPricingJson | null | undefined): boolean {
	if (usd == null) return false;
	if (usd.audio_billing_mode === 'per_second' && usd.audio != null) return true;
	if (usd.audio_billing_mode === 'per_character' && usd.audio != null) return true;
	if (usd.audio_billing_mode === 'token' && Array.isArray(usd.tiers) && usd.tiers.length > 0) {
		return true;
	}
	return false;
}

describe('static audio model presets (*-audio-asr.json / *-audio-tts.json)', () => {
	it('every audio preset uses an explicit audio billing mode', () => {
		const audioRows = listStaticModelPresets().filter((r) =>
			isAudioPresetPricing(asPricing(r.pricing.usd))
		);
		assert.deepEqual(
			audioRows.map((r) => r.id).sort(),
			EXPECTED_AUDIO_IDS
		);
		for (const row of audioRows) {
			assert.ok(row.vendor, `vendor required for ${row.id}`);
			const mode = asPricing(row.pricing.usd).audio_billing_mode;
			const input = row.modalities?.input ?? [];
			const output = row.modalities?.output ?? [];
			const tokenTts = mode === 'token' && output.includes('audio') && !input.includes('audio');
			if (mode === 'per_character' || tokenTts) {
				assert.equal(output.includes('audio'), true, row.id);
			} else {
				assert.equal(input.includes('audio'), true, row.id);
			}
		}
	});

	it('Admin import catalog marks asr/tts kind for the same ids', () => {
		const audioCatalog = listStaticModelPresetCatalogForAdmin().filter((r) => r.kind === 'asr' || r.kind === 'tts');
		assert.deepEqual(
			audioCatalog.map((r) => r.id).sort(),
			EXPECTED_AUDIO_IDS
		);
	});

	it('locks Alibaba audio catalog units to seconds for ASR and characters for TTS', () => {
		const byId = new Map(listStaticModelPresets().map((r) => [r.id, r]));

		const realtimeAsr = byId.get('qwen-audio-3.0-asr-flash-streaming')!;
		assert.equal(asPricing(realtimeAsr.pricing.cny).audio_billing_mode, 'per_second');
		assert.equal(asPricing(realtimeAsr.pricing.cny).audio?.price_per_second, 0.00033);

		const fileAsr = byId.get('fun-asr')!;
		assert.equal(asPricing(fileAsr.pricing.cny).audio_billing_mode, 'per_second');
		assert.equal(asPricing(fileAsr.pricing.cny).audio?.price_per_second, 0.00022);

		// 官方标价为「元/万字符」；目录存「每字符」单价，供 usage.characters × price 扣费。
		const qwen31 = byId.get('qwen-audio-3.1-asr-flash')!;
		assert.equal(asPricing(qwen31.pricing.usd).audio_billing_mode, 'token');
		assert.equal(asPricing(qwen31.pricing.usd).tiers?.[0]?.input_price, 0.15);
		assert.equal(asPricing(qwen31.pricing.usd).tiers?.[0]?.output_price, 0.47);
		assert.equal(asPricing(qwen31.pricing.cny).tiers?.[0]?.input_price, 0.8);
		assert.equal(asPricing(qwen31.pricing.cny).tiers?.[0]?.output_price, 2.7);
		assert.equal(qwen31.context_window, 8192);
		assert.equal(qwen31.max_tokens, 1024);

		const qwen31Tts = byId.get('qwen-audio-3.1-tts-flash')!;
		assert.equal(asPricing(qwen31Tts.pricing.usd).audio_billing_mode, 'token');
		assert.equal(asPricing(qwen31Tts.pricing.usd).tiers?.[0]?.input_price, 0.23);
		assert.equal(asPricing(qwen31Tts.pricing.usd).tiers?.[0]?.output_price, 1.87);
		assert.equal(asPricing(qwen31Tts.pricing.cny).tiers?.[0]?.input_price, 1.5);
		assert.equal(asPricing(qwen31Tts.pricing.cny).tiers?.[0]?.output_price, 12);

		const tts = byId.get('qwen-audio-3.0-tts-plus')!;
		assert.equal(asPricing(tts.pricing.cny).audio_billing_mode, 'per_character');
		assert.equal(asPricing(tts.pricing.cny).audio?.price_per_character, 0.00014);
		assert.equal(asPricing(tts.pricing.usd).audio?.price_per_character, 0.00002);

		const minimaxAsr = byId.get('minimax-asr-1.0')!;
		assert.equal(asPricing(minimaxAsr.pricing.usd).audio_billing_mode, 'per_second');
		assert.equal(asPricing(minimaxAsr.pricing.usd).audio?.price_per_second, 0.000105556);
		assert.equal(asPricing(minimaxAsr.pricing.usd).audio?.minimum_seconds, 0);
		assert.equal(asPricing(minimaxAsr.pricing.cny).audio?.price_per_second, 0.000694444);
		assert.equal(asPricing(minimaxAsr.pricing.cny).audio?.minimum_seconds, 0);

		const cosy35 = byId.get('cosyvoice-v3.5-plus')!;
		assert.equal(asPricing(cosy35.pricing.cny).audio?.price_per_character, 0.00015);
		assert.equal(asPricing(cosy35.pricing.usd).audio?.price_per_character, 0.0000214285714);
	});

});

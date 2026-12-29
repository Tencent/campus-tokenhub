/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-21.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parsePricingProfile } from '@octafuse/core/db/pricing-profile';
import { listStaticModelPresets, pickPresetPricingRawForBillingCurrency } from '@/lib/model-preset';
import { coerceModelPricingProfileInput } from './pricing-input';
import { listStaticModelPresetCatalogForAdmin } from './models-service';
import type { AdminStaticModelPresetCatalogItem } from './types';

describe('import catalog pricing preview follows billing currency', () => {
	it('USD branch uses $ and usd tier amounts', () => {
		const row = listStaticModelPresetCatalogForAdmin('USD').find((r) => r.id === 'qwen3.8-max');
		assert.ok(row);
		assert.equal(row!.pricing_label, '$2 / $6 /M');
		assert.match(row!.pricing_preview ?? '', /\$\/M/);
	});

	it('CNY branch uses ¥ and cny tier amounts', () => {
		const row = listStaticModelPresetCatalogForAdmin('CNY').find((r) => r.id === 'qwen3.8-max');
		assert.ok(row);
		assert.equal(row!.pricing_label, '¥12 / ¥36 /M');
		assert.match(row!.pricing_preview ?? '', /¥\/M/);
		assert.doesNotMatch(row!.pricing_preview ?? '', /\$\/M/);
	});

	it('includes glm-5.3 with GLM-5.2-aligned list prices', () => {
		const usd = listStaticModelPresetCatalogForAdmin('USD').find((r) => r.id === 'glm-5.3');
		const cny = listStaticModelPresetCatalogForAdmin('CNY').find((r) => r.id === 'glm-5.3');
		assert.ok(usd);
		assert.ok(cny);
		assert.equal(usd!.display_name, 'GLM-5.3');
		assert.equal(usd!.context_window, 1000000);
		assert.equal(usd!.max_tokens, 128000);
		assert.equal(usd!.pricing_label, '$1.4 / $4.4 /M');
		assert.equal(cny!.pricing_label, '¥8 / ¥28 /M');
	});

	it('includes glm-5.3-flash with official Z.AI and BigModel list prices', () => {
		const usd = listStaticModelPresetCatalogForAdmin('USD').find((r) => r.id === 'glm-5.3-flash');
		const cny = listStaticModelPresetCatalogForAdmin('CNY').find((r) => r.id === 'glm-5.3-flash');
		assert.ok(usd);
		assert.ok(cny);
		assert.equal(usd!.display_name, 'GLM-5.3-Flash');
		assert.equal(usd!.context_window, 1000000);
		assert.equal(usd!.max_tokens, 128000);
		assert.equal(usd!.pricing_label, '$0.15 / $0.5 /M');
		assert.equal(cny!.pricing_label, '¥0.8 / ¥2.8 /M');
	});

	it('includes glm-5.3-flashx with official Z.AI and BigModel list prices', () => {
		const usd = listStaticModelPresetCatalogForAdmin('USD').find((r) => r.id === 'glm-5.3-flashx');
		const cny = listStaticModelPresetCatalogForAdmin('CNY').find((r) => r.id === 'glm-5.3-flashx');
		assert.ok(usd);
		assert.ok(cny);
		assert.equal(usd!.display_name, 'GLM-5.3-FlashX');
		assert.equal(usd!.context_window, 1000000);
		assert.equal(usd!.max_tokens, 128000);
		assert.equal(usd!.pricing_label, '$0.37 / $1.25 /M');
		assert.equal(cny!.pricing_label, '¥2 / ¥7 /M');
	});

	it('includes hy4-flash at the list price, not the 50% TokenHub promo, with image input', () => {
		const usd = listStaticModelPresetCatalogForAdmin('USD').find((r) => r.id === 'hy4-flash');
		const cny = listStaticModelPresetCatalogForAdmin('CNY').find((r) => r.id === 'hy4-flash');
		assert.ok(usd);
		assert.ok(cny);
		assert.equal(usd!.kind, 'llm');
		assert.equal(usd!.display_name, 'Hy4 flash');
		assert.equal(usd!.context_window, 1000000);
		assert.equal(usd!.max_tokens, 64000);
		assert.equal(usd!.pricing_label, '$0.07 / $0.281 /M');
		assert.equal(cny!.pricing_label, '¥0.5 / ¥2 /M');
		const preset = listStaticModelPresets().find((p) => p.id === 'hy4-flash');
		assert.ok(preset);
		assert.equal(preset!.vendor, 'tencent');
		assert.equal(preset!.released, '2026-11-16');
		assert.equal(preset!.retired, undefined);
		assert.deepEqual(preset!.modalities?.input, ['text', 'image']);
		assert.deepEqual(preset!.modalities?.output, ['text']);
		const usdProfile = parsePricingProfile(coerceModelPricingProfileInput(pickPresetPricingRawForBillingCurrency(preset!, 'USD'))!);
		assert.equal(usdProfile?.tiers[0]?.cache_read_price, 0.003);
		const cnyProfile = parsePricingProfile(coerceModelPricingProfileInput(pickPresetPricingRawForBillingCurrency(preset!, 'CNY'))!);
		assert.equal(cnyProfile?.tiers[0]?.cache_read_price, 0.02);
		for (const text of [preset!.description, preset!.i18n?.en, preset!.i18n?.zh, preset!.i18n?.ja, preset!.i18n?.ko]) {
			assert.match(text ?? '', /1M/);
			assert.match(text ?? '', /64K/);
			assert.doesNotMatch(text ?? '', /1000000|64000/);
		}
	});

	it('includes hy4 at the list price, not the 50% TokenHub promo, with image input', () => {
		const usd = listStaticModelPresetCatalogForAdmin('USD').find((r) => r.id === 'hy4');
		const cny = listStaticModelPresetCatalogForAdmin('CNY').find((r) => r.id === 'hy4');
		assert.ok(usd);
		assert.ok(cny);
		assert.equal(usd!.display_name, 'Hy4');
		assert.equal(usd!.context_window, 1000000);
		assert.equal(usd!.max_tokens, 64000);
		assert.equal(usd!.pricing_label, '$0.834 / $2.501 /M');
		assert.equal(cny!.pricing_label, '¥6 / ¥18 /M');
		const preset = listStaticModelPresets().find((p) => p.id === 'hy4');
		assert.ok(preset);
		assert.equal(preset!.released, '2026-11-04');
		assert.deepEqual(preset!.modalities?.input, ['text', 'image']);
		assert.deepEqual(preset!.modalities?.output, ['text']);
		const usdProfile = parsePricingProfile(coerceModelPricingProfileInput(pickPresetPricingRawForBillingCurrency(preset!, 'USD'))!);
		assert.equal(usdProfile?.tiers[0]?.cache_read_price, 0.042);
		const cnyProfile = parsePricingProfile(coerceModelPricingProfileInput(pickPresetPricingRawForBillingCurrency(preset!, 'CNY'))!);
		assert.equal(cnyProfile?.tiers[0]?.cache_read_price, 0.3);
	});

	it('includes hy4-preview with official TokenHub list prices', () => {
		const usd = listStaticModelPresetCatalogForAdmin('USD').find((r) => r.id === 'hy4-preview');
		const cny = listStaticModelPresetCatalogForAdmin('CNY').find((r) => r.id === 'hy4-preview');
		assert.ok(usd);
		assert.ok(cny);
		assert.equal(usd!.display_name, 'Hy4 preview');
		assert.equal(usd!.context_window, 1000000);
		assert.equal(usd!.max_tokens, 64000);
		assert.equal(usd!.pricing_label, '$0.834 / $2.501 /M');
		assert.equal(cny!.pricing_label, '¥6 / ¥18 /M');
		assert.equal(listStaticModelPresets().find((p) => p.id === 'hy4-preview')?.retired, '2026-12-07');
	});





	it('includes qwen4-max with official Model Studio list prices and cache prices', () => {
		const usd = listStaticModelPresetCatalogForAdmin('USD').find((r) => r.id === 'qwen4-max');
		const cny = listStaticModelPresetCatalogForAdmin('CNY').find((r) => r.id === 'qwen4-max');
		assert.ok(usd);
		assert.ok(cny);
		assert.equal(usd!.kind, 'llm');
		assert.equal(usd!.display_name, 'Qwen4 Max');
		assert.equal(usd!.context_window, 1000000);
		assert.equal(usd!.max_tokens, 128000);
		assert.equal(usd!.pricing_label, '$1.5 / $4.5 /M');
		assert.equal(cny!.pricing_label, '¥10 / ¥30 /M');
		const preset = listStaticModelPresets().find((p) => p.id === 'qwen4-max');
		assert.ok(preset);
		assert.equal(preset!.vendor, 'aliyun');
		assert.equal(preset!.released, '2026-11-16');
		assert.equal(preset!.retired, undefined);
		assert.deepEqual(preset!.modalities?.input, ['text', 'image', 'video']);
		assert.deepEqual(preset!.modalities?.output, ['text']);
		const expected = {
			USD: { input_price: 1.5, output_price: 4.5, cache_read_price: 0.075, cache_write_price: 1.875 },
			CNY: { input_price: 10, output_price: 30, cache_read_price: 0.5, cache_write_price: 12.5 },
		} as const;
		for (const currency of ['USD', 'CNY'] as const) {
			const profile = parsePricingProfile(coerceModelPricingProfileInput(pickPresetPricingRawForBillingCurrency(preset!, currency))!);
			assert.equal(profile?.tiers.length, 1);
			assert.equal(profile?.tiers[0].upto, null);
			assert.equal(profile?.tiers[0].input_price, expected[currency].input_price);
			assert.equal(profile?.tiers[0].output_price, expected[currency].output_price);
			assert.equal(profile?.tiers[0].cache_read_price, expected[currency].cache_read_price);
			assert.equal(profile?.tiers[0].cache_write_price, expected[currency].cache_write_price);
		}
		for (const text of [preset!.description, preset!.i18n?.en, preset!.i18n?.zh, preset!.i18n?.ja, preset!.i18n?.ko]) {
			assert.match(text ?? '', /1M/);
			assert.match(text ?? '', /128K/);
			assert.match(text ?? '', /256K/);
			assert.doesNotMatch(text ?? '', /1000000|128000|131072|262144/);
		}
	});

	it('includes qwen4-max-preview aligned to qwen4-max pricing, with its official preview end as retired', () => {
		const usd = listStaticModelPresetCatalogForAdmin('USD').find((r) => r.id === 'qwen4-max-preview');
		const cny = listStaticModelPresetCatalogForAdmin('CNY').find((r) => r.id === 'qwen4-max-preview');
		const prev = listStaticModelPresetCatalogForAdmin('USD').find((r) => r.id === 'qwen4-max');
		assert.ok(usd);
		assert.ok(cny);
		assert.ok(prev);
		assert.equal(usd!.kind, 'llm');
		assert.equal(usd!.display_name, 'Qwen4 Max Preview');
		assert.equal(usd!.context_window, 1000000);
		assert.equal(usd!.max_tokens, 384000);
		assert.equal(usd!.pricing_label, prev!.pricing_label);
		const preset = listStaticModelPresets().find((p) => p.id === 'qwen4-max-preview');
		const prevPreset = listStaticModelPresets().find((p) => p.id === 'qwen4-max');
		assert.ok(preset);
		assert.ok(prevPreset);
		assert.equal(preset!.vendor, 'aliyun');
		assert.equal(preset!.released, '2026-11-11');
		assert.equal(preset!.retired, '2026-11-26');
		assert.deepEqual(preset!.modalities?.input, ['text', 'image', 'video']);
		assert.deepEqual(preset!.modalities?.output, ['text']);
		for (const currency of ['USD', 'CNY'] as const) {
			const profile = parsePricingProfile(coerceModelPricingProfileInput(pickPresetPricingRawForBillingCurrency(preset!, currency))!);
			const prevProfile = parsePricingProfile(coerceModelPricingProfileInput(pickPresetPricingRawForBillingCurrency(prevPreset!, currency))!);
			assert.equal(profile?.tiers.length, 1);
			assert.deepEqual(profile?.tiers, prevProfile?.tiers);
		}
		for (const text of [preset!.description, preset!.i18n?.en, preset!.i18n?.zh, preset!.i18n?.ja, preset!.i18n?.ko]) {
			assert.match(text ?? '', /Token Plan/);
			assert.match(text ?? '', /qwen4-max/);
			assert.match(text ?? '', /1M/);
			assert.match(text ?? '', /384K/);
			assert.doesNotMatch(text ?? '', /1000000|384000|393216/);
		}
	});



	it('includes Qwen-Audio 3.1 ASR and TTS at official token list prices', () => {
		const asrUsd = listStaticModelPresetCatalogForAdmin('USD').find((r) => r.id === 'qwen-audio-3.1-asr-flash');
		const asrCny = listStaticModelPresetCatalogForAdmin('CNY').find((r) => r.id === 'qwen-audio-3.1-asr-flash');
		assert.ok(asrUsd);
		assert.ok(asrCny);
		assert.equal(asrUsd!.kind, 'asr');
		assert.equal(asrUsd!.context_window, 8192);
		assert.equal(asrUsd!.max_tokens, 1024);
		assert.equal(asrUsd!.pricing_label, '$0.15 / $0.47 /M');
		assert.equal(asrCny!.pricing_label, '¥0.8 / ¥2.7 /M');

		const ttsUsd = listStaticModelPresetCatalogForAdmin('USD').find((r) => r.id === 'qwen-audio-3.1-tts-flash');
		const ttsCny = listStaticModelPresetCatalogForAdmin('CNY').find((r) => r.id === 'qwen-audio-3.1-tts-flash');
		assert.ok(ttsUsd);
		assert.ok(ttsCny);
		assert.equal(ttsUsd!.kind, 'tts');
		assert.equal(ttsUsd!.pricing_label, '$0.23 / $1.87 /M');
		assert.equal(ttsCny!.pricing_label, '¥1.5 / ¥12 /M');
	});

	it('includes qwen3.8-flash with official Model Studio list prices', () => {
		const usd = listStaticModelPresetCatalogForAdmin('USD').find((r) => r.id === 'qwen3.8-flash');
		const cny = listStaticModelPresetCatalogForAdmin('CNY').find((r) => r.id === 'qwen3.8-flash');
		assert.ok(usd);
		assert.ok(cny);
		assert.equal(usd!.display_name, 'Qwen3.8 Flash');
		assert.equal(usd!.context_window, 1000000);
		assert.equal(usd!.max_tokens, 128000);
		assert.equal(usd!.pricing_label, '$0.15 / $0.47 /M');
		assert.equal(cny!.pricing_label, '¥0.8 / ¥2.7 /M');
	});


















	it('includes MiMo-V2.6 realtime list prices, not the batch half-price', () => {
		const expected = [
			{
				id: 'mimo-v2.6-pro',
				display_name: 'MiMo V2.6 Pro',
				usdLabel: '$0.435 / $0.87 /M',
				cnyLabel: '¥3 / ¥6 /M',
				usd: { input_price: 0.435, output_price: 0.87, cache_read_price: 0.0036 },
				cny: { input_price: 3, output_price: 6, cache_read_price: 0.025 },
			},
			{
				id: 'mimo-v2.6-flash',
				display_name: 'MiMo V2.6 Flash',
				usdLabel: '$0.14 / $0.28 /M',
				cnyLabel: '¥1 / ¥2 /M',
				usd: { input_price: 0.14, output_price: 0.28, cache_read_price: 0.0028 },
				cny: { input_price: 1, output_price: 2, cache_read_price: 0.02 },
			},
			{
				id: 'mimo-v2.6-pro-ultraspeed',
				display_name: 'MiMo V2.6 Pro UltraSpeed',
				usdLabel: '$4.35 / $8.7 /M',
				cnyLabel: '¥30 / ¥60 /M',
				usd: { input_price: 4.35, output_price: 8.7, cache_read_price: 0.036 },
				cny: { input_price: 30, output_price: 60, cache_read_price: 0.25 },
			},
		] as const;
		for (const row of expected) {
			const usd = listStaticModelPresetCatalogForAdmin('USD').find((item) => item.id === row.id);
			const cny = listStaticModelPresetCatalogForAdmin('CNY').find((item) => item.id === row.id);
			assert.ok(usd, row.id);
			assert.ok(cny, row.id);
			assert.equal(usd!.display_name, row.display_name);
			assert.equal(usd!.kind, 'llm');
			assert.equal(usd!.context_window, 1000000);
			assert.equal(usd!.max_tokens, 128000);
			assert.equal(usd!.pricing_label, row.usdLabel);
			assert.equal(cny!.pricing_label, row.cnyLabel);
			const preset = listStaticModelPresets().find((item) => item.id === row.id);
			assert.ok(preset, row.id);
			for (const billing of ['USD', 'CNY'] as const) {
				const profile = parsePricingProfile(
					coerceModelPricingProfileInput(pickPresetPricingRawForBillingCurrency(preset!, billing))!
				);
				assert.ok(profile, `${row.id} ${billing}`);
				assert.equal(profile!.tiers.length, 1);
				assert.equal(profile!.tiers[0]?.upto, null);
				assert.equal(profile!.tiers[0]?.cache_write_price, null);
				assert.deepEqual(profile!.schedule, []);
				const prices = billing === 'USD' ? row.usd : row.cny;
				assert.equal(profile!.tiers[0]?.input_price, prices.input_price);
				assert.equal(profile!.tiers[0]?.output_price, prices.output_price);
				assert.equal(profile!.tiers[0]?.cache_read_price, prices.cache_read_price);
			}
		}
	});

	it('includes deepseek-v4.1-flash and re-prices the Flash line at the 2026-09-10 off-peak list prices', () => {
		const v41 = listStaticModelPresetCatalogForAdmin('USD').find((r) => r.id === 'deepseek-v4.1-flash');
		assert.ok(v41);
		assert.equal(v41!.display_name, 'DeepSeek V4.1 Flash');
		assert.equal(v41!.context_window, 1000000);
		assert.equal(v41!.max_tokens, 384000);
		for (const id of ['deepseek-v4-flash', 'deepseek-v4.1-flash']) {
			const usd = listStaticModelPresetCatalogForAdmin('USD').find((r) => r.id === id);
			const cny = listStaticModelPresetCatalogForAdmin('CNY').find((r) => r.id === id);
			assert.ok(usd, id);
			assert.ok(cny, id);
			assert.equal(usd!.pricing_label, '$0.15 / $0.6 /M', `${id} USD`);
			assert.equal(cny!.pricing_label, '¥1 / ¥4 /M', `${id} CNY`);
		}
	});

	it('includes minimax-m2.7-highspeed with dual-currency official list prices', () => {
		const usd = listStaticModelPresetCatalogForAdmin('USD').find((r) => r.id === 'minimax-m2.7-highspeed');
		const cny = listStaticModelPresetCatalogForAdmin('CNY').find((r) => r.id === 'minimax-m2.7-highspeed');
		assert.ok(usd);
		assert.ok(cny);
		assert.equal(usd!.display_name, 'MiniMax M2.7 Highspeed');
		assert.equal(usd!.context_window, 200000);
		assert.equal(usd!.max_tokens, 200000);
		assert.equal(usd!.pricing_label, '$0.6 / $2.4 /M');
		assert.equal(cny!.pricing_label, '¥4.2 / ¥16.8 /M');
		const preset = listStaticModelPresets().find((p) => p.id === 'minimax-m2.7-highspeed');
		assert.ok(preset);
		const usdProfile = parsePricingProfile(coerceModelPricingProfileInput(pickPresetPricingRawForBillingCurrency(preset!, 'USD'))!);
		const cnyProfile = parsePricingProfile(coerceModelPricingProfileInput(pickPresetPricingRawForBillingCurrency(preset!, 'CNY'))!);
		assert.equal(usdProfile?.tiers[0]?.input_price, 0.6);
		assert.equal(usdProfile?.tiers[0]?.output_price, 2.4);
		assert.equal(usdProfile?.tiers[0]?.cache_read_price, 0.06);
		assert.equal(usdProfile?.tiers[0]?.cache_write_price, 0.375);
		assert.equal(cnyProfile?.tiers[0]?.input_price, 4.2);
		assert.equal(cnyProfile?.tiers[0]?.output_price, 16.8);
		assert.equal(cnyProfile?.tiers[0]?.cache_read_price, 0.42);
		assert.equal(cnyProfile?.tiers[0]?.cache_write_price, 2.625);
	});

	it('includes kimi-k3.1-pro and highspeed with platform.kimi.ai USD and platform.kimi.com CNY list prices', () => {
		for (const [id, displayName, usdIn, usdOut, usdWrite, cnyIn, cnyOut, cnyWrite] of [
			['kimi-k3.1-pro', 'Kimi K3.1 Pro', 2, 10, 2, 13, 68, 13],
			['kimi-k3.1-pro-highspeed', 'Kimi K3.1 Pro Highspeed', 4, 20, 4, 26, 136, 26],
		] as const) {
			const usd = listStaticModelPresetCatalogForAdmin('USD').find((r) => r.id === id);
			const cny = listStaticModelPresetCatalogForAdmin('CNY').find((r) => r.id === id);
			assert.ok(usd, id);
			assert.ok(cny, id);
			assert.equal(usd!.display_name, displayName);
			assert.equal(usd!.context_window, 1000000);
			assert.equal(usd!.max_tokens, 1000000);
			assert.equal(usd!.pricing_label, `$${usdIn} / $${usdOut} /M`);
			assert.equal(cny!.pricing_label, `¥${cnyIn} / ¥${cnyOut} /M`);
			const preset = listStaticModelPresets().find((p) => p.id === id);
			assert.ok(preset);
			assert.equal(preset!.released, '2026-10-23');
			assert.deepEqual(preset!.modalities, { input: ['text', 'image', 'video'], output: ['text'] });
			const usdProfile = parsePricingProfile(coerceModelPricingProfileInput(pickPresetPricingRawForBillingCurrency(preset!, 'USD'))!);
			const cnyProfile = parsePricingProfile(coerceModelPricingProfileInput(pickPresetPricingRawForBillingCurrency(preset!, 'CNY'))!);
			assert.equal(usdProfile?.tiers[0]?.input_price, usdIn);
			assert.equal(usdProfile?.tiers[0]?.output_price, usdOut);
			assert.equal(usdProfile?.tiers[0]?.cache_read_price, 0.2);
			assert.equal(usdProfile?.tiers[0]?.cache_write_price, usdWrite);
			assert.equal(cnyProfile?.tiers[0]?.input_price, cnyIn);
			assert.equal(cnyProfile?.tiers[0]?.output_price, cnyOut);
			assert.equal(cnyProfile?.tiers[0]?.cache_read_price, 1.3);
			assert.equal(cnyProfile?.tiers[0]?.cache_write_price, cnyWrite);
		}
	});

	it('includes kimi-k3 with platform.kimi list prices including 5min cache_write_price', () => {
		const usd = listStaticModelPresetCatalogForAdmin('USD').find((r) => r.id === 'kimi-k3');
		const cny = listStaticModelPresetCatalogForAdmin('CNY').find((r) => r.id === 'kimi-k3');
		assert.ok(usd);
		assert.ok(cny);
		assert.equal(usd!.display_name, 'Kimi K3');
		assert.equal(usd!.context_window, 1000000);
		assert.equal(usd!.max_tokens, 1000000);
		assert.equal(usd!.pricing_label, '$3 / $15 /M');
		assert.equal(cny!.pricing_label, '¥20 / ¥100 /M');
		const preset = listStaticModelPresets().find((p) => p.id === 'kimi-k3');
		assert.ok(preset);
		const usdProfile = parsePricingProfile(coerceModelPricingProfileInput(pickPresetPricingRawForBillingCurrency(preset!, 'USD'))!);
		const cnyProfile = parsePricingProfile(coerceModelPricingProfileInput(pickPresetPricingRawForBillingCurrency(preset!, 'CNY'))!);
		assert.equal(usdProfile?.tiers[0]?.input_price, 3);
		assert.equal(usdProfile?.tiers[0]?.output_price, 15);
		assert.equal(usdProfile?.tiers[0]?.cache_read_price, 0.3);
		assert.equal(usdProfile?.tiers[0]?.cache_write_price, 3);
		assert.equal(cnyProfile?.tiers[0]?.input_price, 20);
		assert.equal(cnyProfile?.tiers[0]?.output_price, 100);
		assert.equal(cnyProfile?.tiers[0]?.cache_read_price, 2);
		assert.equal(cnyProfile?.tiers[0]?.cache_write_price, 20);
	});

	it('marks kimi-k2.5 retired on the official offline date', () => {
		const preset = listStaticModelPresets().find((p) => p.id === 'kimi-k2.5');
		assert.ok(preset);
		assert.equal(preset!.retired, '2026-08-31');
		assert.equal(preset!.context_window, 256000);
		assert.equal(preset!.max_tokens, 256000);
	});

	it('includes kimi-k2.7-code-highspeed with platform.kimi.ai USD and CNY list prices', () => {
		const usd = listStaticModelPresetCatalogForAdmin('USD').find((r) => r.id === 'kimi-k2.7-code-highspeed');
		const cny = listStaticModelPresetCatalogForAdmin('CNY').find((r) => r.id === 'kimi-k2.7-code-highspeed');
		assert.ok(usd);
		assert.ok(cny);
		assert.equal(usd!.display_name, 'Kimi K2.7 Code Highspeed');
		assert.equal(usd!.context_window, 256000);
		assert.equal(usd!.pricing_label, '$1.9 / $8 /M');
		assert.equal(cny!.pricing_label, '¥13 / ¥54 /M');
		const preset = listStaticModelPresets().find((p) => p.id === 'kimi-k2.7-code-highspeed');
		assert.ok(preset);
		const profile = parsePricingProfile(coerceModelPricingProfileInput(pickPresetPricingRawForBillingCurrency(preset!, 'USD'))!);
		assert.equal(profile?.tiers[0]?.input_price, 1.9);
		assert.equal(profile?.tiers[0]?.output_price, 8);
		assert.equal(profile?.tiers[0]?.cache_read_price, 0.38);
	});

	it('includes qwen3.8-2.4t-a95b open-source flagship with DashScope CNY list prices', () => {
		const usd = listStaticModelPresetCatalogForAdmin('USD').find((r) => r.id === 'qwen3.8-2.4t-a95b');
		const cny = listStaticModelPresetCatalogForAdmin('CNY').find((r) => r.id === 'qwen3.8-2.4t-a95b');
		assert.ok(usd);
		assert.ok(cny);
		assert.equal(usd!.display_name, 'Qwen3.8 2.4T-A95B');
		assert.equal(usd!.context_window, 1000000);
		assert.equal(usd!.max_tokens, 128000);
		assert.equal(cny!.pricing_label, '¥12 / ¥36 /M');
		const preset = listStaticModelPresets().find((p) => p.id === 'qwen3.8-2.4t-a95b');
		assert.ok(preset);
		assert.equal(preset!.released, '2026-08-01');
	});

	it('includes qwen3.8-27b multimodal Dense with DashScope list prices', () => {
		const usd = listStaticModelPresetCatalogForAdmin('USD').find((r) => r.id === 'qwen3.8-27b');
		const cny = listStaticModelPresetCatalogForAdmin('CNY').find((r) => r.id === 'qwen3.8-27b');
		assert.ok(usd);
		assert.ok(cny);
		assert.equal(usd!.display_name, 'Qwen3.8 27B');
		assert.equal(usd!.context_window, 1000000);
		assert.equal(cny!.pricing_label, '¥3 / ¥12 /M');
		const preset = listStaticModelPresets().find((p) => p.id === 'qwen3.8-27b');
		assert.ok(preset);
		const profile = parsePricingProfile(coerceModelPricingProfileInput(pickPresetPricingRawForBillingCurrency(preset!, 'CNY'))!);
		assert.equal(profile?.tiers[0]?.input_price, 3);
		assert.equal(profile?.tiers[0]?.output_price, 12);
		assert.equal(profile?.tiers[0]?.cache_read_price, 0.6);
		assert.equal(profile?.tiers[0]?.cache_write_price, 3.75);
	});

	it('includes qwen3.8-omni-flash multimodal model with DashScope list prices', () => {
		const usd = listStaticModelPresetCatalogForAdmin('USD').find((r) => r.id === 'qwen3.8-omni-flash');
		const cny = listStaticModelPresetCatalogForAdmin('CNY').find((r) => r.id === 'qwen3.8-omni-flash');
		assert.ok(usd);
		assert.ok(cny);
		assert.equal(usd!.display_name, 'Qwen3.8 Omni Flash');
		assert.equal(usd!.context_window, 1000000);
		assert.equal(cny!.pricing_label, '¥0.8 / ¥2.7 /M');
		const preset = listStaticModelPresets().find((p) => p.id === 'qwen3.8-omni-flash');
		assert.ok(preset);
		assert.deepEqual(preset!.modalities?.input, ['text', 'image', 'audio', 'video']);
	});

	it('includes qwen3.8-max-prime high-throughput variant with DashScope list prices', () => {
		const usd = listStaticModelPresetCatalogForAdmin('USD').find((r) => r.id === 'qwen3.8-max-prime');
		const cny = listStaticModelPresetCatalogForAdmin('CNY').find((r) => r.id === 'qwen3.8-max-prime');
		assert.ok(usd);
		assert.ok(cny);
		assert.equal(usd!.display_name, 'Qwen3.8 Max Prime');
		assert.equal(usd!.context_window, 1000000);
		assert.equal(cny!.pricing_label, '¥24 / ¥72 /M');
	});

	it('includes qwen-image-2.1-turbo with DashScope per-image list prices', () => {
		const usd = listStaticModelPresetCatalogForAdmin('USD').find((r) => r.id === 'qwen-image-2.1-turbo');
		const cny = listStaticModelPresetCatalogForAdmin('CNY').find((r) => r.id === 'qwen-image-2.1-turbo');
		assert.ok(usd);
		assert.ok(cny);
		assert.equal(usd!.display_name, 'Qwen Image 2.1 Turbo');
		assert.equal(usd!.kind, 'image');
		assert.equal(usd!.context_window, null);
		assert.equal(usd!.max_tokens, null);
		const preset = listStaticModelPresets().find((p) => p.id === 'qwen-image-2.1-turbo');
		assert.ok(preset);
		assert.equal(preset!.released, '2026-10-09');
		assert.deepEqual(preset!.modalities?.input, ['text', 'image']);
		assert.deepEqual(preset!.modalities?.output, ['image']);
		const usdPricing = pickPresetPricingRawForBillingCurrency(preset!, 'USD') as {
			image_billing_mode?: string;
			image?: { default?: number };
		};
		assert.ok(usdPricing);
		assert.equal(usdPricing.image_billing_mode, 'per_image');
		assert.equal(usdPricing.image?.default, 0.016);
		const cnyPricing = pickPresetPricingRawForBillingCurrency(preset!, 'CNY') as {
			image_billing_mode?: string;
			image?: { default?: number };
		};
		assert.ok(cnyPricing);
		assert.equal(cnyPricing.image_billing_mode, 'per_image');
		assert.equal(cnyPricing.image?.default, 0.1);
	});

});

describe('import catalog localized model metadata', () => {
	it('provides English, Chinese, Japanese, and Korean descriptions for every static preset', () => {
		const rows = listStaticModelPresetCatalogForAdmin('USD');
		assert.ok(rows.length > 0);
		for (const row of rows) {
			assert.ok(row.description?.trim(), `${row.id}: English fallback`);
			assert.ok(row.i18n?.en.trim(), `${row.id}: English catalog description`);
			assert.ok(row.i18n?.zh.trim(), `${row.id}: Chinese catalog description`);
			assert.match(row.i18n?.ja ?? '', /[ぁ-ん]/, `${row.id}: Japanese catalog description`);
			assert.match(row.i18n?.ko ?? '', /[가-힣]/, `${row.id}: Korean catalog description`);
			assert.notEqual(row.i18n?.ja, row.i18n?.en, `${row.id}: Japanese must not copy English`);
			assert.notEqual(row.i18n?.ko, row.i18n?.en, `${row.id}: Korean must not copy English`);
		}
	});
});

describe('static model presets do not seed tags', () => {
	it('omits tags so import does not write model_tags', () => {
		for (const preset of listStaticModelPresets()) {
			assert.equal(
				(preset as { tags?: unknown }).tags,
				undefined,
				`${preset.id}: presets must not include tags`
			);
		}
	});
});

const DEEPSEEK_V4_PEAK_SCHEDULE = [
	{ start: '09:00', end: '12:00', factor: 2, days: [1, 2, 3, 4, 5] },
	{ start: '14:00', end: '18:00', factor: 2, days: [1, 2, 3, 4, 5] },
];

describe('static preset import writes catalog schedule', () => {
	it('keeps DeepSeek V4 official peak windows on both currency branches', () => {
		for (const id of ['deepseek-v4-pro', 'deepseek-v4-flash', 'deepseek-v4.1-flash']) {
			const preset = listStaticModelPresets().find((p) => p.id === id);
			assert.ok(preset, id);
			for (const billing of ['USD', 'CNY'] as const) {
				const json = coerceModelPricingProfileInput(
					pickPresetPricingRawForBillingCurrency(preset!, billing)
				);
				assert.ok(json, `${id} ${billing}`);
				const profile = parsePricingProfile(json!);
				assert.ok(profile, `${id} ${billing} parsed`);
				assert.deepEqual(profile!.schedule, DEEPSEEK_V4_PEAK_SCHEDULE, `${id} ${billing}`);
			}
		}
	});

	it('does not invent a schedule for DeepSeek V3.2', () => {
		const preset = listStaticModelPresets().find((p) => p.id === 'deepseek-v3.2');
		assert.ok(preset);
		const json = coerceModelPricingProfileInput(pickPresetPricingRawForBillingCurrency(preset!, 'USD'));
		assert.ok(json);
		assert.deepEqual(parsePricingProfile(json!)?.schedule, []);
	});
});

describe('import catalog embedding presets', () => {
	it('lists Alibaba Cloud embeddings with kind=embedding and input-token-only list prices', () => {
		const usd = listStaticModelPresetCatalogForAdmin('USD').find((r) => r.id === 'text-embedding-v4');
		const cny = listStaticModelPresetCatalogForAdmin('CNY').find((r) => r.id === 'text-embedding-v4');
		assert.ok(usd);
		assert.ok(cny);
		assert.equal(usd!.kind, 'embedding');
		assert.equal(usd!.max_tokens, null);
		const preset = listStaticModelPresets().find((p) => p.id === 'text-embedding-v4');
		assert.ok(preset);
		assert.deepEqual(preset!.modalities?.output, ['embedding']);
		const profile = parsePricingProfile(coerceModelPricingProfileInput(pickPresetPricingRawForBillingCurrency(preset!, 'USD'))!);
		assert.equal(profile!.tiers[0]?.input_price, 0.07);
		assert.equal(profile!.tiers[0]?.output_price, 0);
		assert.equal(profile!.tiers[0]?.cache_read_price, null);
	});
});

describe('static model presets always carry both USD and CNY pricing', () => {
	it('every preset with pricing.usd also has pricing.cny (USD × 7 placeholder when no official CNY)', () => {
		const missing = listStaticModelPresets()
			.filter((p) => {
				const pricing = p.pricing as { usd?: unknown; cny?: unknown } | null | undefined;
				return pricing?.usd != null && pricing.cny == null;
			})
			.map((p) => p.id);
		assert.deepEqual(missing, []);
	});

});

const TOKEN_TIER_KEYS = ['cache_read_price', 'cache_write_price', 'input_price', 'output_price', 'upto'];

function doubaoPreset(id: string) {
	const preset = listStaticModelPresets().find((p) => p.id === id);
	assert.ok(preset, id);
	return preset!;
}

function doubaoTiers(id: string, billing: 'USD' | 'CNY') {
	const preset = doubaoPreset(id);
	const json = coerceModelPricingProfileInput(pickPresetPricingRawForBillingCurrency(preset, billing));
	assert.ok(json, `${id} ${billing}`);
	const profile = parsePricingProfile(json!);
	assert.ok(profile, `${id} ${billing} parsed`);
	return profile!.tiers;
}

describe('MiniMax M3 catalog list prices', () => {
	it('records the current official standard tiers, not the struck list or Priority', () => {
		const preset = listStaticModelPresets().find((p) => p.id === 'minimax-m3');
		assert.ok(preset);
		const expected = {
			USD: [
				{ upto: 512000, input_price: 0.3, output_price: 1.2, cache_read_price: 0.06, cache_write_price: null },
				{ upto: null, input_price: 0.6, output_price: 2.4, cache_read_price: 0.12, cache_write_price: null },
			],
			CNY: [
				{ upto: 512000, input_price: 2.1, output_price: 8.4, cache_read_price: 0.42, cache_write_price: null },
				{ upto: null, input_price: 4.2, output_price: 16.8, cache_read_price: 0.84, cache_write_price: null },
			],
		};
		for (const billing of ['USD', 'CNY'] as const) {
			const profile = parsePricingProfile(
				coerceModelPricingProfileInput(pickPresetPricingRawForBillingCurrency(preset, billing))!,
			);
			assert.deepEqual(
				profile?.tiers.map((tier) =>
					Object.fromEntries(TOKEN_TIER_KEYS.map((key) => [key, tier[key as keyof typeof tier]])),
				),
				expected[billing],
			);
		}
	});
});

describe('MiniMax M3.1 Flash catalog specs', () => {
	it('records the official single-tier list price and drops the preview id', () => {
		const preset = listStaticModelPresets().find((p) => p.id === 'minimax-m3.1-flash');
		assert.ok(preset);
		assert.equal(listStaticModelPresets().some((p) => p.id === 'minimax-m3.1-flash-preview'), false);
		assert.equal(preset.display_name, 'MiniMax M3.1 Flash');
		assert.equal(preset.vendor, 'minimax');
		assert.equal(preset.context_window, 1000000);
		assert.equal(preset.max_tokens, 512000);
		assert.equal(preset.released, '2026-10-19');
		assert.equal(preset.retired, undefined);
		assert.deepEqual(preset.modalities?.input, ['text', 'image', 'video']);
		assert.deepEqual(preset.modalities?.output, ['text']);
		assert.match(preset.description ?? '', /tunable thinking depth/);
		assert.match(preset.i18n?.zh ?? '', /Frontier Coding/);
		assert.match(preset.i18n?.ja ?? '', /Frontier Coding/);
		assert.match(preset.i18n?.ko ?? '', /Frontier Coding/);
		const expected = {
			USD: [{ upto: null, input_price: 0.15, output_price: 0.6, cache_read_price: 0.015, cache_write_price: null }],
			CNY: [{ upto: null, input_price: 1, output_price: 4, cache_read_price: 0.1, cache_write_price: null }],
		};
		for (const billing of ['USD', 'CNY'] as const) {
			const row: AdminStaticModelPresetCatalogItem | undefined =
				listStaticModelPresetCatalogForAdmin(billing).find((item) => item.id === preset.id);
			assert.ok(row, billing);
			assert.equal(row.kind, 'llm');
			assert.equal(row.pricing_available, true);
			assert.equal(row.context_window, 1000000);
			assert.equal(row.max_tokens, 512000);
			const profile = parsePricingProfile(
				coerceModelPricingProfileInput(pickPresetPricingRawForBillingCurrency(preset, billing))!,
			);
			assert.deepEqual(
				profile?.tiers.map((tier) =>
					Object.fromEntries(TOKEN_TIER_KEYS.map((key) => [key, tier[key as keyof typeof tier]])),
				),
				expected[billing],
			);
		}
	});
});

describe('Doubao Seed catalog list prices', () => {
	it('adds doubao-seed-2-1-pro-260915 with CNY only', () => {
		const preset = doubaoPreset('doubao-seed-2-1-pro-260915');
		assert.equal(preset.display_name, 'Doubao Seed 2.1 Pro (260915)');
		assert.equal(preset.context_window, 1000000);
		assert.equal(preset.max_tokens, 256000);
		assert.equal(preset.released, '2026-09-15');
		assert.equal(preset.retired, undefined);
		assert.deepEqual(preset.modalities?.input, ['text', 'image', 'video']);
		assert.deepEqual(preset.modalities?.output, ['text']);
		assert.equal(
			(preset as { suggested_provider_model_name?: unknown }).suggested_provider_model_name,
			undefined
		);
		const pricing = preset.pricing as { usd?: unknown; cny?: { tiers: Array<Record<string, unknown>> } };
		assert.equal(pricing.usd, undefined);
		assert.deepEqual(Object.keys(pricing.cny!.tiers[0]!).sort(), TOKEN_TIER_KEYS);

		const usd = listStaticModelPresetCatalogForAdmin('USD').find((r) => r.id === preset.id);
		const cny = listStaticModelPresetCatalogForAdmin('CNY').find((r) => r.id === preset.id);
		assert.ok(usd);
		assert.ok(cny);
		assert.equal(usd!.context_window, 1000000);
		assert.equal(usd!.max_tokens, 256000);
		assert.equal(usd!.pricing_available, false);
		assert.equal(usd!.pricing_label, null);
		assert.equal(cny!.pricing_label, '¥6 / ¥30 /M');
		assert.equal(cny!.context_window, 1000000);
		assert.equal(cny!.max_tokens, 256000);

		const tiers = doubaoTiers(preset.id, 'CNY');
		assert.equal(tiers.length, 1);
		assert.equal(tiers[0]?.upto, null);
		assert.equal(tiers[0]?.input_price, 6);
		assert.equal(tiers[0]?.output_price, 30);
		assert.equal(tiers[0]?.cache_read_price, 1.2);
		assert.equal(tiers[0]?.cache_write_price, 0.017);
	});

	it('adds doubao-seed-2-1-lite-260915 with CNY only', () => {
		const preset = doubaoPreset('doubao-seed-2-1-lite-260915');
		assert.equal(preset.display_name, 'Doubao Seed 2.1 Lite (260915)');
		assert.equal(preset.context_window, 1000000);
		assert.equal(preset.max_tokens, 256000);
		assert.equal(preset.released, '2026-09-15');
		assert.equal(preset.retired, undefined);
		assert.deepEqual(preset.modalities?.input, ['text', 'image', 'video', 'audio']);
		assert.deepEqual(preset.modalities?.output, ['text']);
		assert.match(preset.description ?? '', /not stored/i);
		assert.match(preset.i18n?.zh ?? '', /未写入/);
		assert.match(preset.i18n?.ja ?? '', /料金ティアに入れていません/);
		assert.match(preset.i18n?.ko ?? '', /가격 구간에 넣지 않았습니다/);
		assert.equal(
			(preset as { suggested_provider_model_name?: unknown }).suggested_provider_model_name,
			undefined
		);
		const pricing = preset.pricing as { usd?: unknown; cny?: { tiers: Array<Record<string, unknown>> } };
		assert.equal(pricing.usd, undefined);
		assert.deepEqual(Object.keys(pricing.cny!.tiers[0]!).sort(), TOKEN_TIER_KEYS);

		const usd = listStaticModelPresetCatalogForAdmin('USD').find((r) => r.id === preset.id);
		const cny = listStaticModelPresetCatalogForAdmin('CNY').find((r) => r.id === preset.id);
		assert.ok(usd);
		assert.ok(cny);
		assert.equal(usd!.context_window, 1000000);
		assert.equal(usd!.max_tokens, 256000);
		assert.equal(usd!.pricing_available, false);
		assert.equal(usd!.pricing_label, null);
		assert.equal(cny!.pricing_label, '¥0.8 / ¥2.7 /M');
		assert.equal(cny!.context_window, 1000000);
		assert.equal(cny!.max_tokens, 256000);

		const tiers = doubaoTiers(preset.id, 'CNY');
		assert.equal(tiers.length, 1);
		assert.equal(tiers[0]?.upto, null);
		assert.equal(tiers[0]?.input_price, 0.8);
		assert.equal(tiers[0]?.output_price, 2.7);
		assert.equal(tiers[0]?.cache_read_price, 0.16);
		assert.equal(tiers[0]?.cache_write_price, 0.017);
	});

	it('raises doubao-seed-evolving context window to 1024k without changing prices', () => {
		const preset = doubaoPreset('doubao-seed-evolving');
		assert.equal(preset.context_window, 1000000);
		assert.equal(preset.max_tokens, 256000);
		assert.deepEqual(preset.modalities?.input, ['text', 'image', 'video']);
		const usdRow = listStaticModelPresetCatalogForAdmin('USD').find((r) => r.id === preset.id);
		const cnyRow = listStaticModelPresetCatalogForAdmin('CNY').find((r) => r.id === preset.id);
		assert.equal(usdRow!.context_window, 1000000);
		assert.equal(usdRow!.max_tokens, 256000);
		assert.equal(usdRow!.pricing_label, '$1 / $5 /M');
		assert.equal(cnyRow!.pricing_label, '¥6 / ¥30 /M');
		const usd = doubaoTiers(preset.id, 'USD');
		const cny = doubaoTiers(preset.id, 'CNY');
		assert.equal(usd.length, 1);
		assert.equal(usd[0]?.upto, null);
		assert.equal(usd[0]?.input_price, 1);
		assert.equal(usd[0]?.output_price, 5);
		assert.equal(usd[0]?.cache_read_price, 0.2);
		assert.equal(usd[0]?.cache_write_price, null);
		assert.equal(cny[0]?.input_price, 6);
		assert.equal(cny[0]?.output_price, 30);
		assert.equal(cny[0]?.cache_read_price, 1.2);
		assert.equal(cny[0]?.cache_write_price, 0.017);
	});

	it('drops audio from doubao-seed-2-1-pro-260628 input modalities', () => {
		const preset = doubaoPreset('doubao-seed-2-1-pro-260628');
		assert.equal(preset.context_window, 256000);
		assert.equal(preset.max_tokens, 256000);
		assert.deepEqual(preset.modalities?.input, ['text', 'image', 'video']);
		assert.deepEqual(preset.modalities?.output, ['text']);
		const cny = doubaoTiers(preset.id, 'CNY');
		assert.equal(cny[0]?.input_price, 6);
		assert.equal(cny[0]?.output_price, 30);
		assert.equal(cny[0]?.cache_read_price, 1.2);
		assert.equal(cny[0]?.cache_write_price, 0.017);
	});

	it('corrects doubao-seed-2-0-mini-260215 USD cache-hit prices', () => {
		const preset = doubaoPreset('doubao-seed-2-0-mini-260215');
		assert.equal(preset.retired, '2026-10-22');
		assert.equal(preset.context_window, 256000);
		assert.equal(preset.max_tokens, 128000);
		const usd = doubaoTiers(preset.id, 'USD');
		assert.equal(usd.length, 2);
		assert.equal(usd[0]?.upto, 128000);
		assert.equal(usd[0]?.input_price, 0.1);
		assert.equal(usd[0]?.output_price, 0.4);
		assert.equal(usd[0]?.cache_read_price, 0.02);
		assert.equal(usd[0]?.cache_write_price, null);
		assert.equal(usd[1]?.upto, null);
		assert.equal(usd[1]?.input_price, 0.2);
		assert.equal(usd[1]?.output_price, 0.8);
		assert.equal(usd[1]?.cache_read_price, 0.04);
		assert.equal(usd[1]?.cache_write_price, null);
		const cny = doubaoTiers(preset.id, 'CNY');
		assert.equal(cny[0]?.input_price, 0.2);
		assert.equal(cny[0]?.cache_read_price, 0.04);
		assert.equal(cny[2]?.input_price, 0.8);
		assert.equal(cny[2]?.cache_read_price, 0.16);
	});

	it('adds doubao-seed-2-0-lite-260428 with tiered CNY and USD list prices', () => {
		const preset = doubaoPreset('doubao-seed-2-0-lite-260428');
		assert.equal(preset.display_name, 'Doubao Seed 2.0 Lite (260428)');
		assert.equal(preset.context_window, 256000);
		assert.equal(preset.max_tokens, 128000);
		assert.equal(preset.released, '2026-04-28');
		assert.deepEqual(preset.modalities?.input, ['text', 'image', 'video', 'audio']);
		assert.deepEqual(preset.modalities?.output, ['text']);
		assert.match(preset.description ?? '', /not stored/i);
		assert.match(preset.i18n?.zh ?? '', /未写入/);
		assert.match(preset.i18n?.ja ?? '', /料金ティアに入れていません/);
		assert.match(preset.i18n?.ko ?? '', /가격 구간에 넣지 않았습니다/);
		assert.equal(
			(preset as { suggested_provider_model_name?: unknown }).suggested_provider_model_name,
			undefined
		);
		const usdRow = listStaticModelPresetCatalogForAdmin('USD').find((r) => r.id === preset.id);
		const cnyRow = listStaticModelPresetCatalogForAdmin('CNY').find((r) => r.id === preset.id);
		assert.equal(usdRow!.pricing_label, '$0.25 / $2 /M');
		assert.equal(cnyRow!.pricing_label, '¥0.6 / ¥3.6 /M');
		assert.equal(usdRow!.context_window, 256000);
		assert.equal(usdRow!.max_tokens, 128000);

		const cnyRaw = preset.pricing.cny as { tiers: Array<Record<string, unknown>> };
		assert.deepEqual(Object.keys(cnyRaw.tiers[0]!).sort(), TOKEN_TIER_KEYS);
		const cny = doubaoTiers(preset.id, 'CNY');
		assert.deepEqual(
			cny.map((tier) => [tier.upto, tier.input_price, tier.output_price, tier.cache_read_price, tier.cache_write_price]),
			[
				[32000, 0.6, 3.6, 0.12, 0.017],
				[128000, 0.9, 5.4, 0.18, 0.017],
				[null, 1.8, 10.8, 0.36, 0.017],
			]
		);
		const usd = doubaoTiers(preset.id, 'USD');
		assert.deepEqual(
			usd.map((tier) => [tier.upto, tier.input_price, tier.output_price, tier.cache_read_price, tier.cache_write_price]),
			[
				[128000, 0.25, 2, 0.05, null],
				[null, 0.5, 4, 0.1, null],
			]
		);
	});

	it('adds doubao-seed-2-0-mini-260428 with tiered CNY and USD list prices', () => {
		const preset = doubaoPreset('doubao-seed-2-0-mini-260428');
		assert.equal(preset.display_name, 'Doubao Seed 2.0 Mini (260428)');
		assert.equal(preset.context_window, 256000);
		assert.equal(preset.max_tokens, 128000);
		assert.equal(preset.released, '2026-04-28');
		assert.deepEqual(preset.modalities?.input, ['text', 'image', 'video', 'audio']);
		assert.deepEqual(preset.modalities?.output, ['text']);
		assert.match(preset.description ?? '', /not stored/i);
		assert.match(preset.i18n?.zh ?? '', /未写入/);
		assert.match(preset.i18n?.ja ?? '', /料金ティアに入れていません/);
		assert.match(preset.i18n?.ko ?? '', /가격 구간에 넣지 않았습니다/);
		const usdRow = listStaticModelPresetCatalogForAdmin('USD').find((r) => r.id === preset.id);
		const cnyRow = listStaticModelPresetCatalogForAdmin('CNY').find((r) => r.id === preset.id);
		assert.equal(usdRow!.pricing_label, '$0.1 / $0.4 /M');
		assert.equal(cnyRow!.pricing_label, '¥0.2 / ¥2 /M');
		assert.equal(usdRow!.context_window, 256000);
		assert.equal(cnyRow!.max_tokens, 128000);

		const cny = doubaoTiers(preset.id, 'CNY');
		assert.deepEqual(
			cny.map((tier) => [tier.upto, tier.input_price, tier.output_price, tier.cache_read_price, tier.cache_write_price]),
			[
				[32000, 0.2, 2, 0.04, 0.017],
				[128000, 0.4, 4, 0.08, 0.017],
				[null, 0.8, 8, 0.16, 0.017],
			]
		);
		const usd = doubaoTiers(preset.id, 'USD');
		assert.deepEqual(
			usd.map((tier) => [tier.upto, tier.input_price, tier.output_price, tier.cache_read_price, tier.cache_write_price]),
			[
				[128000, 0.1, 0.4, 0.02, null],
				[null, 0.2, 0.8, 0.04, null],
			]
		);
	});
});

describe('2026-11-03 model catalog巡检 additions', () => {






	it('marks qwen3.5-plus retired on the official end-of-service date', () => {
		assert.equal(doubaoPreset('qwen3.5-plus').retired, '2027-01-19');
	});




	it('adds zhipu GLM-5.3-FlashX-Legal and GLM-OCR at official CNY list prices', () => {
		const legal = doubaoPreset('glm-5.3-flashx-legal');
		assert.equal(legal.display_name, 'GLM-5.3-FlashX-Legal');
		assert.equal(legal.context_window, 1000000);
		assert.equal(legal.max_tokens, 128000);
		assert.deepEqual(
			doubaoTiers('glm-5.3-flashx-legal', 'CNY').map((t) => [t.input_price, t.output_price, t.cache_read_price]),
			[[2, 7, 0.57]]
		);
		assert.deepEqual(
			doubaoTiers('glm-5.3-flashx-legal', 'USD').map((t) => [t.input_price, t.output_price, t.cache_read_price]),
			[[0.37, 1.25, 0.075]]
		);
		const ocr = doubaoPreset('glm-ocr');
		assert.equal(ocr.display_name, 'GLM-OCR');
		assert.equal(ocr.context_window, 32000);
		assert.equal(ocr.max_tokens, null);
		assert.deepEqual(ocr.modalities?.input, ['image', 'file']);
		assert.deepEqual(ocr.modalities?.output, ['text']);
		assert.deepEqual(
			doubaoTiers('glm-ocr', 'CNY').map((t) => [t.input_price, t.output_price, t.cache_read_price]),
			[[0.2, 0.2, null]]
		);
	});

	it('records the GLM-5 series 32K dual-tier CNY list prices and text-only Turbo input', () => {
		for (const [id, low, high] of [
			['glm-5', [4, 18, 1], [6, 22, 1.5]],
			['glm-5-turbo', [5, 22, 1.2], [7, 26, 1.8]],
			['glm-5.1', [6, 24, 1.3], [8, 28, 2]],
		] as const) {
			assert.deepEqual(
				doubaoTiers(id, 'CNY').map((t) => [t.upto, t.input_price, t.output_price, t.cache_read_price]),
				[
					[32000, low[0], low[1], low[2]],
					[null, high[0], high[1], high[2]],
				],
				id
			);
		}
		assert.deepEqual(doubaoPreset('glm-5-turbo').modalities?.input, ['text']);
	});

	it('adds glm-5v-turbo with official BigModel CNY tiers and no USD list price', () => {
		const preset = doubaoPreset('glm-5v-turbo');
		assert.equal(preset.display_name, 'GLM-5V-Turbo');
		assert.equal(preset.vendor, 'zhipu');
		assert.equal(preset.context_window, 200000);
		assert.equal(preset.max_tokens, 128000);
		assert.equal(preset.released, undefined);
		assert.equal(preset.retired, undefined);
		assert.deepEqual(preset.modalities?.input, ['text', 'image', 'video', 'file']);
		assert.deepEqual(preset.modalities?.output, ['text']);
		assert.match(preset.description ?? '', /200K/);
		assert.match(preset.description ?? '', /128K/);
		assert.match(preset.description ?? '', /does not understand files, video, and images at the same time/);
		assert.match(preset.description ?? '', /no USD price/);
		assert.doesNotMatch(preset.description ?? '', /200000|128000/);
		assert.match(preset.i18n?.zh ?? '', /200K/);
		assert.match(preset.i18n?.zh ?? '', /128K/);
		assert.match(preset.i18n?.zh ?? '', /不支持同时理解文件、视频和图像/);
		assert.match(preset.i18n?.zh ?? '', /没有美元刊例价/);
		assert.doesNotMatch(preset.i18n?.zh ?? '', /200000|128000/);
		assert.match(preset.i18n?.ja ?? '', /200K/);
		assert.match(preset.i18n?.ko ?? '', /200K/);
		const pricing = preset.pricing as { usd?: unknown; cny?: { tiers: Array<Record<string, unknown>> } };
		assert.equal(pricing.usd, undefined);
		assert.equal(Object.keys(pricing).includes('usd'), false);
		assert.deepEqual(Object.keys(pricing.cny!.tiers[0]!).sort(), TOKEN_TIER_KEYS);
		assert.deepEqual(
			doubaoTiers(preset.id, 'CNY').map((t) => [
				t.upto,
				t.input_price,
				t.output_price,
				t.cache_read_price,
				t.cache_write_price,
			]),
			[
				[32000, 5, 22, 1.2, null],
				[null, 7, 26, 1.8, null],
			]
		);

		const usd = listStaticModelPresetCatalogForAdmin('USD').find((r) => r.id === preset.id);
		const cny = listStaticModelPresetCatalogForAdmin('CNY').find((r) => r.id === preset.id);
		assert.ok(usd);
		assert.ok(cny);
		assert.equal(usd!.kind, 'llm');
		assert.equal(cny!.kind, 'llm');
		assert.equal(usd!.context_window, 200000);
		assert.equal(usd!.max_tokens, 128000);
		assert.equal(usd!.pricing_available, false);
		assert.equal(usd!.pricing_label, null);
		assert.equal(cny!.pricing_label, '¥5 / ¥22 /M');
		assert.equal(cny!.context_window, 200000);
		assert.equal(cny!.max_tokens, 128000);
	});


	it('adds the StepFun Step 5 Preview / 3.5 Flash / 1o Turbo Vision presets', () => {
		for (const [id, ctx, max, usdIn, usdOut, usdCache, cnyIn, cnyOut, cnyCache, input] of [
			['step-5-preview', 1000000, 64000, 1, 2.7, 0.1, 7, 20, 0.7, ['text', 'image', 'video']],
			['step-3.5-flash', null, null, 0.1, 0.3, 0.02, 0.7, 2.1, 0.14, ['text']],
			['step-1o-turbo-vision', 32000, null, 0.36, 1.15, 0.07, 2.5, 8, 0.5, ['text', 'image', 'video']],
		] as const) {
			const preset = doubaoPreset(id);
			assert.equal(preset.context_window, ctx);
			assert.equal(preset.max_tokens, max);
			assert.deepEqual(preset.modalities?.input, input);
			assert.deepEqual(preset.modalities?.output, ['text']);
			assert.deepEqual(
				doubaoTiers(id, 'USD').map((t) => [t.input_price, t.output_price, t.cache_read_price]),
				[[usdIn, usdOut, usdCache]]
			);
			assert.deepEqual(
				doubaoTiers(id, 'CNY').map((t) => [t.input_price, t.output_price, t.cache_read_price]),
				[[cnyIn, cnyOut, cnyCache]]
			);
		}
	});

	it('adds the Alibaba Cloud TTS and embedding additions', () => {
		const ttsNext = doubaoPreset('qwen-audio-3.1-tts-next');
		assert.equal(ttsNext.display_name, 'Qwen Audio 3.1 TTS Next');
		assert.equal(ttsNext.released, '2026-09-21');
		assert.deepEqual(ttsNext.modalities?.output, ['audio']);
		assert.equal(listStaticModelPresetCatalogForAdmin('USD').find((r) => r.id === 'qwen-audio-3.1-tts-next')!.kind, 'tts');

		const ttsPlus = doubaoPreset('qwen-audio-3.1-tts-plus');
		assert.equal(ttsPlus.display_name, 'Qwen Audio 3.1 TTS Plus');
		assert.equal(ttsPlus.released, '2026-10-21');
		assert.deepEqual(ttsPlus.modalities?.output, ['audio']);
		assert.equal(listStaticModelPresetCatalogForAdmin('USD').find((r) => r.id === 'qwen-audio-3.1-tts-plus')!.kind, 'tts');

		const flash = doubaoPreset('qwen3.7-text-embedding-flash');
		assert.equal(flash.display_name, 'Qwen3.7 Text Embedding Flash');
		assert.equal(flash.released, '2026-09-01');
		assert.deepEqual(flash.modalities?.output, ['embedding']);
		assert.equal(listStaticModelPresetCatalogForAdmin('USD').find((r) => r.id === 'qwen3.7-text-embedding-flash')!.kind, 'embedding');
		assert.deepEqual(
			doubaoTiers('qwen3.7-text-embedding-flash', 'CNY').map((t) => [t.input_price, t.output_price]),
			[[0.125, 0]]
		);
	});

	it('records MiniMax context and max output in decimal K, not the 1024-based API integers', () => {
		for (const id of ['minimax-m2.5', 'minimax-m2.7', 'minimax-m2.7-highspeed']) {
			const preset = doubaoPreset(id);
			assert.equal(preset.context_window, 200000, id);
			assert.equal(preset.max_tokens, 200000, id);
		}
		for (const id of ['minimax-m3', 'minimax-m3.1-flash']) {
			const preset = doubaoPreset(id);
			assert.equal(preset.context_window, 1000000, id);
			assert.equal(preset.max_tokens, 512000, id);
		}
	});

	it('records the MiMo V2 family official 1M context', () => {
		for (const id of [
			'mimo-v2-pro',
			'mimo-v2.5-pro',
			'mimo-v2.5',
			'mimo-v2.6-pro',
			'mimo-v2.6-flash',
			'mimo-v2.6-pro-ultraspeed',
		]) {
			assert.equal(doubaoPreset(id).context_window, 1000000, id);
		}
	});

	it('records DeepSeek V4 Flash retirement and V4.1 Flash image input', () => {
		assert.equal(doubaoPreset('deepseek-v4-flash').retired, '2026-09-10');
		assert.deepEqual(doubaoPreset('deepseek-v4.1-flash').modalities?.input, ['text', 'image']);
	});


});


describe('MiniMax H3 Image catalog list prices', () => {
	it('stores official token rates, including domestic CNY that is not USD × 7', () => {
		const cases = [
			{
				id: 'minimax-h3-image',
				displayName: 'MiniMax H3 Image',
				upstream: 'MiniMax-H3-Image',
				usdImageIn: 1.5,
				usdImageOut: 3.8,
				cnyImageIn: 10,
				cnyImageOut: 25,
				usdLabel: '$2.3 / $1.5 / $3.8 /M',
				cnyLabel: '¥15 / ¥10 / ¥25 /M',
			},
			{
				id: 'minimax-h3-image-highspeed',
				displayName: 'MiniMax H3 Image Highspeed',
				upstream: 'MiniMax-H3-Image-Highspeed',
				usdImageIn: 3,
				usdImageOut: 7.6,
				cnyImageIn: 20,
				cnyImageOut: 50,
				usdLabel: '$2.3 / $3 / $7.6 /M',
				cnyLabel: '¥15 / ¥20 / ¥50 /M',
			},
		] as const;
		for (const row of cases) {
			const preset = doubaoPreset(row.id);
			assert.equal(preset.display_name, row.displayName);
			assert.equal(preset.vendor, 'minimax');
			assert.equal(preset.released, '2026-11-10');
			assert.equal(preset.retired, undefined);
			assert.equal(preset.context_window, undefined);
			assert.equal(preset.max_tokens, undefined);
			assert.deepEqual(preset.modalities?.input, ['text', 'image']);
			assert.deepEqual(preset.modalities?.output, ['image']);
			const usdRow = listStaticModelPresetCatalogForAdmin('USD').find((item) => item.id === row.id);
			const cnyRow = listStaticModelPresetCatalogForAdmin('CNY').find((item) => item.id === row.id);
			assert.equal(usdRow?.kind, 'image');
			assert.equal(cnyRow?.kind, 'image');
			assert.equal(usdRow?.context_window, null);
			assert.equal(usdRow?.max_tokens, null);
			assert.equal(usdRow?.pricing_label, row.usdLabel);
			assert.equal(cnyRow?.pricing_label, row.cnyLabel);
			const usd = parsePricingProfile(coerceModelPricingProfileInput(pickPresetPricingRawForBillingCurrency(preset, 'USD'))!)!;
			const cny = parsePricingProfile(coerceModelPricingProfileInput(pickPresetPricingRawForBillingCurrency(preset, 'CNY'))!)!;
			assert.equal(usd.image_billing_mode, 'token');
			assert.equal(cny.image_billing_mode, 'token');
			assert.equal(usd.tiers[0]?.input_price, 2.3);
			assert.equal(usd.tiers[0]?.output_price, 0);
			assert.equal(usd.tiers[0]?.cache_read_price, null);
			assert.equal(usd.tiers[0]?.cache_write_price, null);
			assert.equal(usd.tiers[0]?.image_input_price, row.usdImageIn);
			assert.equal(usd.tiers[0]?.image_input_cache_price, null);
			assert.equal(usd.tiers[0]?.image_output_price, row.usdImageOut);
			assert.equal(cny.tiers[0]?.input_price, 15);
			assert.equal(cny.tiers[0]?.output_price, 0);
			assert.equal(cny.tiers[0]?.cache_read_price, null);
			assert.equal(cny.tiers[0]?.cache_write_price, null);
			assert.equal(cny.tiers[0]?.image_input_price, row.cnyImageIn);
			assert.equal(cny.tiers[0]?.image_input_cache_price, null);
			assert.equal(cny.tiers[0]?.image_output_price, row.cnyImageOut);
			assert.notEqual(cny.tiers[0]?.input_price, 2.3 * 7);
			assert.notEqual(cny.tiers[0]?.image_input_price, row.usdImageIn * 7);
			assert.notEqual(cny.tiers[0]?.image_output_price, row.usdImageOut * 7);
			for (const text of [preset.description, preset.i18n?.en, preset.i18n?.zh, preset.i18n?.ja, preset.i18n?.ko]) {
				assert.match(text ?? '', new RegExp(row.upstream.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
				assert.match(text ?? '', /\/v1\/images\/generations/);
				assert.match(text ?? '', /\/v1\/images\/edits/);
				assert.match(text ?? '', /api\.minimax\.io\/v1/);
				assert.match(text ?? '', /api\.minimax\.cn\/v1/);
				assert.match(text ?? '', /disable_prompt_enhanced=true/);
				assert.match(text ?? '', /4K/);
				assert.match(text ?? '', /32K/);
				assert.doesNotMatch(text ?? '', /×7|占位价/);
				assert.doesNotMatch(text ?? '', /limited-time|限时|期間限定|기간 한정|50% off|五折/);
				assert.doesNotMatch(text ?? '', /32000|4096|20000000|1000000/);
			}
		}
	});
});

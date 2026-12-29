/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-22.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 语音字节处理的共享模块：hex / base64 解码、响应格式 → content-type 映射与音频字节上限。
 * 由 `audio-speech-driver.ts` 抽出，旧 driver 改为引用、行为逐位不变。
 */
import type { AudioSpeechResponseFormat } from './audio-speech-driver';

/**
 * 单次语音响应的字节上限（内联 hex 与音频 URL 拉取共用）。
 * 独立常量，不复用图片的 `IMAGE_MAX_BYTES_PER_FILE`：
 * 按 4096 字符中文 pcm 长文本估算（16kHz/16bit 单声道约 32KB/s）约 6MB，25MB 留约 4 倍余量。
 */
export const AUDIO_MAX_BYTES = 25 * 1024 * 1024;

export const AUDIO_CONTENT_TYPES: Record<AudioSpeechResponseFormat, string> = {
	mp3: 'audio/mpeg',
	opus: 'audio/ogg',
	aac: 'audio/aac',
	flac: 'audio/flac',
	wav: 'audio/wav',
	pcm: 'application/octet-stream',
};

/** 合法 hex：偶数长度且只含十六进制字符。 */
export function isValidHexAudio(hex: string): boolean {
	return hex.length % 2 === 0 && /^[0-9a-f]*$/i.test(hex);
}

/**
 * hex → base64。非法 hex 抛错（调用方负责转成网关自造错误，不让异常逃逸）。
 */
export function hexToBase64(hex: string): string {
	if (!isValidHexAudio(hex)) {
		throw new Error('DashScope MiniMax returned invalid hex audio data');
	}
	const bytes = new Uint8Array(hex.length / 2);
	for (let i = 0; i < bytes.length; i += 1) {
		bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
	}
	let binary = '';
	for (let i = 0; i < bytes.length; i += 0x8000) {
		binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	}
	return btoa(binary);
}

/** base64 → 字节。 */
export function base64ToBytes(base64: string): Uint8Array {
	const binary = atob(base64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

/**
 * hex → 字节。解码前先按 `hex.length / 2` 估算体积，超限即抛错且不解码。
 */
export function hexToBytes(hex: string, maxBytes: number = AUDIO_MAX_BYTES): Uint8Array {
	if (!isValidHexAudio(hex)) {
		throw new Error('invalid hex audio data');
	}
	if (hex.length / 2 > maxBytes) {
		throw new Error('hex audio data exceeds the audio byte limit');
	}
	return base64ToBytes(hexToBase64(hex));
}

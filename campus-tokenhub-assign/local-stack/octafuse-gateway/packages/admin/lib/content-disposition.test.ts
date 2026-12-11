/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-11.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 下载头：中文名必须放 `filename*`（RFC 5987），`filename=` 只放 ASCII 兜底。
 * 直接把中文塞进 `filename=` 会在部分代理 / 浏览器上变成乱码。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { attachmentHeader } from './content-disposition';

describe('attachmentHeader', () => {
	it('中文名进 filename*，filename= 保留 ASCII 兜底', () => {
		const header = attachmentHeader('用户导入模板.xlsx', 'tokenhub-users-import-template.xlsx');

		assert.match(
			header,
			/^attachment; filename="tokenhub-users-import-template\.xlsx"; filename\*=UTF-8''/
		);
		assert.ok(header.includes(encodeURIComponent('用户导入模板.xlsx')));
		assert.ok(header.endsWith('.xlsx'));
	});

	it('括号等 RFC 5987 保留字符再转义一次', () => {
		const header = attachmentHeader("a'b(c).xlsx", 'fallback.xlsx');

		assert.ok(header.includes("filename*=UTF-8''a%27b%28c%29.xlsx"));
	});
});

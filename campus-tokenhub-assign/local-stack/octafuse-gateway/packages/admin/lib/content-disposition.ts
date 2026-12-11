/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-11.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 下载文件名（中文文件名要按 RFC 5987 编码）。
 *
 * `filename=` 只放 ASCII 兜底名（老浏览器 / 代理会读到它），
 * 真正的中文名放 `filename*=UTF-8''<percent-encoded>`；两者同时给是标准做法。
 * 直接往 `filename=` 里塞中文，部分代理会按 latin-1 解出乱码甚至 500。
 */
export function attachmentHeader(fileName: string, asciiFallback: string): string {
	const encoded = encodeURIComponent(fileName).replace(
		/[!'()*]/g,
		(char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
	);
	return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

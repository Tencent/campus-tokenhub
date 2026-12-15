/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-11.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 极简 xlsx（OOXML）读写。
 *
 * 只为「用户导入模板」这一件事服务：写一张表 + 读回用户填好的那张表。
 * 刻意**不引第三方库**（SheetJS / exceljs 都会给管理台带上几百 KB，且 npm 上的
 * `xlsx` 停留在 0.18.5 带已知漏洞）。够用的最小实现：
 *
 * - 写：ZIP 全部用 stored（不压缩），只产 `[Content_Types].xml` / `_rels/.rels` /
 *   `xl/workbook.xml` / `xl/_rels/workbook.xml.rels` / `xl/worksheets/sheetN.xml`；
 *   字符串一律 inlineStr，不建 sharedStrings，Excel / WPS / Numbers 都能直接打开。
 * - 读：解析 ZIP 中央目录 → `DecompressionStream('deflate-raw')` 解压（Node 18+ 与
 *   Workers 都自带，不依赖 `node:zlib`，Cloudflare 构建不炸）→ 用正则读 XML。
 *   读取范围同样只有值：sharedStrings / inlineStr / `<v>` 文本。
 *
 * 不支持的：公式求值、日期序列号转日历时间、样式。导入表只有文本与整数，用不到。
 */

const utf8 = new TextEncoder();

/** ZIP 里写死一个固定时间戳：同样的内容必须产出同样的字节，便于单测与缓存。 */
const DOS_TIME = 0;
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;

const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let index = 0; index < 256; index += 1) {
		let value = index;
		for (let bit = 0; bit < 8; bit += 1) {
			value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
		}
		table[index] = value >>> 0;
	}
	return table;
})();

function crc32(bytes: Uint8Array): number {
	let crc = 0xffffffff;
	for (let index = 0; index < bytes.length; index += 1) {
		crc = CRC_TABLE[(crc ^ bytes[index]) & 0xff] ^ (crc >>> 8);
	}
	return (crc ^ 0xffffffff) >>> 0;
}

type ZipEntry = { name: string; data: Uint8Array };

/**
 * 生成未压缩 ZIP（spec 允许 method=0，Excel 照常打开）。
 * 导出仅为了单测能拼一个「Excel 真实产出形状」的样本（带 sharedStrings）。
 */
export function buildZipArchive(entries: ZipEntry[]): Uint8Array {
	const parts: Uint8Array[] = [];
	const central: Uint8Array[] = [];
	let offset = 0;

	for (const entry of entries) {
		const nameBytes = utf8.encode(entry.name);
		const crc = crc32(entry.data);

		const local = new Uint8Array(30 + nameBytes.length);
		const lv = new DataView(local.buffer);
		lv.setUint32(0, 0x04034b50, true); // local file header
		lv.setUint16(4, 20, true); // version needed
		lv.setUint16(6, 0x0800, true); // flag: UTF-8 文件名
		lv.setUint16(8, 0, true); // method: stored
		lv.setUint16(10, DOS_TIME, true);
		lv.setUint16(12, DOS_DATE, true);
		lv.setUint32(14, crc, true);
		lv.setUint32(18, entry.data.length, true);
		lv.setUint32(22, entry.data.length, true);
		lv.setUint16(26, nameBytes.length, true);
		lv.setUint16(28, 0, true);
		local.set(nameBytes, 30);

		const record = new Uint8Array(46 + nameBytes.length);
		const cv = new DataView(record.buffer);
		cv.setUint32(0, 0x02014b50, true); // central directory header
		cv.setUint16(4, 20, true); // version made by
		cv.setUint16(6, 20, true); // version needed
		cv.setUint16(8, 0x0800, true);
		cv.setUint16(10, 0, true);
		cv.setUint16(12, DOS_TIME, true);
		cv.setUint16(14, DOS_DATE, true);
		cv.setUint32(16, crc, true);
		cv.setUint32(20, entry.data.length, true);
		cv.setUint32(24, entry.data.length, true);
		cv.setUint16(28, nameBytes.length, true);
		cv.setUint16(30, 0, true); // extra length
		cv.setUint16(32, 0, true); // comment length
		cv.setUint16(34, 0, true); // disk number
		cv.setUint16(36, 0, true); // internal attrs
		cv.setUint32(38, 0, true); // external attrs
		cv.setUint32(42, offset, true);
		record.set(nameBytes, 46);

		parts.push(local, entry.data);
		central.push(record);
		offset += local.length + entry.data.length;
	}

	const centralSize = central.reduce((sum, item) => sum + item.length, 0);
	const end = new Uint8Array(22);
	const ev = new DataView(end.buffer);
	ev.setUint32(0, 0x06054b50, true); // end of central directory
	ev.setUint16(8, entries.length, true);
	ev.setUint16(10, entries.length, true);
	ev.setUint32(12, centralSize, true);
	ev.setUint32(16, offset, true);

	const all = [...parts, ...central, end];
	const total = all.reduce((sum, item) => sum + item.length, 0);
	const out = new Uint8Array(total);
	let cursor = 0;
	for (const item of all) {
		out.set(item, cursor);
		cursor += item.length;
	}
	return out;
}

function escapeXml(value: string): string {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}

/** 单元格引用 `B12` → 列下标（0 起）。 */
function columnIndex(ref: string): number {
	let index = 0;
	for (const char of ref) {
		const code = char.charCodeAt(0);
		if (code >= 65 && code <= 90) index = index * 26 + (code - 64);
		else if (code >= 97 && code <= 122) index = index * 26 + (code - 96);
		else break;
	}
	return index - 1;
}

function columnLetter(index: number): string {
	let value = index + 1;
	let letters = '';
	while (value > 0) {
		const remainder = (value - 1) % 26;
		letters = String.fromCharCode(65 + remainder) + letters;
		value = Math.floor((value - 1) / 26);
	}
	return letters;
}

/** 工作表名：Excel 限 31 字符，且不允许 `[]:*?/\`。 */
function sanitizeSheetName(name: string, fallback: string): string {
	const cleaned = name.replace(/[[\]:*?/\\]/g, ' ').trim().slice(0, 31);
	return cleaned || fallback;
}

export type XlsxCellValue = string | number | null | undefined;

export type XlsxSheet = {
	validation?: { range: string; choices: string[] };
	name: string;
	rows: XlsxCellValue[][];
	/** 每列宽度（字符数），可选；只影响观感。 */
	columnWidths?: number[];
};

function sheetXml(sheet: XlsxSheet): string {
	const widths = sheet.columnWidths?.length
		? `<cols>${sheet.columnWidths
				.map((width, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`)
				.join('')}</cols>`
		: '';

	const rows = sheet.rows
		.map((cells, rowIndex) => {
			const rowNumber = rowIndex + 1;
			const body = cells
				.map((value, cellIndex) => {
					if (value === null || value === undefined || value === '') return '';
					const ref = `${columnLetter(cellIndex)}${rowNumber}`;
					if (typeof value === 'number' && Number.isFinite(value)) {
						return `<c r="${ref}"><v>${value}</v></c>`;
					}
					return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(String(value))}</t></is></c>`;
				})
				.join('');
			return `<row r="${rowNumber}">${body}</row>`;
		})
		.join('');

	return (
		'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
		'<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
		widths +
		`<sheetData>${rows}</sheetData>` +
		(sheet.validation ? `<dataValidations count="1"><dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="${escapeXml(sheet.validation.range)}"><formula1>"${escapeXml(sheet.validation.choices.join(','))}"</formula1></dataValidation></dataValidations>` : '') +
		'</worksheet>'
	);
}

/**
 * 生成 xlsx 字节。多个工作表按数组顺序，第一个为默认打开的表。
 */
export function buildXlsx(sheets: XlsxSheet[]): Uint8Array {
	if (sheets.length === 0) throw new Error('至少需要一张工作表');

	const names = sheets.map((sheet, index) => sanitizeSheetName(sheet.name, `Sheet${index + 1}`));

	const contentTypes =
		'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
		'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
		'<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
		'<Default Extension="xml" ContentType="application/xml"/>' +
		'<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
		sheets
			.map(
				(_sheet, index) =>
					`<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
			)
			.join('') +
		'</Types>';

	const rootRels =
		'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
		'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
		'<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
		'</Relationships>';

	const workbook =
		'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
		'<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
		'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
		'<sheets>' +
		names
			.map(
				(name, index) =>
					`<sheet name="${escapeXml(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`
			)
			.join('') +
		'</sheets></workbook>';

	const workbookRels =
		'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
		'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
		sheets
			.map(
				(_sheet, index) =>
					`<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`
			)
			.join('') +
		'</Relationships>';

	const entries: ZipEntry[] = [
		{ name: '[Content_Types].xml', data: utf8.encode(contentTypes) },
		{ name: '_rels/.rels', data: utf8.encode(rootRels) },
		{ name: 'xl/workbook.xml', data: utf8.encode(workbook) },
		{ name: 'xl/_rels/workbook.xml.rels', data: utf8.encode(workbookRels) },
		...sheets.map((sheet, index) => ({
			name: `xl/worksheets/sheet${index + 1}.xml`,
			data: utf8.encode(sheetXml(sheet)),
		})),
	];

	return buildZipArchive(entries);
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
	// 先复制一份：subarray 的 buffer 可能带前后多余字节，直接塞进 Response 会多喂数据
	const body = new Response(data.slice().buffer as unknown as ArrayBuffer).body;
	if (!body) throw new Error('解压失败');
	const stream = body.pipeThrough(new DecompressionStream('deflate-raw'));
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

type RawZipEntry = { name: string; method: number; offset: number; size: number };

/** 解析 ZIP 中央目录（不信 local header 的 size：流式写出的文件那里常是 0）。 */
async function readZip(data: Uint8Array): Promise<Map<string, Uint8Array>> {
	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	const minOffset = Math.max(0, data.length - 65558);
	let eocd = -1;
	for (let offset = data.length - 22; offset >= minOffset; offset -= 1) {
		if (view.getUint32(offset, true) === 0x06054b50) {
			eocd = offset;
			break;
		}
	}
	if (eocd < 0) throw new Error('不是有效的 xlsx 文件（找不到 ZIP 目录）');

	const count = view.getUint16(eocd + 10, true);
	let cursor = view.getUint32(eocd + 16, true);
	const raw: RawZipEntry[] = [];
	for (let index = 0; index < count; index += 1) {
		if (view.getUint32(cursor, true) !== 0x02014b50) throw new Error('ZIP 目录损坏');
		const method = view.getUint16(cursor + 10, true);
		const compressedSize = view.getUint32(cursor + 20, true);
		const nameLength = view.getUint16(cursor + 28, true);
		const extraLength = view.getUint16(cursor + 30, true);
		const commentLength = view.getUint16(cursor + 32, true);
		const localOffset = view.getUint32(cursor + 42, true);
		const name = new TextDecoder().decode(data.subarray(cursor + 46, cursor + 46 + nameLength));
		raw.push({ name, method, offset: localOffset, size: compressedSize });
		cursor += 46 + nameLength + extraLength + commentLength;
	}

	const files = new Map<string, Uint8Array>();
	for (const entry of raw) {
		const nameLength = view.getUint16(entry.offset + 26, true);
		const extraLength = view.getUint16(entry.offset + 28, true);
		const start = entry.offset + 30 + nameLength + extraLength;
		const payload = data.subarray(start, start + entry.size);
		if (entry.method === 0) files.set(entry.name, payload);
		else if (entry.method === 8) files.set(entry.name, await inflateRaw(payload));
		// 其它压缩方式（bzip2 等）Excel 不会产出，直接忽略
	}
	return files;
}

function decodeXml(value: string): string {
	return value
		.replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
		.replace(/&#(\d+);/g, (_m, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&amp;/g, '&');
}

function xmlText(value: Uint8Array | undefined): string {
	if (!value) return '';
	return new TextDecoder().decode(value).replace(/^\uFEFF/, '');
}

/** `<si>`/`<is>` 里可能有多段富文本，全部拼起来。 */
function collectText(xml: string): string {
	let text = '';
	for (const match of xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) text += decodeXml(match[1]);
	return text;
}

function readAttributes(source: string): Record<string, string> {
	const attrs: Record<string, string> = {};
	for (const match of source.matchAll(/([\w:]+)\s*=\s*"([^"]*)"/g)) attrs[match[1]] = decodeXml(match[2]);
	return attrs;
}

function parseSharedStrings(xml: string): string[] {
	const values: string[] = [];
	for (const match of xml.matchAll(/<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g)) {
		values.push(collectText(match[1]));
	}
	return values;
}

function parseWorksheet(xml: string, shared: string[]): string[][] {
	const rows: string[][] = [];
	for (const rowMatch of xml.matchAll(/<row([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
		const rowAttrs = readAttributes(rowMatch[1]);
		const rowIndex = (rowAttrs.r ? Number(rowAttrs.r) : rows.length + 1) - 1;
		const cells: string[] = [];
		const body = rowMatch[2] ?? '';
		let autoColumn = 0;
		for (const cellMatch of body.matchAll(/<c([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
			const attrs = readAttributes(cellMatch[1]);
			const index = attrs.r ? columnIndex(attrs.r) : autoColumn;
			autoColumn = index + 1;
			const inner = cellMatch[2] ?? '';
			const raw = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(inner);
			let value = '';
			if (attrs.t === 's') {
				value = raw ? (shared[Number(raw[1])] ?? '') : '';
			} else if (attrs.t === 'inlineStr') {
				value = collectText(inner);
			} else if (attrs.t === 'b') {
				value = raw?.[1] === '1' ? 'TRUE' : 'FALSE';
			} else if (raw) {
				value = decodeXml(raw[1]);
			}
			cells[index] = value;
		}
		rows[rowIndex] = Array.from({ length: cells.length }, (_item, index) => cells[index] ?? '');
	}
	return Array.from({ length: rows.length }, (_item, index) => rows[index] ?? []);
}

export type ParsedSheet = { name: string; rows: string[][] };

/**
 * 读回 xlsx：返回每张表的名字与二维文本（数字按原文保留，空格子为 `''`）。
 * 只读第一个工作表即可满足导入，但接口保持通用，便于以后复用。
 */
export async function parseXlsx(data: Uint8Array | ArrayBuffer): Promise<ParsedSheet[]> {
	const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
	const files = await readZip(bytes);

	const workbook = xmlText(files.get('xl/workbook.xml'));
	if (!workbook) throw new Error('不是有效的 xlsx 文件（缺少 xl/workbook.xml）');

	const rels = new Map<string, string>();
	for (const match of xmlText(files.get('xl/_rels/workbook.xml.rels')).matchAll(
		/<Relationship([^>]*?)\/>/g
	)) {
		const attrs = readAttributes(match[1]);
		if (attrs.Id && attrs.Target) {
			rels.set(attrs.Id, attrs.Target.replace(/^\/?xl\//, '').replace(/^\//, ''));
		}
	}

	const shared = parseSharedStrings(xmlText(files.get('xl/sharedStrings.xml')));

	const sheets: { name: string; path: string }[] = [];
	let fallbackIndex = 0;
	for (const match of workbook.matchAll(/<sheet([^>]*?)\/>/g)) {
		const attrs = readAttributes(match[1]);
		fallbackIndex += 1;
		const target = attrs['r:id'] ? rels.get(attrs['r:id']) : undefined;
		sheets.push({
			name: attrs.name ?? `Sheet${fallbackIndex}`,
			path: target ? `xl/${target}` : `xl/worksheets/sheet${fallbackIndex}.xml`,
		});
	}

	return sheets.map((sheet) => ({
		name: sheet.name,
		rows: parseWorksheet(xmlText(files.get(sheet.path)), shared),
	}));
}

/** 供路由设置下载头用：把表名 / 文件名里的非 ASCII 折成下划线，避免 header 编码问题。 */
export function asciiFileName(name: string): string {
	return name.replace(/[^\w.-]+/g, '-');
}

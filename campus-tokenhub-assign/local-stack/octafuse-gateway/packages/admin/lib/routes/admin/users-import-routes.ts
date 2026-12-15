/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-11.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 用户批量导入：模板下载、Excel 预览校验、执行导入、导入记录与结果下载。
 *
 * 链路（管理台实际走的顺序）：
 * 1. `GET  /import-template`  下载模板（RPM/TPM 预填门户默认值）；
 * 2. `POST /import/preview`   上传 xlsx → 解析 + 逐行校验，**不落库**，前端拿它渲染预览；
 * 3. `POST /import`           校验通过后执行；逐行结果写一条任务（`user_import_jobs`）；
 * 4. `GET  /import/jobs`      导入记录列表（分页）；
 * 5. `GET  /import/jobs/:id`  任务明细（错误行在前），用于页面预览；
 * 6. `GET  /import/jobs/:id/result` 结果 xlsx（错误在前，末列「结果」），可反复下载。
 *
 * 校验不通过**直接拦截**（3 返回 400，一行都不写）。只有校验通过后执行阶段才可能出现
 * 部分失败（并发抢账号、建部门唯一键冲突等），这类失败会进结果文件。
 *
 * 兼容：`POST /import` 仍接受老的 JSON `{ rows: [...] }` 形态（脚本/门户），
 * 走的是原有的逐行导入语义，不写导入任务记录。
 */
import type { Context, Hono } from 'hono';
import type { AdminEnv } from '@/lib/admin-env';
import { resolveAdminStorageContext } from '@/lib/storage-context';
import { readPortalQuotaDefaults } from '@/lib/portal-quota-defaults';
import { buildXlsx, parseXlsx, type ParsedSheet } from '@/lib/xlsx';
import { buildImportTemplateSheets, rowsFromSheet } from '@/lib/users-import';
import { MAX_IMPORT_ROWS, toPreviewRows, validateImportRows } from '@/lib/users-import-validate';
import { buildImportResultWorkbook, importResultFileFallback, importResultFileName } from '@/lib/users-import-result';
import { attachmentHeader } from '@/lib/content-disposition';
import {
	createImportJob,
	getImportJob,
	listImportJobs,
	sortResultRows,
	type ImportJobResultRow,
} from '@/lib/services/admin/import-jobs-store';
import { importLocalUsers, type LocalUserImportRow } from '@/lib/services/admin/local-users-service';
import { badRequest } from '@/lib/services/admin/errors';
import { departmentSql, readDepartmentRootAliases } from '@/lib/departments/store';
import { handleAdminRouteError } from './error-response';

/** 单个文件上限：500 行纯文本远小于这个数，超出基本是选错了文件。 */
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

const XLSX_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** 模板文件名：中文名给管理员看，ASCII 兜底给老浏览器 / 代理。 */
const TEMPLATE_FILE_NAME = '用户导入模板.xlsx';
const TEMPLATE_FILE_FALLBACK = 'tokenhub-users-import-template.xlsx';

/** 上传的 xlsx → 结构化行。解析失败一律 400：这是用户文件的问题，不是服务器故障。 */
async function readUploadedWorkbook(file: File): Promise<{ fileName: string; rows: ReturnType<typeof rowsFromSheet> }> {
	if (file.size === 0) throw badRequest('文件是空的');
	if (file.size > MAX_UPLOAD_BYTES) throw badRequest('文件超过 5 MB，请拆分后分批导入');
	if (!file.name.toLowerCase().endsWith('.xlsx')) {
		throw badRequest('只支持 .xlsx 文件：请用导入模板另存为 Excel 工作簿后再上传');
	}

	let sheet: ParsedSheet;
	try {
		const sheets = await parseXlsx(new Uint8Array(await file.arrayBuffer()));
		if (sheets.length === 0) throw new Error('文件里没有工作表');
		sheet = sheets[0];
	} catch (error) {
		throw badRequest(
			`读不出这个 Excel 文件：${error instanceof Error ? error.message : '格式不受支持'}`
		);
	}

	let rows: ReturnType<typeof rowsFromSheet>;
	try {
		rows = rowsFromSheet(sheet);
	} catch (error) {
		throw badRequest(error instanceof Error ? error.message : '表格格式不正确');
	}
	if (rows.length === 0) {
		throw badRequest('表格里没有可导入的行：请在 username（账号）列填写后重试');
	}
	if (rows.length > MAX_IMPORT_ROWS) {
		throw badRequest(`单次导入最多 ${MAX_IMPORT_ROWS} 行，当前 ${rows.length} 行，请拆分后分批导入`);
	}
	return { fileName: file.name, rows };
}

async function readFormFile(c: Context<AdminEnv>): Promise<File> {
	let form: FormData;
	try {
		form = await c.req.formData();
	} catch {
		throw badRequest('表单数据不完整：请重新选择文件后上传');
	}
	const file = form.get('file');
	if (!(file instanceof File)) throw badRequest('请选择要导入的 Excel 文件（.xlsx）');
	return file;
}

function isMultipart(c: Context<AdminEnv>): boolean {
	return (c.req.header('content-type') ?? '').includes('multipart/form-data');
}

/** 老 JSON 形态：不做静态校验、不记任务，行为与改造前一致。 */
async function readLegacyRows(c: Context<AdminEnv>): Promise<LocalUserImportRow[]> {
	let body: { rows?: LocalUserImportRow[] };
	try {
		body = (await c.req.json()) as { rows?: LocalUserImportRow[] };
	} catch {
		throw badRequest('Invalid JSON body');
	}
	return body.rows ?? [];
}

function actorOf(c: Context<AdminEnv>): { id: string; name: string | null } {
	const principal = c.get('principal');
	return {
		id: principal.id,
		name: principal.type === 'console' ? principal.username : null,
	};
}

/**
 * 学校根节点的别名（库里的根节点名 + 门户配置的学校名称）。
 * 导入行把学校节点写成路径第一级时按根处理，所以预览与执行都要用同一份别名。
 */
async function readRootAliases(c: Context<AdminEnv>): Promise<string[]> {
	try {
		return await readDepartmentRootAliases(departmentSql(c.get('repositories')));
	} catch {
		// 非 Postgres 部署没有部门树：别名留空，校验与导入照常进行
		return [];
	}
}

export function registerUserImportRoutes(app: Hono<AdminEnv>): void {
	/** 模板：表头 + 一行按门户默认值预填 RPM/TPM 的空账号行 + 一张「填写说明」。 */
	app.get('/import-template', async (c) => {
		try {
			const { client } = await resolveAdminStorageContext(c.env);
			const defaults = await readPortalQuotaDefaults(client);
			const bytes = buildXlsx(buildImportTemplateSheets(defaults));
			return new Response(bytes.buffer as ArrayBuffer, {
				status: 200,
				headers: {
					'content-type': XLSX_CONTENT_TYPE,
					'content-disposition': attachmentHeader(TEMPLATE_FILE_NAME, TEMPLATE_FILE_FALLBACK),
					'cache-control': 'no-store',
					'x-content-type-options': 'nosniff',
				},
			});
		} catch (error) {
			return handleAdminRouteError(c, error, 'Failed to build import template');
		}
	});

	/** 预览：只解析与校验，不写任何数据，不改任何部门。 */
	app.post('/import/preview', async (c) => {
		try {
			const file = await readFormFile(c);
			const { fileName, rows } = await readUploadedWorkbook(file);
			const { rows: validated, summary } = validateImportRows(rows, {
				rootAliases: await readRootAliases(c),
			});
			return c.json({
				success: true as const,
				fileName,
				summary,
				rows: toPreviewRows(validated),
			});
		} catch (error) {
			return handleAdminRouteError(c, error, 'Failed to preview import file');
		}
	});

	app.post('/import', async (c) => {
		try {
			if (!isMultipart(c)) {
				// 老调用方：保持逐行容错，不记任务
				const legacyRows = await readLegacyRows(c);
				if (legacyRows.length === 0) throw badRequest('rows is required');
				const results = await importLocalUsers(
					c.get('repositories'),
					legacyRows,
					c.get('principal').id
				);
				return c.json({ success: true as const, results });
			}

			const file = await readFormFile(c);
			const { fileName, rows } = await readUploadedWorkbook(file);
			const { rows: validated, summary } = validateImportRows(rows, {
				rootAliases: await readRootAliases(c),
			});
			if (summary.invalid > 0) {
				// 校验没过就整批拦截，一行都不写；前端在预览阶段已经能看到逐行原因
				throw badRequest(`有 ${summary.invalid} 行未通过校验，请修正后重新上传（共 ${summary.total} 行）`);
			}

			const serviceRows: LocalUserImportRow[] = validated.map((row) => ({
				row: row.row,
				username: row.normalizedUsername,
				name: row.name,
				email: row.email,
				department_path: row.department_path,
				initial_password: row.initial_password,
				rpm: row.rpm,
				tpm: row.tpm,
				user_type: row.user_type,
			}));
			const results = await importLocalUsers(
				c.get('repositories'),
				serviceRows,
				c.get('principal').id
			);

			const jobRows: ImportJobResultRow[] = results.map((result, index) => {
				const input = validated[index];
				return {
					row: result.row,
					username: result.username || input?.username || '',
					name: input?.name ?? '',
					email: input?.email ?? '',
					department_path: input?.department_path ?? '',
					rpm: input?.rpm ?? null,
					tpm: input?.tpm ?? null,
					user_type: input?.user_type,
					status: result.ok ? (result.status ?? 'created') : 'failed',
					error: result.ok ? null : (result.error ?? '导入失败'),
				};
			});

			const actor = actorOf(c);
			const job = await createImportJob(c.get('repositories'), {
				fileName,
				actorId: actor.id,
				actorName: actor.name,
				rows: jobRows,
			});

			return c.json({ success: true as const, job, results });
		} catch (error) {
			return handleAdminRouteError(c, error, 'Failed to import users');
		}
	});

	app.get('/import/jobs', async (c) => {
		try {
			const page = Math.max(1, parseInt(c.req.query('page') ?? '1', 10) || 1);
			const pageSize = Math.min(100, Math.max(1, parseInt(c.req.query('page_size') ?? '10', 10) || 10));
			const result = await listImportJobs(c.get('repositories'), { page, pageSize });
			return c.json({
				success: true as const,
				data: result.items,
				total: result.total,
				page,
				page_size: pageSize,
			});
		} catch (error) {
			return handleAdminRouteError(c, error, 'Failed to list import jobs');
		}
	});

	app.get('/import/jobs/:id', async (c) => {
		try {
			const job = await getImportJob(c.get('repositories'), c.req.param('id'));
			if (!job) throw badRequest('导入记录不存在');
			return c.json({ success: true as const, data: { ...job, rows: sortResultRows(job.rows) } });
		} catch (error) {
			return handleAdminRouteError(c, error, 'Failed to load import job');
		}
	});

	app.get('/import/jobs/:id/result', async (c) => {
		try {
			const job = await getImportJob(c.get('repositories'), c.req.param('id'));
			if (!job) throw badRequest('导入记录不存在');
			const bytes = buildImportResultWorkbook(job);
			return new Response(bytes.buffer as ArrayBuffer, {
				status: 200,
				headers: {
					'content-type': XLSX_CONTENT_TYPE,
					'content-disposition': attachmentHeader(
						importResultFileName(job),
						importResultFileFallback(job)
					),
					'cache-control': 'no-store',
					'x-content-type-options': 'nosniff',
				},
			});
		} catch (error) {
			return handleAdminRouteError(c, error, 'Failed to build import result');
		}
	});
}

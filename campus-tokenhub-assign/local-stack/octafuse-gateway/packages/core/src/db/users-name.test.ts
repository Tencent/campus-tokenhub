/**
 * 用户姓名 / 关键字过滤的纯逻辑测试。
 *
 * 这一层不碰数据库：`escapeLike` 与 `sanitizeUserName` 是纯函数，
 * `buildUsersKeywordWhere` 只返回 drizzle 条件表达式，用 `queryChunks`
 * 断言姓名与邮箱被包成 **OR**（而不是 AND）——AND 会让"按中文名搜纯 ID 邮箱用户"永远返回空。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { escapeLike, sanitizeUserName } from '../lib/user-name';
import { buildUsersKeywordWhere, buildUsersListConditions } from './postgres/users.impl';

describe('escapeLike', () => {
	it('转义百分号与下划线，避免整表命中', () => {
		assert.equal(escapeLike('50%'), '50\\%');
		assert.equal(escapeLike('a_b'), 'a\\_b');
	});

	it('转义反斜杠本身，避免二次转义', () => {
		assert.equal(escapeLike('c\\d'), 'c\\\\d');
	});

	it('普通中文与数字原样返回', () => {
		assert.equal(escapeLike('张亮'), '张亮');
		assert.equal(escapeLike('100094-17908'), '100094-17908');
	});
});

describe('sanitizeUserName', () => {
	it('去掉首尾空白并保留内部空格', () => {
		assert.equal(sanitizeUserName('  张 亮  '), '张 亮');
	});

	it('保留冒号等内部字符，不做邮箱式替换', () => {
		assert.equal(sanitizeUserName('张:亮'), '张:亮');
	});

	it('去掉控制字符并截断到 64 字符', () => {
		assert.equal(sanitizeUserName('张\u0000亮'), '张亮');
		const long = '张'.repeat(80);
		assert.equal(sanitizeUserName(long)?.length, 64);
	});

	it('空值、纯标点、等于外部 ID 时视为无姓名', () => {
		assert.equal(sanitizeUserName(''), null);
		assert.equal(sanitizeUserName('   '), null);
		assert.equal(sanitizeUserName(null), null);
		assert.equal(sanitizeUserName(undefined), null);
		assert.equal(sanitizeUserName('100051:1013041', '100051:1013041'), null);
		assert.equal(sanitizeUserName('100051-1013041', '100051-1013041'), null);
		assert.equal(sanitizeUserName('--- ::: ___'), null);
	});

	it('带中文的名字即使含数字也保留', () => {
		assert.equal(sanitizeUserName('张亮2'), '张亮2');
	});
});

describe('buildUsersKeywordWhere', () => {
	/** 把 drizzle 条件表达式里的字面量片段拼成文本（节点结构：StringChunk / SQL.queryChunks / 列引用） */
	const render = (keyword: string): string => {
		const out: string[] = [];
		const walk = (node: unknown): void => {
			if (node == null) return;
			const n = node as {
				queryChunks?: unknown[];
				value?: unknown;
				name?: string;
				constructor?: { name?: string };
			};
			if (Array.isArray(n.queryChunks)) {
				n.queryChunks.forEach(walk);
				return;
			}
			if (n.constructor?.name === 'StringChunk' && Array.isArray(n.value)) {
				out.push(n.value.join(''));
				return;
			}
			if (n.name) out.push(String(n.name));
		};
		walk(buildUsersKeywordWhere(keyword));
		return out.join('');
	};

	it('姓名与邮箱被包成 OR，而不是两个独立 AND 条件', () => {
		const text = render('张亮');
		assert.match(text, / or /i, `期望 OR 组合，实际：${text}`);
		assert.match(text, /email/i, `期望条件包含 email 列，实际：${text}`);
		assert.match(text, /name/i, `期望条件包含 name 列，实际：${text}`);
	});

	it('不出现 AND 连接（否则按姓名搜纯 ID 邮箱用户必然为空）', () => {
		assert.doesNotMatch(render('张亮'), / and /i);
	});
});

describe('buildUsersListConditions', () => {
	const text = (condition: unknown): string => {
		const out: string[] = [];
		const walk = (node: unknown): void => {
			if (node == null) return;
			const n = node as { queryChunks?: unknown[]; value?: unknown; name?: string; constructor?: { name?: string } };
			if (Array.isArray(n.queryChunks)) {
				n.queryChunks.forEach(walk);
				return;
			}
			if (n.constructor?.name === 'StringChunk' && Array.isArray(n.value)) {
				out.push(n.value.join(''));
				return;
			}
			if (n.name) out.push(String(n.name));
		};
		walk(condition);
		return out.join('');
	};

	it('`q` 与 `email` 产出同一条条件（同义别名）', () => {
		const byQ = buildUsersListConditions({ q: '张亮' });
		const byEmail = buildUsersListConditions({ email: '张亮' });
		assert.equal(byQ.length, 1);
		assert.equal(byEmail.length, 1);
		assert.equal(text(byQ[0]), text(byEmail[0]));
	});

	it('关键字只生成一条条件（不是姓名、邮箱各一条被 AND 拼起来）', () => {
		assert.equal(buildUsersListConditions({ q: '张亮', email: '张亮' }).length, 1);
	});

	it('空关键字不生成条件', () => {
		assert.equal(buildUsersListConditions({ q: '   ' }).length, 0);
		assert.equal(buildUsersListConditions({}).length, 0);
	});

	it('关键字与其他过滤条件叠加时互不影响', () => {
		const conditions = buildUsersListConditions({ q: '张亮', status: 'active' });
		assert.equal(conditions.length, 2);
		assert.match(text(conditions[0]!), / or /i);
	});
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildUserAnalyticsSql } from './postgres/admin-analytics.impl';

describe('按用户聚合 SQL：姓名', () => {
	it('SELECT 里带 user_name 且取 MAX(u.name)', () => {
		const sql = buildUserAnalyticsSql(false);
		assert.match(sql, /MAX\(u\.name\) as user_name/);
	});

	it('按 user_id 关联 users（改邮箱不会丢历史归属）', () => {
		assert.match(buildUserAnalyticsSql(false), /LEFT JOIN users u ON u\.id = rl\.user_id/);
	});

	it('带关键字时过滤是「姓名 OR 邮箱」且显式 ESCAPE', () => {
		const sql = buildUserAnalyticsSql(true);
		// PG 的 ESCAPE 必须是单个字符：`ESCAPE '\'`
		assert.match(sql, /rl\.user_email LIKE \$3 ESCAPE '\\'/);
		assert.match(sql, /OR u\.name LIKE \$3 ESCAPE '\\'/);
	});

	it('不带关键字时不出现 $3 绑定', () => {
		assert.doesNotMatch(buildUserAnalyticsSql(false), /\$3/);
	});
});

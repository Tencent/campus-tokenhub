import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
// @ts-expect-error 脚本是 .mjs，没有类型声明
import { deriveNameFromEmail, parseCsv } from '../backfill-user-name.mjs';

describe('deriveNameFromEmail', () => {
	it('从旧格式占位邮箱切出姓名', () => {
		assert.equal(deriveNameFromEmail('刘海龙.100051-1013041@school.local'), '刘海龙');
		assert.equal(deriveNameFromEmail('王小明.1-2@school.local'), '王小明');
	});

	it('纯 ID 占位邮箱没有姓名', () => {
		assert.equal(deriveNameFromEmail('100051-1013041@school.local'), null);
		assert.equal(deriveNameFromEmail('100094:17908@school.local'), null);
	});

	it('真实邮箱不被当成姓名来源', () => {
		assert.equal(deriveNameFromEmail('li.hua.2018-2022@corp.com'), null);
		assert.equal(deriveNameFromEmail('zhangsan@x.edu.cn'), null);
	});

	it('姓名段为空时返回 null', () => {
		assert.equal(deriveNameFromEmail('.100-200@school.local'), null);
	});
});

describe('parseCsv', () => {
	it('跳过表头与空行', () => {
		const map = parseCsv('external_user_id,name\n100051:1,张亮\n\n');
		assert.equal(map.get('100051:1'), '张亮');
		assert.equal(map.size, 1);
	});

	it('姓名里含逗号时只按第一个逗号切', () => {
		const map = parseCsv('100051:2,"张,亮"');
		assert.equal(map.get('100051:2'), '张,亮');
	});
});

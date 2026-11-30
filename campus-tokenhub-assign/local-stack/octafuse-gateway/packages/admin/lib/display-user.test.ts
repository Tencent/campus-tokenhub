import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { displayUserName } from './display-user';

describe('displayUserName', () => {
	it('姓名优先', () => {
		assert.equal(displayUserName({ name: '张亮', email: 'zhang@x.cn', id: 'u1' }), '张亮');
	});

	it('姓名为空或空白时回退邮箱', () => {
		assert.equal(displayUserName({ name: null, email: 'zhang@x.cn', id: 'u1' }), 'zhang@x.cn');
		assert.equal(displayUserName({ name: '  ', email: 'zhang@x.cn', id: 'u1' }), 'zhang@x.cn');
	});

	it('姓名与邮箱都空时回退 ID', () => {
		assert.equal(displayUserName({ name: null, email: null, id: 'u1' }), 'u1');
		assert.equal(displayUserName({ name: '', email: '', id: '' }), '');
	});

	it('两侧空白被去掉', () => {
		assert.equal(displayUserName({ name: ' 张亮 ', email: null }), '张亮');
	});
});

import { describe, expect, it } from 'vitest';
import { displayUserName } from '@/lib/portal/display-user';

describe('门户用户展示口径', () => {
  it('有姓名时用姓名', () => {
    expect(displayUserName({ name: '张亮', sub: '100051:10131002' })).toBe('张亮');
  });

  it('姓名为空时回退工号', () => {
    expect(displayUserName({ name: '', sub: '100051:10131002' })).toBe('100051:10131002');
    expect(displayUserName({ name: '   ', sub: '100051:10131002' })).toBe('100051:10131002');
  });

  it('姓名两侧空白被去掉', () => {
    expect(displayUserName({ name: ' 张亮 ', sub: 'x' })).toBe('张亮');
  });

  it('两者都空时返回空串（由调用方决定占位文案）', () => {
    expect(displayUserName({ name: null, sub: null })).toBe('');
  });
});

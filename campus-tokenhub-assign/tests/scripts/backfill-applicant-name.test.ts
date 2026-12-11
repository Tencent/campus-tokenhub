import { describe, expect, it } from 'vitest';
// @ts-expect-error 脚本是 .mjs，没有类型声明
import { pickUpdates } from '../../scripts/backfill-applicant-name.mjs';

const names = new Map([
  ['100051:1', '张亮'],
  ['100051:2', '李四'],
]);

describe('申请单姓名回填决策', () => {
  it('姓名为空 / 空串 / 等于 sub 时回填', () => {
    const { updates } = pickUpdates(
      [
        { id: 'a', applicant_sub: '100051:1', applicant_name: null },
        { id: 'b', applicant_sub: '100051:1', applicant_name: '' },
        { id: 'c', applicant_sub: '100051:1', applicant_name: '100051:1' },
      ],
      names
    );
    expect(updates).toEqual([
      { id: 'a', name: '张亮' },
      { id: 'b', name: '张亮' },
      { id: 'c', name: '张亮' },
    ]);
  });

  it('已有有效姓名不被覆盖', () => {
    const { updates, skipped } = pickUpdates(
      [{ id: 'a', applicant_sub: '100051:1', applicant_name: '张亮' }],
      names
    );
    expect(updates).toEqual([]);
    expect(skipped).toBe(1);
  });

  it('共享库没有该 sub 的姓名时跳过', () => {
    const { updates, skipped } = pickUpdates(
      [{ id: 'a', applicant_sub: '999:9', applicant_name: '999:9' }],
      names
    );
    expect(updates).toEqual([]);
    expect(skipped).toBe(1);
  });

  it('重复执行无额外写入（第二次全部跳过）', () => {
    const rows = [{ id: 'a', applicant_sub: '100051:2', applicant_name: '100051:2' }];
    const first = pickUpdates(rows, names);
    expect(first.updates).toHaveLength(1);
    const second = pickUpdates([{ ...rows[0], applicant_name: '李四' }], names);
    expect(second.updates).toEqual([]);
  });
});

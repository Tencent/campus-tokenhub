import { describe, expect, it } from 'vitest';
import { matchUserType } from '@/lib/auth/user-type';

const auth = { teacherRoles: ['Teacher', '1'], studentRoles: ['学生', '2'] };

describe('登录身份映射', () => {
  it('兼容大小写、数字和多个角色，冲突时学生优先', () => {
    expect(matchUserType([' TEACHER '], auth)).toBe('teacher');
    expect(matchUserType(['1'], auth)).toBe('teacher');
    expect(matchUserType(['1', '学生'], auth)).toBe('student');
    expect(matchUserType(['2', 'teacher'], auth)).toBe('student');
  });
  it('不匹配时不写入身份，交给网关区分新老账号', () => {
    expect(matchUserType(undefined, auth)).toBeUndefined();
    expect(matchUserType(['unknown'], auth)).toBeUndefined();
    expect(matchUserType(['teacher'], {})).toBeUndefined();
  });
});

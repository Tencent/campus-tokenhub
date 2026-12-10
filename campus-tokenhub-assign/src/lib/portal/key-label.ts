/**
 * 密钥在页面上的展示名。
 *
 * 门户自动创建的密钥名是 `student-<账号>`（如 `student-100051:1024850`），
 * 这是给网关做归属用的内部串，直接展示会让用户在「我的算力」与「数据看板」之间对不上号。
 * 这类名字一律换成脱敏 Key；用户自己命名的密钥则优先显示名字。
 */

/** 空名或 `student-…` 都视为内部名 */
export function isInternalKeyName(name: string | null | undefined): boolean {
  const text = (name ?? '').trim();
  return text.length === 0 || /^student[-_:]/i.test(text);
}

export function keyDisplayName(input: {
  name?: string | null;
  key?: string | null;
  id: string;
}): string {
  const masked = input.key?.trim() ?? '';
  const name = input.name?.trim() ?? '';
  if (masked && isInternalKeyName(name)) return masked;
  return name || masked || input.id;
}

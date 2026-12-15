export function matchUserType(roles: readonly string[] | undefined, auth: {
  teacherRoles?: readonly string[];
  studentRoles?: readonly string[];
}) {
  const values = new Set(roles?.map(role => role.trim().toLowerCase()).filter(Boolean));
  const matches = (role: string) => values.has(role.trim().toLowerCase());
  if (auth.studentRoles?.some(matches)) return 'student';
  if (auth.teacherRoles?.some(matches)) return 'teacher';
  return undefined;
}

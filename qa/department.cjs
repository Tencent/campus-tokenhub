const fs = require("fs"),
  cp = require("child_process"),
  path = require("path");
const cwd = path.resolve(
  "campus-tokenhub-assign/local-stack/octafuse-gateway/packages/admin"
);
const source = fs.readFileSync(
  path.join(cwd, "dept-usage-selftest.ts"),
  "utf8"
);
const marker = "const passed = checks.filter";
if (!source.includes(marker)) throw Error("selftest changed");
const extra = `
 await sql.unsafe("UPDATE user_departments SET department_id='c12' WHERE user_id='u_se'");
 await aggregateDepartmentUsageDay(repositories,'2026-12-10',fullNow);
 const range={startDay:'2026-12-09',endDay:'2026-12-10'};
 const moved=await getDepartmentAnalytics(repositories,range);
 const distinct=await sql.unsafe("SELECT count(distinct user_id)::int AS n FROM department_usage_daily_users WHERE day<='2026-12-10' and department_id NOT IN ('c99','__unassigned__')");
 const actual=moved.rows.find(r=>r.id==='root').subtree.activeUsers;
 check('调动后的全校人数',actual===distinct[0].n,'实际 '+actual+' 预期 '+distinct[0].n);
 await sql.unsafe("UPDATE departments SET parent_id='c1' WHERE parent_id='c11'");
 await sql.unsafe("DELETE FROM user_departments WHERE department_id='c11'");
 await sql.unsafe("DELETE FROM departments WHERE id='c11'");
 const removed=await getDepartmentAnalytics(repositories,range);
 const gone=removed.deleted.find(r=>r.id==='c11').metrics.activeUsers;
 check('撤销部门后多日活跃人数',gone===2,'实际 '+gone+' 预期 2');
 `;
const r = cp.spawnSync(
  process.execPath,
  [
    "--env-file=../../../../.env.dual",
    "../../node_modules/tsx/dist/cli.mjs",
    "-e",
    source.replace(marker, extra + marker),
  ],
  { cwd, encoding: "utf8", timeout: 30000 }
);
if (!r.stdout.includes("用例")) throw Error("自测未返回汇总");
fs.writeFileSync("qa/department.txt", r.stdout);
console.log(r.stdout.split("\n").filter((s) => /FAIL|用例/.test(s)));
process.exitCode = r.status;

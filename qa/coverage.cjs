const fs = require("fs");
const rows = ["模块,文件,行号,列号,分支类型,序号,命中次数"],
  summary = {};
for (const [k, moduleName] of [
  ["p", "门户"],
  ["g", "网关"],
]) {
  const dir = `/tmp/cth1215-${k}cov/`;
  summary[moduleName] = require(dir + "coverage-summary.json").total;
  for (const f of Object.values(require(dir + "coverage-final.json"))) {
    for (const [id, branch] of Object.entries(f.branchMap))
      f.b[id].forEach((count, i) => {
        const pos = branch.locations?.[i]?.start?.line
          ? branch.locations[i].start
          : branch.loc?.start;
        rows.push(
          [
            moduleName,
            f.path.replace(process.cwd() + "/", ""),
            pos?.line || branch.line,
            pos?.column,
            branch.type,
            i,
            count,
          ].join(",")
        );
      });
  }
}
fs.writeFileSync("qa/coverage.csv", "\ufeff" + rows.join("\n"));
fs.writeFileSync("qa/coverage.json", JSON.stringify(summary, null, 2));

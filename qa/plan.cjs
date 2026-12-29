const fs = require("fs"),
  ts = require("../campus-tokenhub-assign/node_modules/typescript"),
  { execSync } = require("child_process");
const rows = {},
  pages = [];
function add(k, ...values) {
  const a = (rows[k] ??= []);
  a.push([k + "-" + String(a.length + 1).padStart(4, "0"), ...values]);
}
const root = "campus-tokenhub-assign/",
  gw = "local-stack/octafuse-gateway/packages/";
for (const path of execSync(
  "rg --files campus-tokenhub-assign packages e2e | sort",
  { encoding: "utf8" }
)
  .trim()
  .split("\n")) {
  const f = path.replace(root, "");
  if (!/\.(tsx?|mjs)$/.test(f) || /\.d\.ts$|fixture|generated/.test(f))
    continue;
  const text = fs.readFileSync(path, "utf8"),
    admin = f.startsWith(gw + "admin/"),
    app =
      f.startsWith("src/") ||
      admin ||
      f.startsWith("packages/") ||
      ["proxy", "core", "tool-engines"].some((x) =>
        f.startsWith(gw + x + "/src/")
      );
  if (/\.test\.|^tests\/|^e2e\//.test(f)) {
    for (const m of text.matchAll(
      /(?:\b(?:it|test)(?:\.skip)?\(\s*|\bid: ['"][ARWQ]\d+['"],\s*name:\s*)['"`]([^'"`\n]{2,130})/g
    ))
      add(
        "SPEC",
        f + ":" + text.slice(0, m.index).split("\n").length,
        m[1],
        "运行对应测试并核对断言",
        "使用套件清理钩子"
      );
    continue;
  }
  if (!app) continue;
  const url =
    "/tokenhub/" +
    (admin ? "admin" : "portal") +
    f
      .replace(/^.*?\/app/, "")
      .replace("/(portal)", "")
      .replace(/\/(page.tsx|route.ts)$/, "");
  if (f.endsWith("/page.tsx")) {
    pages.push(url);
    for (const role of ["访客", "普通用户", "管理员"])
      add(
        "PAGE",
        f,
        role,
        url,
        "直接访问、刷新、返回；核对最终路径、正文和失败请求",
        role === "访客"
          ? "保护页转登录，登录页可达"
          : "有权限显示业务内容；无权限拒绝或重定向；不得白屏或 5xx",
        "关闭上下文"
      );
  }
  const tree = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true),
    short = (n) => n?.getText(tree).replace(/\s+/g, " ").slice(0, 120) || "";
  function visit(n) {
    const ref =
      f + ":" + (tree.getLineAndCharacterOfPosition(n.getStart(tree)).line + 1);
    if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
      const tag = short(n.tagName),
        attrs = Object.fromEntries(
          n.attributes.properties.map((p) => [
            short(p.name),
            short(p.initializer),
          ])
        );
      if (
        /button|trigger|menuitem|switch|checkbox|^a$|link$|^select$|^summary$/i.test(
          tag
        ) ||
        "onClick" in attrs ||
        attrs.role === '"button"'
      ) {
        const name =
          attrs["aria-label"] ||
          attrs.title ||
          n.parent.children?.map(short).join("").slice(0, 68) ||
          attrs.href ||
          attrs.onClick ||
          tag;
        const expected = /删除|移除|撤销|吊销/.test(name)
          ? "取消保留；确认后列表消失，刷新不恢复"
          : /复制/.test(name)
          ? "剪贴板匹配目标，失败可重试"
          : /保存|创建|提交|添加/.test(name)
          ? "非法值拒绝；合法值只写一次；刷新一致"
          : attrs.href
          ? "目标路径和权限正确"
          : "核对处理函数对应状态、弹层或请求；禁用时无副作用";
        add(
          "UI",
          ref,
          tag,
          name,
          attrs.onClick ||
            attrs.href ||
            attrs.onChange ||
            attrs.type ||
            "父组件回调",
          "进入所属页面或弹窗；准备可用和禁用态；点击、取消、重试",
          expected,
          "还原测试记录并关闭弹窗"
        );
      }
    }
    if (
      f.endsWith("/route.ts") &&
      n.name &&
      /^(GET|POST|PUT|PATCH|DELETE)$/.test(short(n.name))
    )
      for (const input of [
        "无会话",
        "有权限合法数据",
        "缺字段或类型错误",
        "重复提交或资源不存在",
      ])
        add(
          "API",
          ref,
          short(n.name),
          url,
          input,
          "发请求并读回，比较操作前后记录",
          "按路由权限和参数契约返回；拒绝不落库；禁止 5xx",
          "还原数据"
        );
    const expr = ts.isIfStatement(n)
      ? n.expression
      : ts.isConditionalExpression(n)
      ? n.condition
      : ts.isBinaryExpression(n) &&
        ["&&", "||", "??"].includes(short(n.operatorToken))
      ? n.left
      : ts.isCaseClause(n)
      ? n.expression
      : null;
    if (expr)
      add(
        "BR",
        ref,
        ts.SyntaxKind[n.kind],
        short(expr),
        "分别触发命中与未命中；空值合并用 null 和有效值",
        "核对返回值、异常和写入副作用，记录覆盖计数",
        "重置夹具"
      );
    ts.forEachChild(n, visit);
  }
  visit(tree);
}
for (const [k, a] of Object.entries(rows)) {
  const headers = {
    UI: "编号 位置 控件 标签 处理器 步骤 预期 清理",
    BR: "编号 位置 语法 条件 步骤 预期 清理",
    API: "编号 位置 方法 路径 输入 步骤 预期 清理",
    PAGE: "编号 位置 角色 路径 步骤 预期 清理",
    SPEC: "编号 位置 场景 步骤 清理",
  }[k].split(" ");
  fs.writeFileSync(
    `qa/${k}.csv`,
    "\ufeff" +
      [headers, ...a]
        .map((r) =>
          r
            .map(
              (x) =>
                '"' +
                String(x)
                  .replace(/^[=+@-]/, "'$&")
                  .replaceAll('"', '""') +
                '"'
            )
            .join(",")
        )
        .join("\n")
  );
  console.log(k, a.length);
}
fs.writeFileSync("qa/pages.json", JSON.stringify(pages, null, 2));

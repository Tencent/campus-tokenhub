const fs = require("fs");
const read = (k) =>
  fs.readFileSync(`qa/${k}.jsonl`, "utf8").trim().split("\n").map(JSON.parse);
const pages = require("./pages.json"),
  scan = read("scan"),
  api = read("api");
const runs = ["desktop", "mobile", "retry"].map((k) =>
  [
    ...read(k).filter((x) => x.url.startsWith("/tokenhub/admin")),
    ...(k === "retry" ? [] : read(k === "desktop" ? "portal" : "portalmobile")),
  ].map((x) => ({ ...x, run: k }))
);
const all = runs.flat().filter((x) => x.control),
  clicked = all.filter((x) => x.result === "clicked");
const controls = Object.values(
  Object.groupBy(all, (x) => x.url + "|" + x.control)
);
const missed = controls.filter(
  (group) => !group.some((x) => x.result === "clicked")
);
const count = (arr, fn) => arr.filter(fn).length;
const csv = (name, data) =>
  fs.writeFileSync(
    "qa/" + name + ".csv",
    "\ufeff" + data.map((r) => r.join(",")).join("\n")
  );
csv("未点击", [
  ["页面", "控件标识", "标签或区域", "层级", "运行", "原因"],
  ...missed.map((g) => [
    g[0].url,
    g[0].control,
    g[0].label,
    g[0].level,
    g.map((x) => x.run).join("|"),
    g.map((x) => x.result).join("|"),
  ]),
]);
csv("页面实测", [
  [
    "页面",
    "访客最终状态",
    "普通用户最终状态",
    "管理员最终状态",
    "桌面点击",
    "手机点击",
    "重试点击",
    "未点到",
    "点击后拦截写入次数",
  ],
  ...pages.map((url) => [
    url,
    ...["guest", "user", "admin"].map((role) => {
      const r = scan.find((x) => x.role === role && x.url === url);
      return r?.status + " " + r?.final;
    }),
    ...runs.map((a) =>
      count(a, (x) => x.url === url && x.result === "clicked")
    ),
    count(missed, (g) => g[0].url === url),
    clicked.filter((x) => x.url === url).reduce((a, x) => a + x.intercepted, 0),
  ]),
]);
const rows = read("flows").map((x) => [
  x.role,
  x.suite,
  ...["✅", "❌", "⚠"].map((y) => count(x.results, (r) => r[1] === y)),
  x.results
    .filter((r) => r[1] === "❌")
    .map((r) => r[0])
    .join("、") || "无",
]);
const summary = `# 本地验收结果 · 2026-12-15

**未达到全按钮、全分支验收条件。** 基线见 [用例](用例.md)。本次复用 8088 的开发服务；不等同于新镜像部署。账号由仓库 E2E 会话格式生成，不覆盖真实 SSO 登录。浏览器使用 Chromium，手机为 390px 窄视口模拟。

## 已确认问题

1. 部门统计：同一人跨日转部门后，根部门显示 9 而非 8；撤销部门后，多日活跃人数显示 3 而非 2。见 [专项结果](department.txt)，执行 node qa/department.cjs 可复测。对应 department-analytics-service.ts:153、166。
2. 体验页：390px 内容宽 1138，768px 内容宽 1370，1440px 正常。检查 PlaygroundClient.tsx:416 的网格最小列宽及子项。见 [尺寸](layout.jsonl) 和 [截图](playground.png)。
3. 门户单测 1531 通过、7 失败、7 跳过：认证字段、local 协议与文案。网关及关键写入 2984 通过、2 失败：迁移漏登记 department_usage_daily_users；model_ids 非法项过滤为空后会变成不限模型。Nginx 14 通过。
4. 额度 Q6 将次年 1 月 15 日按当前年份拼接（e2e/quota-reset.mjs:337）；普通及访客部分用例缺权限前置。成员申请未配置，W10 收到 503。不同于产品断言失败。

## 实测范围

- 三角色 ${scan.length} 次页面访问，${count(
  scan,
  (x) => x.status === 200
)} 次最终 HTTP 200（含跳转和拒绝页）。访客设置页曾 504，后续三次直接请求均 307 跳转登录。开发服务曾出现 502，已恢复并重跑。未逐页验证所有刷新和返回。
- 三轮成功发出 ${
  clicked.length
} 次浏览器点击。按页面、区域、标签及同名顺序估算 ${
  controls.length
} 个运行时标识，其中 ${controls.length - missed.length} 个点过，${
  missed.length
} 个未点到。动态变化可使同一按钮出现多次，或不同状态共用标识，不能与 980 个源码定义一一对应。弹层最多两层，普通链接、禁用态、隐藏态和依赖数据的深层流程未全部覆盖。浏览器遍历拦截非 GET 写入；无业务断言的点击不算通过。
- [逐页结果](页面实测.csv) · [剩余控件](未点击.csv) · [桌面](desktop.jsonl) · [手机](mobile.jsonl) · [补测](retry.jsonl)
- 接口矩阵 ${api.length} 项，${count(api, (x) => x.status)} 项收到响应，${count(
  api,
  (x) => x.blocked
)} 项需要专用数据或另由业务套件覆盖。API-0191 空设置更新一度 504，独立复测状态 ${read(
  "settings"
)
  .map((x) => x.status)
  .join(
    "、"
  )}。HTTP 状态不能替代断言。网关动态分发路由没有逐一展开。见 [接口记录](api.jsonl)。
- 门户 Vitest src 分支 4235/8767，48.30%；网关 c8 packages 下 src 及 admin/lib 分支 15761/20830，75.66%。两者插桩范围和算法不同，不含浏览器点击；[分支记录](coverage.csv) 按最后一列 0 筛选未命中。BR.csv 为条件位置索引，不等于插桩分母。

## 业务断言

开发环境通过 127.0.0.1 访问时，门户搜索与密钥弹窗两次无响应，观察到 HMR WebSocket 错误及 React 未接管；通过 localhost 重跑成功。统计只采用 localhost 的门户点击和原管理台记录。详见 [门户桌面](portal.jsonl)、[门户手机](portalmobile.jsonl)。

浏览器专项通过：[模型搜索、清空筛选、列表及卡片切换、按厂商打开详情并返回](actions.jsonl)；[临时用户创建、取消、吊销及刷新核验](keys.jsonl)。这些流程单独计证，不重复计入遍历点击。

|身份|套件|通过|失败|跳过|失败编号|
|---|---|---:|---:|---:|---|
${rows.map((r) => "|" + r.join("|") + "|").join("\n")}

未对接真实外部登录、腾讯云开户、实际供应商推理和扣费。未测试生产清库。记录不代表所有逻辑分支通过。
`;
fs.writeFileSync("qa/测试报告.md", summary);
console.log({
  clicked: clicked.length,
  controls: controls.length,
  missed: missed.length,
});

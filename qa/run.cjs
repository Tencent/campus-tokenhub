const { chromium } = require("playwright"),
  fs = require("fs"),
  cp = require("child_process"),
  crypto = require("crypto");
const env = process.env,
  base = "http://localhost:8088",
  pages = require("./pages.json"),
  mode = process.argv[2] || "scan";
const file = `qa/${mode}.jsonl`;
if(require.main===module) fs.writeFileSync(file, "");
const record = (data) => fs.appendFileSync(file, JSON.stringify(data) + "\n");
const pg = (sql) =>
  cp
    .execFileSync(
      "docker",
      [
        "exec",
        "-i",
        "campus-tokenhub-both-postgres",
        "sh",
        "-c",
        'psql -X -v ON_ERROR_STOP=1 -Atq -U "$POSTGRES_USER" -d "$POSTGRES_DB"',
      ],
      { input: sql, encoding: "utf8" }
    )
    .trim();
async function api(method, path, data) {
  const r = await fetch(base + "/tokenhub/admin/api/admin/users" + path, {
    method,
    headers: {
      authorization: "Bearer " + env.OCTAFUSE_ADMIN_API_KEY,
      "content-type": "application/json",
    },
    body: JSON.stringify(data),
  });
  if (!r.ok) throw Error(method + " user " + r.status);
  return (await r.json()).data;
}
const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
async function main() {
  const browser = await chromium.launch({
      executablePath:
        env.QA_CHROME ||
        fs.globSync(
          env.HOME +
            "/Library/Caches/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-*/chrome-headless-shell"
        )[0],
    }),
    ids = [],
    subs = [],
    tokens = {},
    seed = crypto.randomInt(1000000000000, 9999999999999);
  try {
    for (const role of ["admin", "user"]) {
      const sub = `100051:${seed}${ids.length}`,
        email = `qa-${seed}-${role}@school.local`,
        admin = role === "admin";
      const { id } = await api("POST", "", {
        email,
        name: "QA " + role,
        budget_max: 10,
        budget_base: 10,
        budget_period: "monthly",
        external_system: "campus-tokenhub",
        external_user_id: sub,
      });
      ids.push(id);
      if (admin) {
        pg(`insert into portal.admins(sub) values ('${sub}')`);
        subs.push(sub);
      }
      const now = Math.floor(Date.now() / 1000),
        body =
          enc({ alg: "HS256" }) +
          "." +
          enc({
            purpose: "portal-session",
            sub,
            email,
            name: "QA " + role,
            school_name: "QA",
            octafuse_user_id: id,
            iat: now,
            exp: now + 3600,
            admin,
          });
      tokens[role] =
        body +
        "." +
        crypto
          .createHmac("sha256", env.SESSION_SECRET)
          .update(body)
          .digest("base64url");
    }
    if (mode === "settings") {
      for (let i = 0; i < 3; i++) {
        const r = await fetch(base + "/tokenhub/portal/api/portal/settings", {
          method: "PUT",
          headers: {
            origin: base,
            "content-type": "application/json",
            cookie: "portal_session=" + tokens.admin,
          },
          body: "{}",
          redirect: "manual",
        });
        record({ id: "API-0191", status: r.status });
        await r.body?.cancel();
      }
      return;
    }
    if (mode === "api") {
      for (const line of fs
        .readFileSync("qa/API.csv", "utf8")
        .split("\n")
        .slice(1)
        .sort(
          (a, b) =>
            Number(a.includes("/logout")) - Number(b.includes("/logout"))
        )) {
        const [id, ref, method, path, input] = line.slice(1, -1).split('","');
        const n = (Number(id.split("-")[1]) - 1) % 4;
        const url = path
          .replace("[...path]", "users")
          .replace("[id]", "qa-not-found");
        if (
          /probe|setup\/apply|auth\/login|auth\/callback|wecom|\/members.*contact/.test(
            url
          ) ||
          (path.includes("[...path]") && method !== "GET") ||
          (n === 1 && (method !== "GET" || path.includes("[id]"))) ||
          (n === 3 && !path.includes("[id]")) ||
          (n === 2 && method === "GET")
        ) {
          record({ id, path, input, blocked: "specific fixture required" });
          continue;
        }
        const r = await fetch(base + url, {
          method,
          headers: {
            origin: base,
            "content-type": "application/json",
            cookie: n ? "portal_session=" + tokens.admin : "",
          },
          body: method === "GET" ? undefined : "{}",
          redirect: "manual",
          signal: AbortSignal.timeout(12000),
        }).catch(() => null);
        record({ id, path, input, method, status: r?.status || 0 });
        await r?.body?.cancel();
      }
      return;
    }
    if (mode === "flows") {
      for (const [role, suite] of [
        ["admin", "readonly"],
        ["admin", "write"],
        ["user", "quota-reset"],
        ["user", "readonly"],
        ["guest", "readonly"],
      ]) {
        const out = cp.spawnSync(
          "node",
          [`e2e/${suite}.mjs`, "--origin", base, "--with-member-application"],
          {
            encoding: "utf8",
            env: {
              ...env,
              E2E_SESSION_COOKIE: tokens[role]
                ? "portal_session=" + tokens[role]
                : "",
              E2E_ADMIN_API_KEY: env.OCTAFUSE_ADMIN_API_KEY,
            },
          }
        );
        const results = out.stdout
          .split("\n")
          .map((s) => s.match(/^(✅|⚠|❌)\s*([RWQ]\d+)/u))
          .filter(Boolean)
          .map((m) => [m[2], m[1]]);
        record({ role, suite, status: out.status, results });
        console.log(
          role,
          suite,
          out.status,
          out.stdout
            .split("\n")
            .filter((s) => /^❌|^⚠|通过 \d+/.test(s))
            .map((s) => s.slice(0, 100))
        );
      }
      return;
    }
    const route = async (r) => {
      const q = r.request(),
        u = new URL(q.url());
      if (
        ![base, "http://localhost:8088"].includes(u.origin) ||
        /\/auth\/(login|logout|cas|oauth|wecom)|\/probe|\/v1\/chat/.test(
          u.pathname
        )
      )
        return r.abort();
      if (!["GET", "HEAD", "OPTIONS"].includes(q.method()))
        return r.fulfill({ status: 409, json: { error: "QA_INTERCEPTED" } });
      return r.continue();
    };
    const ctx = async (role, width = 1440) => {
      const c = await browser.newContext({
        viewport: { width, height: 900 },
        serviceWorkers: "block",
      });
      await c.route("**/*", route);
      if (tokens[role])
        await c.addCookies(
          ["127.0.0.1", "localhost"].map((domain) => ({
            domain,
            path: "/tokenhub",
            name: "portal_session",
            value: tokens[role],
          }))
        );
      return c;
    };
    const c = await ctx("admin"),
      probe = await c.newPage();
    await probe.goto(base + "/tokenhub/portal/models", {
      waitUntil: "domcontentloaded",
    });
    await probe.waitForTimeout(1300);
    const model = await probe
      .locator('a[href*="/models/"]')
      .first()
      .getAttribute("href", { timeout: 2000 })
      .catch(() => null);
    await c.close();
    console.log("model link", !!model);
    if (mode === "actions" || mode === "keys") {
      const context = await ctx("user"),
        p = await context.newPage();
      p.setDefaultTimeout(9000);
      p.on("pageerror", (e) => console.log("page", e.message.slice(0, 80)));
      p.on("console", (m) => {
        if (m.type() === "error") console.log("browser", m.text().slice(0, 80));
      });
      p.on("requestfailed", (r) =>
        console.log("request", new URL(r.url()).pathname.slice(0, 70))
      );
      await context.route(base + "/tokenhub/portal/api/portal/keys**", (r) =>
        r.continue()
      );
      const button = (name) => p.getByRole("button", { name, exact: true });
      const visit = async (name) => {
        await p.goto(
          (env.QA_LOCALHOST ? "http://localhost:8088" : base) +
            "/tokenhub/portal/" +
            name,
          { waitUntil: "domcontentloaded" }
        );
        await p
          .waitForLoadState("networkidle", { timeout: 5000 })
          .catch(() => {});
        await p.waitForTimeout(1600);
        console.log(
          "hydrated",
          await p.evaluate(() =>
            Object.keys(document.querySelector("main button") || {}).some((k) =>
              k.startsWith("__react")
            )
          )
        );
      };
      if (mode === "actions") {
        await visit("models");
        const search = p.locator("input[type=search]");
        await search.pressSequentially("qa-no-model-" + seed, { delay: 45 });
        await p.getByText("没有匹配的模型").waitFor();
        await button("清空筛选").click();
        if (await search.inputValue()) throw Error("search not reset");
        record({ test: "搜索空态及重置", pass: true });
        for (const name of ["列表视图", "卡片视图"]) {
          await button(name).click();
          await p
            .locator(`button[aria-label="${name}"][aria-pressed=true]`)
            .waitFor();
          record({ test: name, pass: true });
        }
        const vendor = p.getByLabel("按厂商筛选");
        await vendor.selectOption({ index: 1 });
        await p.locator('a[href*="/models/"]').first().click();
        await p.waitForURL("**/models/**");
        await p.goBack();
        record({ test: "厂商筛选后打开详情并返回", pass: true });
        await context.close();
        return;
      }
      await visit("overview");
      for (const action of ["取消", "创建"]) {
        await button("创建 API Key").click();
        await p
          .getByRole("dialog")
          .getByRole("button", { name: action, exact: true })
          .click();
        await p.getByRole("dialog").waitFor({ state: "hidden" });
        record({ test: "创建弹窗" + action, pass: true });
      }
      await button("吊销").waitFor();
      await visit("overview");
      await button("吊销").click();
      await button("取消").click();
      await button("吊销").click();
      await button("确认吊销").click();
      await button("创建 API Key").waitFor();
      await visit("overview");
      await button("创建 API Key").waitFor();
      record({
        test: "创建刷新、取消吊销、确认吊销、刷新无有效密钥",
        pass: true,
      });
      await context.close();
      return;
    }
    if (mode === "layout") {
      const context = await ctx("admin", 390),
        page = await context.newPage();
      await page.goto(base + "/tokenhub/portal/playground", {
        waitUntil: "domcontentloaded",
      });
      for (const width of [390, 768, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page.waitForTimeout(1100);
        const state = await page.evaluate(() => ({
          width: innerWidth,
          content: document.documentElement.scrollWidth,
          wide: [...document.querySelectorAll("main *")]
            .filter((e) => e.getBoundingClientRect().width > innerWidth)
            .slice(0, 8)
            .map((e) => [
              e.tagName,
              e.getBoundingClientRect().width,
              e.className.toString().slice(0, 90),
            ]),
        }));
        record(state);
        if (width === 390)
          await page.screenshot({
            path: "qa/playground.png",
            mask: [page.locator("input,textarea,header,aside,code,pre")],
          });
      }
      await context.close();
      return;
    }
    const tasks = [];
    for (const [i, url] of pages.entries())
      for (const role of mode === "scan"
        ? ["guest", "user", "admin"]
        : ["admin"])
        if (!mode.startsWith("portal") || url.includes("/portal"))
          tasks.push({ i, url, role });
    async function worker() {
      while (tasks.length) {
        const { i, url, role } = tasks.shift(),
          actual = url.includes("[...") ? model : url.replace("[id]", ids[1]),
          mobile = mode.includes("mobile");
        if (!actual) {
          record({ url, role, blocked: "no link" });
          continue;
        }
        const context = await ctx(role, mobile ? 390 : 1440);
        const p = await context.newPage();
        p.setDefaultTimeout(1500);
        const errors = [],
          bad = [];
        p.on("pageerror", (e) => errors.push(e.name));
        p.on("dialog", (d) => d.dismiss());
        p.on("response", (res) => {
          if (res.status() >= 400) bad.push(res.status());
        });
        p.on("popup", (w) => w.close().catch(() => {}));
        const load = async () => {
          const res = await p.goto(new URL(actual, base).href, {
            timeout: 30000,
            waitUntil: "domcontentloaded",
          });
          await p
            .waitForLoadState("networkidle", { timeout: 2600 })
            .catch(() => {});
          await p.waitForTimeout(280);
          return res?.status();
        };
        try {
          const status = await load(),
            final = new URL(p.url()).pathname.replace(ids[1], "[id]");
          const state = await p.evaluate(() => ({
            buttons: document.querySelectorAll("button,[role=button]").length,
            chars: document.body.innerText.length,
            overflow: document.documentElement.scrollWidth - innerWidth,
            crash:
              /Application error|Internal Server Error|出了点问题|运行时错误/.test(
                document.body.innerText
              ),
          }));
          record({ i, url, role, status, final, ...state, errors, bad });
          if (
            mode !== "scan" &&
            (!final.includes("/login") || url.endsWith("/login"))
          )
            await walk(p, load, url);
        } catch (e) {
          record({ i, url, role, error: e.name });
        } finally {
          await context.close();
        }
      }
    }
    await Promise.all(Array.from({ length: mode === "scan" ? 4 : 5 }, worker));
  } finally {
    await browser.close();
    for (const sub of subs) pg(`delete from portal.admins where sub='${sub}'`);
    for (const id of ids) await api("DELETE", "/" + id);
    console.log("cleaned", ids.length);
  }
}
async function walk(p, load, url) {
  const selector =
    "button,[role=button],[role=tab],[role=menuitem],[role=switch],[role=checkbox],summary,input[type=submit],input[type=button]";
  const start = p.url();
  let writes = 0,
    exceptions = 0,
    requests = 0;
  p.on("pageerror", () => exceptions++);
  p.on("request", (r) => {
    requests++;
    if (r.method() !== "GET") writes++;
  });
  const inventory = () =>
    p.evaluate((sel) => {
      const seen = new Map(),
        out = [];
      for (const e of document.querySelectorAll(sel)) {
        if (
          !e.getClientRects().length ||
          getComputedStyle(e).visibility === "hidden"
        )
          continue;
        const text = (
          e.getAttribute("aria-label") ||
          e.title ||
          e.innerText ||
          e.value ||
          e.querySelector("svg")?.getAttribute("class") ||
          "icon"
        )
          .trim()
          .replace(/\s+/g, " ")
          .slice(0, 60);
        const group = e.closest("tr")
          ? "row"
          : e.closest("[role=dialog],dialog")
          ? "dialog"
          : e.closest("nav,aside")
          ? "nav"
          : "app";
        const key = group + ":" + text,
          n = seen.get(key) || 0;
        seen.set(key, n + 1);
        const id = out.length;
        e.setAttribute("data-qa-id", String(id));
        out.push({
          key: key + ":" + n,
          id,
          disabled: e.matches(":disabled,[aria-disabled=true]"),
          text,
          group,
          n,
        });
      }
      return out;
    }, selector);
  const hash = (s) =>
    crypto.createHash("sha256").update(s).digest("hex").slice(0, 12);
  const retry = mode === "retry";
  const previous = retry
    ? fs
        .readFileSync("qa/desktop.jsonl", "utf8")
        .trim()
        .split("\n")
        .map(JSON.parse)
        .filter((r) => r.url === url && r.control)
    : [];
  const redo = new Set(
    previous.filter((r) => r.result !== "clicked").map((r) => r.control)
  );
  const prior = new Set();
  let items = await inventory();
  const queue = items.map((x) => ({ ...x, level: 0, parents: [] }));
  const fingerprint = () =>
    p.evaluate(() =>
      [
        location.pathname,
        document.body.innerText.length,
        document.querySelectorAll(
          "[role=dialog],dialog,[aria-expanded=true],[data-state=open]"
        ).length,
      ].join("|")
    );
  while (queue.length) {
    const x = queue.shift();
    if (prior.has(x.key)) continue;
    prior.add(x.key);
    const row = {
      url,
      control: hash(x.key),
      label:
        /^[\u4e00-\u9fa5]{1,12}$/.test(x.text) && x.group !== "row"
          ? x.text
          : x.group,
      level: x.level,
    };
    if (x.disabled) {
      record({ ...row, result: "disabled" });
      continue;
    }
    if (p.url() !== start) {
      await load();
      items = await inventory();
    }
    let hit = items.find((y) => y.key === x.key);
    if (!hit && !x.level) {
      await p.keyboard.press("Escape");
      await load();
      items = await inventory();
      hit = items.find((y) => y.key === x.key);
    }
    if (retry && x.level && !redo.has(row.control) && x.level === 2) continue;
    if (!hit && retry && x.level && x.group !== "row") {
      for (const key of x.parents) {
        const parent = items.find((y) => y.key === key);
        if (!parent) continue;
        await p
          .locator(`[data-qa-id="${parent.id}"]`)
          .click({ timeout: 700 })
          .catch(() => {});
        await p.waitForTimeout(120);
        items = await inventory();
        if (items.some((y) => y.key === x.key)) break;
      }
      hit = items.find((y) => y.key === x.key);
    }
    if (!hit) {
      record({ ...row, result: "hidden" });
      continue;
    }
    const before = await fingerprint(),
      count = writes,
      err = exceptions,
      req = requests;
    try {
      if (retry && hit.group === "row" && hit.n > 0 && !redo.has(row.control))
        continue;
      await p
        .locator(`[data-qa-id="${hit.id}"]`)
        .click({ timeout: retry ? 1600 : 800 });
      await p.waitForTimeout(95);
      const changed = p.url() !== start || (await fingerprint()) !== before;
      record({
        ...row,
        result: "clicked",
        changed,
        intercepted: writes - count,
        errors: exceptions - err,
        requests: requests - req,
      });
      if (p.url() !== start) continue;
      const next = await inventory();
      if (x.level < 2) {
        const known = new Set(items.map((y) => y.key));
        queue.unshift(
          ...next
            .filter((y) => !known.has(y.key) && !prior.has(y.key))
            .map((y) => ({
              ...y,
              level: x.level + 1,
              parents: [...x.parents, x.key],
            }))
        );
      }
      items = next;
      if (!queue[0]?.level) {
        await p.keyboard.press("Escape");
        items = await inventory();
      }
    } catch (e) {
      record({
        ...row,
        result: e.name,
        reason:
          e.message.match(
            /strict mode violation|intercepts pointer events|Execution context was destroyed|closed|not visible|Timeout|detached/
          )?.[0] || "unknown",
      });
      await p.keyboard.press("Escape").catch(() => {});
      items = await inventory().catch(() => []);
    }
  }
}
module.exports={pg,api,base,enc,chromium,fs,crypto};
if(require.main===module) main().catch((e) => {
  console.error(e.name, e.message.slice(0, 160));
  process.exitCode = 1;
});

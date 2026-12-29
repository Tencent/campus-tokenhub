const { pg, api, base, enc, chromium, fs, crypto } = require("./run.cjs");
const root = base + "/tokenhub/",
  portal = root + "portal",
  admin = root + "admin",
  n = "qa" + Date.now(),
  pass = crypto.randomUUID() + "Az8!",
  school = "本地测试学校";
const db = (s) => pg("set search_path to octafuse_gateway;" + s),
  pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function test(label, f) {
  try {
    console.log(label, await f());
  } catch (e) {
    console.log(label, e.name, e.message.split("\n")[0].slice(0, 80));
  }
}
(async () => {
  const b = await chromium.launch({
    executablePath: fs.globSync(
      process.env.HOME +
        "/Library/Caches/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-*/chrome-headless-shell"
    )[0],
  });
  const p = await b.newPage();
  p.setDefaultTimeout(5000);
  const go = async (u) => {
    await p.goto(u, { timeout: 25000 });
    await pause(900);
  };
  const icon = () => p.locator("link[rel=icon]").last().getAttribute("href");
  const sub = "100051:" + Date.now();
  try {
    for (const path of [
      "portal/login",
      "admin/",
      "v1/models",
      "portal/icon.svg",
      "portal/api/auth/notfound",
    ]) {
      let r = await fetch(root + path, { redirect: "manual" });
      console.log(
        path,
        r.status,
        [
          "x-content-type-options",
          "x-frame-options",
          "content-security-policy",
          "referrer-policy",
          "permissions-policy",
        ].map((k) => r.headers.get(k))
      );
      await r.body.cancel();
    }
    for (const suffix of ["a", "b"])
      await test("create " + suffix, async () => {
        const row = {
          username: n + suffix,
          name: n + suffix,
          initial_password: pass,
          department_path: school + "/" + n + "/" + n + "系",
        };
        await api(
          "POST",
          suffix === "a" ? "/import" : "",
          suffix === "a" ? { rows: [row] } : row
        );
        return db(
          `select budget_max,budget_period,rate_limit from users where name='${row.name}'`
        );
      });
    console.log(
      "tree",
      db(
        `select d.path,p.name from departments d left join departments p on p.id=d.parent_id where d.name like '${n}%'`
      )
    );
    await test("login", async () => {
      await go(portal + "/login");
      let input = p.locator("input:visible").first();
      await input.fill(n + "a");
      console.log(
        "focus",
        await input.evaluate((e) => [
          getComputedStyle(e).outline,
          getComputedStyle(e).boxShadow,
        ])
      );
      await p.locator("input[type=password]:visible").first().fill(pass);
      await p.locator("input[type=password]:visible").first().press("Enter");
      await pause(2300);
      console.log("logged", p.url().split("?")[0]);
      await go(portal + "/account/password");
      for (const [id, v] of [
        ["old", pass],
        ["new", pass + "7"],
        ["confirm", pass + "7"],
      ])
        await p.fill("#" + id + "-password", v);
      await p.press("#confirm-password", "Enter");
      await p.waitForURL(/password_changed/);
      await pause(900);
      await p
        .locator("input:visible")
        .first()
        .fill(n + "a");
      await p
        .locator("input[type=password]:visible")
        .first()
        .fill(pass + "7");
      await p.locator("input[type=password]:visible").first().press("Enter");
      await pause(2000);
      console.log("relogin", p.url().split("?")[0]);
      const r = await p.request.post(portal + "/api/auth/logout", {
        headers: { origin: base },
        maxRedirects: 0,
      });
      await go(portal + "/account/password");
      return [r.status(), p.url().includes("/login")];
    });
    const id = db(`select id from users where name='${n}b'`);
    pg(`insert into portal.admins(sub) values ('${sub}')`);
    const now = Math.floor(Date.now() / 1000),
      body =
        enc({ alg: "HS256" }) +
        "." +
        enc({
          purpose: "portal-session",
          sub,
          email: n + "b@school.local",
          name: n,
          school_name: "Conflict",
          octafuse_user_id: id,
          iat: now,
          exp: now + 600,
          admin: true,
        });
    await p
      .context()
      .addCookies([
        {
          domain: "localhost",
          path: "/tokenhub",
          name: "portal_session",
          value:
            body +
            "." +
            crypto
              .createHmac("sha256", process.env.SESSION_SECRET)
              .update(body)
              .digest("base64url"),
        },
      ]);
    await test("portal", async () => {
      await go(portal + "/account/password");
      const a = await icon();
      console.log(
        "school",
        (await p.innerText("body")).includes(school),
        a.slice(0, 30)
      );
      await p.locator('a[href^="/tokenhub/portal/"]:visible').first().click();
      await pause(1200);
      return [p.url().split("?")[0], a === (await icon())];
    });
    await test("tree", async () => {
      await go(admin + "/gateway/analytics/departments");
      console.log(
        await p.title(),
        await p
          .locator("tbody button")
          .evaluateAll((es) => es.slice(0, 6).map((e) => e.ariaLabel))
      );
      let row = p
        .locator("tr")
        .filter({ has: p.getByText(n, { exact: true }) })
        .first();
      await row.locator('button[aria-expanded=true]').click();
      console.log(
        "collapsed",
        await p.getByText(n + "系", { exact: true }).count()
      );
      await row.locator('button[aria-expanded=false]').click();
      console.log('expanded',await p.getByRole('button',{name:n+'系',exact:true}).count());
      await p
        .getByRole('button',{name:n+'系',exact:true})
        .first()
        .click();
      for (const x of [0, 1]) {
        let btn = p.locator("[role=group]:visible button[aria-pressed]:visible").nth(x);
        await btn.click();
        await pause(400);
        console.log(
          await btn.innerText(),
          await btn.getAttribute("aria-pressed")
        );
      }
      return (await p.innerText("body")).includes(n + "系");
    });
    await go(admin + "/gateway/users");
    console.log("users", await p.title());
    const logo = pg("select quote_nullable(logo) from portal.app_config");
    try {
      pg("update portal.app_config set logo=null");
      await go(admin + "/gateway/users");
      let u = new URL(await icon(), p.url());
      console.log(
        "fallback",
        u.protocol,
        u.pathname.slice(0, 40),
        await p.evaluate(async () => {
          let i = new Image();
          i.src = document.querySelector("link[rel=icon]").href;
          await i.decode();
          return i.width;
        })
      );
    } finally {
      pg(`update portal.app_config set logo=${logo}`);
    }
  } finally {
    await b.close();
    pg(`delete from portal.admins where sub='${sub}'`);
    for (const id of db(`select id from users where name in ('${n}a','${n}b')`)
      .split("\n")
      .filter(Boolean))
      await api("DELETE", "/" + id);
    db(`delete from departments where name in ('${n}','${n}系')`);
  }
})().catch((e) => {
  console.error(e.name, e.message.slice(0, 80));
  process.exitCode = 1;
});

// Direct handler and intercepted-browser checks. No Plaza process, listener or live order data.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { serveOrders } from "../order-view.mjs";

const origin = "http://127.0.0.1:41234";
const privateText = "synthetic-private-text";
const keyA = "aaaaaaaa-1111-4111-8111-111111111111";
const keyB = "aaaaaaaa-2222-4222-8222-222222222222";
const waitId = "dddddddd-1111-4111-8111-111111111111";
const guide = "/api/orders/" + keyA + "/confirmation";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "pn-test-formations-"));
  const file = join(dir, "synthetic.json");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const generatedAt = Date.now() - 100;
  const stamp = { revision: 3, updatedAt: generatedAt - 1000 };
  const data = {
    schema: "peernode.orders/1", expert: "测试专家", generatedAt, resources: {},
    orders: [
      { key: keyA, ...stamp, orderId: "same", state: "waiting", waitId, resources: [], senderId: privateText },
      { key: keyB, ...stamp, orderId: "same", state: "sent", waitId: null, resources: [], result: privateText },
    ],
  };
  const decision = {
    key: keyA, ...stamp, mode: "contract", shape: "dependent", reason: "protected", generation: 2,
    acceptedExamples: 4, roles: 2, links: [{ from: 1, to: 2, items: 3 }], elapsedMs: 0, tokens: null,
  };
  const other = {
    ...decision, key: keyB, mode: "solo", shape: "local", reason: "solo", generation: 0,
    acceptedExamples: 0, roles: 1, links: [], elapsedMs: null, tokens: 1000,
  };
  const save = formations => writeFileSync(file, JSON.stringify({ ...data, formations }), { mode: 0o600 });
  async function get(pathname = "/api/orders", headers = {}) {
    const req = { method: "GET", url: pathname, headers: { host: new URL(origin).host, ...headers }, socket: { localPort: 41234 } };
    const head = {};
    const res = {
      setHeader: (key, value) => { head[key] = value; },
      writeHead: (status, values) => { res.status = status; Object.assign(head, values); },
      end: value => { res.body = String(value); },
    };
    await serveOrders(req, res, pathname, file, () => true, () => ({ ok: true }));
    assert.equal(head["Cache-Control"], "no-store");
    assert.equal(head["Access-Control-Allow-Origin"], undefined);
    assert.ok(!res.body.includes(privateText));
    return { status: res.status, headers: head, body: res.body };
  }
  async function list() {
    const response = await get();
    assert.equal(response.status, 200);
    return JSON.parse(response.body);
  }
  save();
  return { data, decision, other, get, list, save };
}

test("formation data is optional, scoped by full order key and leaves legacy row fields unchanged", async t => {
  const { data, decision, other, list, save } = fixture(t);
  const original = await list();
  assert.equal(Object.hasOwn(original, "formations"), false);
  assert.ok(original.orders.every(r => !("waitId" in r)));
  save([other, decision]);
  assert.deepEqual(await list(), { ...original, formations: [other, decision] });
  save([]);
  assert.deepEqual(await list(), { ...original, formations: [] });
  data.schema = "botnode.orders/1";
  save();
  assert.deepEqual(await list(), { ...original, schema: data.schema });
});

test("the display vocabulary accepts fixed labels, null meters and inclusive integer boundaries", async t => {
  const { decision, list, save } = fixture(t);
  for (const [mode, shape, reason, roles, links] of [
    ["solo", "local", "solo", 1, []],
    ["review", "local", "fixed", 2, decision.links],
    ["review", "independent", "guard", 2, decision.links],
    ["parallel", "independent", "reuse", 2, []],
    ["parallel", "independent", "observed", 2, []],
    ["shared", "independent", "rules", 0, []],
    ["contract", "dependent", "protected", 2, decision.links],
    ["modules", "dag", "boundary", 64, [{ from: 64, to: 1, items: 64 }]],
  ]) {
    const entry = { ...decision, mode, shape, reason, roles, links, acceptedExamples: reason === "reuse" ? 8 : 0,
      elapsedMs: null, tokens: 0 };
    save([entry]);
    assert.deepEqual((await list()).formations, [entry]);
  }
});

test("one malformed, unknown, stale or duplicate decision suppresses the extension while preserving all base orders", async t => {
  const { decision, other, save, list } = fixture(t);
  const original = await list();
  const invalid = [
    [{ ...decision, mode:"shared", reason:"rules", roles:0, links:[], tokens:1 }],
    [{ ...decision, mode:"shared", reason:"rules", roles:2, links:[], tokens:0 }],
    [{ ...decision, mode:"shared", reason:"fixed", roles:0, links:[], tokens:0 }],
    null, {}, [null], [[], other], [decision, decision], [decision, other, other],
    ...[
      { key: keyA.toUpperCase() }, { key: waitId }, { revision: 2 }, { updatedAt: decision.updatedAt + 1 },
      { tokens: undefined }, { text: privateText }, { actorId: privateText }, { mode: privateText },
      { mode: ["solo"] }, { shape: privateText }, { reason: "constructor" }, { generation: -1 },
      { generation: 1.1 }, { generation: "1" }, { acceptedExamples: 9 }, { acceptedExamples: -1 },
      { roles: 0 }, { roles: 2.5 }, { roles: 65 }, { elapsedMs: -1 }, { elapsedMs: false },
      { tokens: "0" }, { tokens: -1 }, { tokens: Number.MAX_SAFE_INTEGER + 1 },
      { links: null }, { links: [null] }, { links: [decision.links[0], decision.links[0]] },
      ...[
        { from: 0 }, { from: 1.1 }, { from: 3 }, { to: 1 }, { to: 3 }, { items: 0 }, { items: 65 },
        { items: "3" }, { keys: [privateText] }, { items: undefined },
      ].map(patch => ({ links: [{ ...decision.links[0], ...patch }] })),
    ].map(patch => [other, { ...decision, ...patch }]),
  ];
  for (const entries of invalid) {
    save(entries);
    assert.deepEqual(await list(), original, JSON.stringify(entries));
  }
});

test("formation changes do not invalidate a waiting-round ETag or enter the confirmation guide", async t => {
  const { data, decision, save, list, get } = fixture(t);
  const headers = { "if-match": (await list()).orders[0].etag };
  for (const extension of [[decision], [{ ...decision, tokens: 10 }], [decision, decision]]) {
    save(extension);
    const guideResponse = await get(guide, headers);
    assert.equal(guideResponse.status, 200);
    assert.deepEqual(JSON.parse(guideResponse.body).fields,
      { type: "ORDER", action: "resume", orderId: "same", revision: 3, waitId });
    assert.equal((await list()).orders[0].etag, headers["if-match"]);
  }
  data.orders[0].waitId = "dddddddd-2222-4222-8222-222222222222";
  save([decision]);
  assert.equal((await get(guide, headers)).status, 412);
  data.generatedAt -= 300001;
  for (const row of data.orders) row.updatedAt -= 300001;
  save([{ ...decision, updatedAt: data.orders[0].updatedAt }]);
  assert.equal((await list()).stale, true);
  assert.equal((await list()).orders[0].etag, undefined);
  assert.equal((await get(guide, headers)).status, 409);
});

test("orders expand inline without additional reads or writes, including narrow screens and same-name jobs",
  { skip: process.env.PN_OFFLINE_UI !== "1" }, async t => {
    const { decision, other, get, save } = fixture(t);
    save([other, decision]);
    const { chromium } = createRequire(import.meta.url)("playwright");
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_BIN, headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({ offline: true, serviceWorkers: "block", viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(4000);
    const errors = [], calls = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    await page.context().route("**/*", async route => {
      const req = route.request();
      const url = new URL(req.url());
      const path = url.pathname;
      if (url.origin === origin && req.method() === "GET" && !url.search) {
        if (["/styles.css", "/order-view.css", "/order-view.js"].includes(path)) {
          return route.fulfill({ contentType: path.endsWith(".js") ? "text/javascript" : "text/css",
            body: await readFile(new URL("../public" + path, import.meta.url)) });
        }
        if (["/orders", "/api/orders", guide].includes(path)) {
          calls.push(path);
          return route.fulfill(await get(path, req.headers()));
        }
      }
      errors.push("Unexpected " + req.method() + " " + path);
      return route.abort();
    });
    await page.goto(origin + "/orders");
    const first = page.locator(".formation-toggle").first();
    await first.click();
    assert.equal(await first.getAttribute("aria-expanded"), "true");
    const detail = page.locator(".formation-row");
    assert.equal(await detail.getAttribute("id"), "formation-" + keyA);
    assert.match(await detail.innerText(), /按依赖交接/);
    assert.match(await detail.innerText(), /保留关键依赖的交接/);
    assert.match(await detail.innerText(), /角色 1 → 角色 2/);
    assert.deepEqual(await detail.locator("dd").allTextContents(), ["2 个", "2", "4 条", "0 毫秒", "未记录"]);
    await first.click();
    assert.equal(await detail.count(), 0);
    await page.locator(".formation-toggle").last().click();
    assert.equal(await detail.getAttribute("id"), "formation-" + keyB);
    assert.match(await detail.innerText(), /单人对照/);
    assert.match(await detail.innerText(), /没有角色间的交接记录/);
    assert.deepEqual(await detail.locator("dd").allTextContents(), ["1 个", "0", "0 条", "未记录", "1,000"]);
    assert.deepEqual(calls, ["/orders", "/api/orders"]);
    await page.locator("[data-state=waiting]").click();
    assert.equal(await detail.count(), 0);
    await first.click();
    for (const width of [1280, 800, 390, 320]) {
      await page.setViewportSize({ width, height: 880 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    }
    await page.getByRole("button", { name: /查看确认方式/ }).click();
    await page.locator("dialog[open]").waitFor();
    assert.ok((await page.locator("#fields").innerText()).includes(waitId));
    assert.deepEqual(calls, ["/orders", "/api/orders", guide]);
    await page.locator("#close").click();
    save([{ ...decision, mode: "modules", shape: "dag", reason: "boundary", roles: 64,
      links: Array.from({ length: 63 }, (_, i) => ({ from: i + 1, to: i + 2, items: 64 })) }]);
    await page.locator("#refresh").click();
    await page.locator("#refresh:enabled").waitFor();
    await first.press("Enter");
    const dependencies = detail.locator("ul");
    assert.equal(await dependencies.locator("li").count(), 63);
    assert.equal(await dependencies.getAttribute("tabindex"), "0");
    assert.equal(await dependencies.evaluate(el => el.scrollHeight > el.clientHeight), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
    await first.press("Space");
    assert.equal(await detail.count(), 0);
    save([{ ...decision, reason: privateText }]);
    await page.locator("#refresh").click();
    await page.locator("#refresh:enabled").waitFor();
    assert.equal(await page.locator(".formation-toggle").count(), 0);
    assert.equal(await page.getByRole("button", { name: /查看确认方式/ }).count(), 1);
    assert.deepEqual(calls, ["/orders", "/api/orders", guide, "/api/orders", "/api/orders"]);
    assert.deepEqual(errors, []);
  });

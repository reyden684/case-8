import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "./server.ts";
import { createServer } from "node:http";
import { httpClient } from "./upstream.ts";
import { randomUUID } from "node:crypto";
import { csvField, csvText } from "./contract.ts";
import { demoClient } from "./demo.ts";
import type { Call, Client } from "./model.ts";
const issue = {
  reader_id: "0001",
  book_code: "001",
  issue_date: "2026-12-14",
  due_date: "2026-12-28",
};
async function fixture(
  t: { after: (cb: () => Promise<void>) => void },
  demo = true,
) {
  const app = createApp(demo);
  t.after(() => app.close());
  const boot = await app.inject({ url: "/api/v1/session" });
  const cookie = String(boot.headers["set-cookie"] || "").split(";")[0];
  const csrf = cookie ? boot.json().csrf_token : "";
  return (path: string, body?: object, auth = true, extra: Record<string, string> = {}) =>
    app.inject({
      method: body ? "POST" : "GET",
      url: "/api/v1" + path,
      headers: { ...(auth ? { cookie, origin: "http://localhost:80", "x-csrf-token": csrf, "x-request-id": randomUUID() } : {}), ...extra },
      payload: body,
    });
}
test("T01 — все операции закрыты без сессии и для администратора", async (t) => {
  const routes = [
    "/config",
    "/loans?request_id=" + randomUUID(),
    "/books",
    "/readers",
    "/readers/0001",
    "/loans",
    "/loans/00001/return",
    "/reports/overdue",
    "/reports/overdue.csv",
  ];
  const req = await fixture(t);
  for (const path of routes)
    assert.equal(
      (await req(path, (path === "/loans" || path.endsWith("/return")) ? {} : undefined, false))
        .statusCode,
      401,
    );
  process.env.DEMO_ROLE = "administrator";
  try {
    for (const path of routes)
      assert.equal(
        (await req(path, (path === "/loans" || path.endsWith("/return")) ? {} : undefined))
          .statusCode,
        403,
      );
  } finally {
    delete process.env.DEMO_ROLE;
  }
  const stand = await fixture(t, false);
  assert.equal((await stand("/books")).statusCode, 401);
});
test("T02–T04 — поиск, гонка, досрочный и повторный возврат, ошибки", async (t) => {
  const req = await fixture(t);
  assert.equal((await req("/books?q=001")).json().items.length, 1);
  assert.equal(
    (await req("/readers?q=Орлова")).json().items[0].reader_id,
    "0001",
  );
  for (const [changes, status] of [
    [{ due_date: "2026-02-30" }, 400],
    [{ author: "подмена" }, 400],
    [{ reader_id: 1 }, 400],
    [{ book_code: "999" }, 404],
    [{ reader_id: "999" }, 404],
    [{ due_date: "2026-12-13" }, 422],
  ] as const)
    assert.equal(
      (await req("/loans", { ...issue, ...changes })).statusCode,
      status,
    );
  const pair = await Promise.all([
    req("/loans", issue),
    req("/loans", { ...issue, reader_id: "0002" }),
  ]);
  assert.deepEqual(pair.map((r) => r.statusCode).sort(), [201, 409]);
  const l = pair.find((r) => r.statusCode === 201)!.json();
  assert.equal(
    (await req("/books?q=001")).json().items[0].active_loan_id,
    l.loan_id,
  );
  assert.equal(
    (await req("/readers/" + l.reader_id))
      .json()
      .active_loans.filter((a: any) => a.book_code === "001").length,
    1,
  );
  const url = "/loans/" + l.loan_id + "/return";
  assert.equal((await req(url, { return_date: "2026-12-12" })).statusCode, 422);
  const res = await req(url, { return_date: "2026-12-15" });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().status, "Возвращена");
  assert.equal((await req(url, { return_date: "2026-12-15" })).statusCode, 409);
  assert.equal((await req("/books?q=001")).json().items[0].available, true);
});
test("T06–T07 — календарные срезы, строки и байты CSV", async (t) => {
  const req = await fixture(t);
  for (const [date, days] of [
    ["2026-11-01", []],
    ["2026-12-07", []],
    ["2026-12-08", [1]],
    ["2026-12-10", [2]],
    ["2026-12-14", [4, 2]],
  ] as const) {
    const suffix = "?report_date=" + date;
    const items = (await req("/reports/overdue" + suffix)).json().items;
    assert.deepEqual(
      items.map((r: any) => r.days_overdue),
      days,
    );
    if (date === "2026-12-08") assert.equal(items[0].status, "Просрочена");
    if (date === "2026-12-14")
      assert.equal(items[1].status, "Возвращена с просрочкой");
    const csv = await req("/reports/overdue.csv" + suffix),
      lines = csv.body.trimEnd().split("\n");
    assert.match(String(csv.headers["content-disposition"]), new RegExp(date));
    assert.equal(
      lines[0],
      "loan_id,reader_id,fio,book_code,title,due_date,return_date,status,days_overdue",
    );
    assert.equal(lines.length, days.length + 1);
    items.forEach((r: any, i: number) => {
      for (const key of [
        "reader_id",
        "fio",
        "book_code",
        "title",
        "status",
        "days_overdue",
      ])
        assert.ok(lines[i + 1].includes(csvField(r[key])));
    });
  }
});
async function listen(t: { after: (callback: () => void) => void }, handler: import("node:http").RequestListener) {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return "http://127.0.0.1:" + address.port;
}

test("HTTP-адаптер — Basic, проверенный автор, ключи, восстановление после потери обоих ответов", async (t) => {
  const source = demoClient();
  let drop = false;
  const calls: Call[] = [];
  const url = await listen(t, async (req, res) => {
    assert.equal(req.headers.authorization, "Basic " + Buffer.from("service:test").toString("base64"));
    const target = new URL(req.url!, "http://127.0.0.1");
    assert.ok(target.pathname.startsWith("/library/hs/library/v1/"));
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const call: Call = {
      method: req.method!,
      path: target.pathname.slice("/library/hs/library/v1".length),
      query: Object.fromEntries(target.searchParams),
      body: chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {},
      actor: String(req.headers["x-actor-id"]),
      id: String(req.headers["x-request-id"]),
    };
    calls.push(call);
    try {
      const result = await source(call);
      if (drop && call.method === "POST") { req.socket.destroy(); return; }
      res.writeHead(call.method === "POST" && call.path === "/loans" ? 201 : 200);
      res.end(JSON.stringify(result));
    } catch (error: any) {
      res.writeHead(error.status);
      res.end(JSON.stringify({ error: { code: error.code, message: "private platform detail", request_id: call.id } }));
    }
  });
  const provider = await listen(t, (req, res) => {
    assert.equal(req.headers.authorization, "Bearer synthetic-test");
    res.end(JSON.stringify({ active: true, role: "librarian", actor: String(req.headers.cookie).split("=")[1] }));
  });
  const env = {
    LIBRARY_ALLOW_LOOPBACK_HTTP: "1", ONEC_URL: url + "/library/hs/library/v1", ONEC_USER: "service",
    ONEC_PASSWORD: "test", WEB_ORIGIN: "https://library.test", SESSION_COOKIE_NAME: "identity",
    SESSION_URL: provider, SESSION_TOKEN: "synthetic-test",
  };
  for (const [key, value] of Object.entries(env)) {
    t.after(() => { delete process.env[key]; });
    process.env[key] = value;
  }
  async function operator(actor: string, app = createApp()) {
    t.after(() => app.close());
    const boot = await app.inject({ url: "/api/v1/session", headers: { cookie: "identity=" + actor } });
    assert.match(String(boot.headers["set-cookie"]), /HttpOnly; SameSite=Strict; Path=\/; Max-Age=28800; Secure/);
    const cookie = String(boot.headers["set-cookie"]).split(";")[0];
    const headers = { cookie, origin: env.WEB_ORIGIN, "x-csrf-token": boot.json().csrf_token, "x-actor-id": "forged" };
    return (path: string, payload?: object, key: string = randomUUID(), overrides = {}) =>
      app.inject({ url: "/api/v1" + path, method: payload ? "POST" : "GET",
        headers: { ...headers, "x-request-id": key, ...overrides }, payload });
  }
  let req = await operator("alice");
  assert.deepEqual((await req("/config")).json(), { work_date: "2026-12-14", default_loan_days: 14 });
  const issueKey = randomUUID();
  const lookup = (key: string) => "/loans?request_id=" + key;
  drop = true;
  const lostIssue = await req("/loans", issue, issueKey);
  assert.equal(lostIssue.json().error.code, "UPSTREAM_UNAVAILABLE");
  assert.equal(lostIssue.headers["x-request-id"], issueKey);
  assert.equal(calls.at(-1)?.actor, "alice");
  assert.equal(calls.at(-1)?.id, issueKey);
  req = await operator("alice"); // fresh backend switches to the same persistent fake 1C
  const confirmed = await req(lookup(issueKey), undefined, issueKey);
  assert.equal(confirmed.headers["cache-control"], "no-store");
  assert.notEqual(confirmed.headers["x-request-id"], issueKey);
  assert.equal(confirmed.json().state, "confirmed");
  const loan = confirmed.json().result;

  const other = await operator("bob");
  for (const key of [issueKey, randomUUID()]) {
    const hidden = await other(lookup(key));
    assert.equal(hidden.statusCode, 200);
    assert.equal(hidden.headers["cache-control"], "no-store");
    assert.deepEqual(hidden.json(), { request_id: key, operation: null, state: "unknown", result: null });
  }
  assert.equal((await other("/loans", issue, issueKey)).statusCode, 403);
  const returnPath = "/loans/" + loan.loan_id + "/return", returnKey = randomUUID();
  const returned = { return_date: "2026-12-29" };
  assert.equal((await req(returnPath, returned, returnKey)).statusCode, 502);
  const recoveredReturn = (await req(lookup(returnKey))).json();
  assert.equal(recoveredReturn.operation, "return");
  assert.deepEqual(recoveredReturn.result, { ...loan, ...returned, status: "Возвращена с просрочкой" });
  drop = false;
  assert.deepEqual((await req(returnPath, returned, returnKey)).json(), recoveredReturn.result);
  assert.deepEqual((await req("/loans", Object.fromEntries(Object.entries(issue).reverse()), issueKey)).json(), loan);
  const conflict = await req(returnPath, returned, issueKey);
  assert.equal(conflict.json().error.code, "REQUEST_ID_CONFLICT");
  assert.doesNotMatch(conflict.body, /private platform/);
  const repeated = await req(returnPath, returned);
  assert.equal(repeated.json().error.code, "LOAN_ALREADY_RETURNED");
  assert.equal((await req(lookup(repeated.headers["x-request-id"] as string))).json().state, "not_executed");
  assert.equal((await req("/loans", issue, randomUUID(), { origin: "https://wrong.test" })).statusCode, 403);
  assert.equal((await req("/loans", issue, randomUUID(), { "x-csrf-token": "wrong" })).statusCode, 403);
  assert.equal((await req("/loans", issue, "bad")).statusCode, 400);
  const csv = await req("/reports/overdue.csv?report_date=2026-12-14");
  const expected = await source({ ...calls.at(-1)! }) as { content_base64: string };
  assert.equal(csv.rawPayload.toString("base64"), expected.content_base64);
  assert.equal((await req("/session/logout", {})).statusCode, 200);
  assert.equal((await req(lookup(issueKey))).statusCode, 401);
  delete process.env.ONEC_URL;
  const unavailable = await other("/books");
  assert.equal(unavailable.statusCode, 502);
  assert.equal(unavailable.json().error.code, "UPSTREAM_UNAVAILABLE");
});

test("Настроечный отказ, 401 Basic, некорректный ответ и таймаут различимы", async (t) => {
  let mode = "auth";
  const url = await listen(t, (_req, res) => {
    if (mode === "timeout") return;
    res.writeHead(mode === "auth" ? 401 : 200).end("not json");
  });
  const call: Call = { method: "GET", path: "/config", actor: "alice", id: randomUUID(), body: {}, query: {} };
  const env = { ONEC_URL: url + "/library/hs/library/v1", ONEC_USER: "service",
    ONEC_PASSWORD: "test", ONEC_TIMEOUT_MS: "200" };
  for (const [key, value] of Object.entries(env)) {
    process.env[key] = value;
    t.after(() => { delete process.env[key]; });
  }
  await assert.rejects(httpClient(call), { status: 502, code: "UPSTREAM_UNAVAILABLE" });
  process.env.LIBRARY_ALLOW_LOOPBACK_HTTP = "1";
  t.after(() => { delete process.env.LIBRARY_ALLOW_LOOPBACK_HTTP; });
  await assert.rejects(httpClient(call), { status: 502, code: "UPSTREAM_UNAVAILABLE" });
  mode = "bad";
  await assert.rejects(httpClient(call), { status: 502, code: "UPSTREAM_INVALID_RESPONSE" });
  mode = "timeout";
  await assert.rejects(httpClient(call), { status: 504, code: "UPSTREAM_TIMEOUT" });
});

test("Схемы ответов — config, поиск 50/51, nullable group, pending и строгий CSV", async (t) => {
  let response: unknown;
  const app = createApp(true, async () => response);
  t.after(() => app.close());
  const boot = await app.inject("/api/v1/session");
  const cookie = String(boot.headers["set-cookie"]).split(";")[0];
  const req = (path: string, raw: unknown) => {
    response = raw;
    return app.inject({ url: "/api/v1" + path, headers: { cookie } });
  };
  assert.equal((await req("/config", { work_date: "2026-02-29", default_loan_days: 14 })).statusCode, 502);
  assert.equal((await req("/config", { work_date: "2026-02-28", default_loan_days: 15 })).statusCode, 502);
  const readers = Array.from({ length: 51 }, (_, n) =>
    ({ reader_id: String(n).padStart(3, "0"), fio: "Читатель " + n, group: n % 2 ? null : "" }));
  const items = readers.slice(0, 50);
  for (const truncated of [true, false]) {
    const result = await req("/readers?q=ЧИТАТЕЛЬ", { items, truncated });
    assert.equal(result.statusCode, 200);
    assert.equal(result.json().truncated, truncated);
    assert.ok(result.json().items.every((r: any) => r.group === null));
  }
  for (const raw of [{ items }, { items: readers, truncated: true }, { items: items.toReversed(), truncated: true },
    { items: [{ ...items[0], group: undefined }], truncated: false },
    { items: [items[0], items[0]], truncated: false }])
    assert.equal((await req("/readers", raw)).json().error.code, "UPSTREAM_INVALID_RESPONSE");
  const key = randomUUID();
  assert.deepEqual((await req("/loans?request_id=" + key,
    { request_id: key, operation: "return", state: "pending", result: null })).json(),
    { request_id: key, operation: "return", state: "pending", result: null });
  const date = "2026-12-14", csv = "/reports/overdue.csv?report_date=" + date;
  const row = { loan_id: "001", reader_id: "001", fio: 'Ли, "А"\nБ', book_code: "001",
    title: "Текст с пробелами", due_date: "2026-12-13", return_date: null, status: "Просрочена", days_overdue: 1 };
  const valid = csvText([row]);
  const encode = (raw: string | Buffer) => (typeof raw === "string" ? Buffer.from(raw) : raw).toString("base64");
  assert.equal((await req(csv, { content_base64: encode(valid) })).rawPayload.toString(), valid);
  for (const bad of [encode(valid) + " ", "Zh==", encode(Buffer.from([0xff])),
    encode("\uFEFF" + valid), encode(valid.replace("loan_id", "id")), encode(valid.replace("Текст с пробелами", 'А"Б')),
    encode(valid.replace(',"Текст с пробелами"', "")), encode(valid.replace(',"Текст с пробелами"', ",Текст с пробелами")),
    encode(csvText([row, row])), encode(csvText([{ ...row, loan_id: "002" }, row])),
    encode(csvText([{ ...row, days_overdue: 2 }]))])
    assert.equal((await req(csv, { content_base64: bad })).json().error.code, "UPSTREAM_INVALID_RESPONSE");
});

test("Сессия истекает, logout инвалидирует cookie и CSRF привязан к оператору", async (t) => {
  const clock = t.mock.method(Date, "now", () => 1000);
  process.env.SESSION_TTL_SECONDS = "2";
  t.after(() => { delete process.env.SESSION_TTL_SECONDS; });
  const app = createApp(true);
  t.after(() => app.close());
  async function session() {
    const boot = await app.inject("/api/v1/session");
    return { cookie: String(boot.headers["set-cookie"]).split(";")[0], "x-csrf-token": boot.json().csrf_token,
      origin: "http://localhost:80", "x-request-id": randomUUID() };
  }
  const headers = await session();
  const different = await session();
  assert.equal((await app.inject({ url: "/api/v1/loans", method: "POST", payload: issue,
    headers: { ...headers, "x-csrf-token": different["x-csrf-token"] } })).statusCode, 403);
  assert.equal((await app.inject({ url: "/api/v1/session/logout", method: "POST", headers })).statusCode, 200);
  assert.equal((await app.inject({ url: "/api/v1/config", headers })).statusCode, 401);
  clock.mock.mockImplementation(() => 3000);
  assert.equal((await app.inject({ url: "/api/v1/config", headers: different })).statusCode, 401);
  assert.equal((await app.inject({ url: "/api/v1/config", headers: await session() })).statusCode, 200);
});

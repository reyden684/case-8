import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "./server.ts";
import { createServer } from "node:http";
import { httpClient } from "./upstream.ts";
import type { Call } from "./model.ts";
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
  const boot = await app.inject({ url: "/config" });
  const cookie = String(boot.headers["set-cookie"] || "").split(";")[0];
  return (path: string, body?: object, auth = true) =>
    app.inject({
      method: body ? "POST" : "GET",
      url: "/api/v1" + path,
      headers: auth ? { cookie } : {},
      payload: body,
    });
}
test("T01 — все операции закрыты без сессии и для администратора", async (t) => {
  const routes = [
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
      (await req(path, path.startsWith("/loans") ? {} : undefined, false))
        .statusCode,
      401,
    );
  process.env.DEMO_ROLE = "administrator";
  try {
    for (const path of routes)
      assert.equal(
        (await req(path, path.startsWith("/loans") ? {} : undefined))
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
      lines = csv.body.trimEnd().split("\r\n");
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
        assert.ok(lines[i + 1].includes('"' + r[key] + '"'));
    });
  }
});
test("HTTP-клиент — подтверждение, автор, отказ, обрыв и CSV", async (t) => {
  let mode = "ok",
    seen = "",
    actor = "",
    id = "";
  const server = createServer((req, res) => {
    seen = req.url!;
    actor = String(req.headers["x-actor-id"]);
    id = String(req.headers["x-request-id"]);
    if (mode === "drop") {
      req.socket.destroy();
      return;
    }
    if (mode === "conflict") {
      res.writeHead(409);
      res.end(
        JSON.stringify({
          error: { code: "BOOK_ALREADY_LOANED", message: "Выдан" },
        }),
      );
      return;
    }
    if (mode === "bad") {
      res.writeHead(201);
      res.end("{}");
      return;
    }
    if (req.method === "POST") {
      res.writeHead(201);
      res.end(
        JSON.stringify({ ...issue, loan_id: "00099", return_date: null }),
      );
      return;
    }
    res.end(JSON.stringify({ content_base64: "77u/YSxiDQo=" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
    delete process.env.ONEC_URL;
    delete process.env.ONEC_TOKEN;
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  process.env.ONEC_URL =
    "http://127.0.0.1:" + address.port + "/publication/hs/library/v1";
  process.env.ONEC_TOKEN = "test";
  const c: Call = {
    method: "POST",
    path: "/loans",
    query: {},
    body: issue,
    actor: "confirmed",
    id: "request-1",
  };
  await httpClient(c);
  assert.equal(actor, "confirmed");
  assert.equal(id, "request-1");
  assert.equal(seen, "/publication/hs/library/v1/loans");
  mode = "conflict";
  await assert.rejects(httpClient(c), {
    status: 409,
    code: "BOOK_ALREADY_LOANED",
  });
  for (mode of ["bad", "drop"])
    await assert.rejects(httpClient(c), {
      status: 502,
      code: "OPERATION_OUTCOME_UNKNOWN",
    });
  mode = "ok";
  const app = createApp(true, httpClient);
  t.after(() => app.close());
  const boot = await app.inject("/config"),
    cookie = String(boot.headers["set-cookie"]).split(";")[0];
  const csv = await app.inject({
    url: "/api/v1/reports/overdue.csv?report_date=2026-12-14",
    headers: { cookie },
  });
  assert.equal(
    seen,
    "/publication/hs/library/v1/reports/overdue/export?report_date=2026-12-14",
  );
  assert.equal(csv.rawPayload.toString("base64"), "77u/YSxiDQo=");
});

test("Стенд — подтверждённая сессия, отсутствие публикации и недоступный источник", async t => {
  const identity = createServer((req, res) => {
    assert.equal(req.headers.authorization, "Bearer synthetic-test");
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({active:true, role:"librarian", actor:"test-actor"}));
  });
  await new Promise<void>(resolve => identity.listen(0, "127.0.0.1", resolve));
  const addr = identity.address();
  assert.ok(addr && typeof addr === "object");
  process.env.SESSION_URL = "http://127.0.0.1:" + addr.port;
  process.env.SESSION_TOKEN = "synthetic-test";
  delete process.env.ONEC_URL;
  delete process.env.ONEC_TOKEN;
  t.after(() => {
    identity.closeAllConnections();
    identity.close();
    delete process.env.SESSION_URL;
    delete process.env.SESSION_TOKEN;
  });
  const app = createApp(false);
  t.after(() => app.close());
  const headers = {cookie:"synthetic_session=test"};
  const res = await app.inject({url:"/api/v1/books",headers});
  assert.equal(res.statusCode,503);
  assert.equal(res.json().error.code,"SERVICE_UNAVAILABLE");
  assert.equal(res.json().items,undefined);
  const post = await app.inject({url:"/api/v1/loans",method:"POST",headers,payload:issue});
  assert.equal(post.statusCode,503);
  assert.equal(post.json().error.code,"SERVICE_UNAVAILABLE");
});

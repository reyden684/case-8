import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createApp } from "./server.ts";
import { demoClient } from "./demo.ts";
import { compare } from "./contract.ts";

for (const test of JSON.parse(readFileSync(0, "utf8"))) {
  const { date, dataset, seed } = test;
  const app = createApp(true, demoClient(date, seed));
  try {
    const boot = await app.inject("/api/v1/session");
    const headers = { cookie: String(boot.headers["set-cookie"]).split(";")[0] };
    const get = (path) => app.inject({ url: "/api/v1" + path, headers });
    const suffix = "?report_date=" + date;
    const json = await get("/reports/overdue" + suffix);
    assert.equal(json.statusCode, 200, json.body);
    assert.deepEqual(json.json(), test.report, dataset);
    const csv = await get("/reports/overdue.csv" + suffix);
    assert.equal(csv.statusCode, 200, csv.body);
    assert.deepEqual(csv.rawPayload, Buffer.from(test.detail, "base64"), dataset);
    const totals = new Map(seed.readers.map(({ reader_id }) => [reader_id,
      { reader_id, loans_total: 0, overdue_cnt: 0, overdue_days_sum: 0 }]));
    for (const loan of seed.loans) if (loan.issue_date <= date) totals.get(loan.reader_id).loans_total++;
    for (const row of json.json().items) {
      const total = totals.get(row.reader_id);
      total.overdue_cnt++;
      total.overdue_days_sum += row.days_overdue;
    }
    const summary = [...totals.values()].sort((a, b) => compare(a.reader_id, b.reader_id))
      .map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, String(value)])));
    assert.deepEqual(summary, test.summary, dataset);
    assert.deepEqual(summary, test.summary_copy, dataset);
    if (dataset === "search") {
      for (const path of ["/books", "/readers"]) {
        const result = await get(path);
        assert.equal(result.statusCode, 200, result.body);
        assert.equal(result.json().items.length, 50);
        assert.equal(result.json().truncated, true);
      }
    }
    console.log(dataset, date, json.json().items.length, "OK");
  } finally {
    await app.close();
  }
}

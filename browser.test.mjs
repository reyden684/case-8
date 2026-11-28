import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { createApp } from "./server.ts";
const server = createApp(true);
const url = await server.listen({ host: "127.0.0.1", port: 0 });
let browser;
try {
  browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL || "msedge",
    headless: true,
  });
  const page = await browser.newPage();
  await page.goto(url);
  const button = (name) => page.getByRole("button", { name, exact: true });
  await button("Читатели").click();
  await page.getByRole("searchbox").fill("0001");
  await button("Анна Орлова").click();
  await button("Выдать книгу").click();
  await page.getByRole("searchbox").fill("001");
  await page.getByLabel("Экземпляр", { exact: true }).selectOption("001");
  await button("Подтвердить выдачу").click();
  await page.getByText("Выдача 00003 подтверждена").waitFor();
  await page.getByRole("cell", { name: "001", exact: true }).waitFor();
  console.log(
    "Карточка → поиск экземпляра → выдача → обновлённая карточка: успешно",
  );
  await button("Каталог").click();
  await page
    .getByRole("row")
    .filter({ has: page.getByRole("cell", { name: "001", exact: true }) })
    .getByRole("button")
    .click();
  await page.getByText("Анна Орлова · Билет 0001").waitFor();
  await button("Подтвердить возврат").click();
  await page.getByText("Возвращена · Экземпляр 001 · 2026-12-14").waitFor();
  const durations = [];
  for (let i = 0; i < 5; i++) {
    await button("Читатели").click();
    await button("Выдать книгу").waitFor();
    const start = performance.now();
    await button("Выдать книгу").click();
    await page.getByLabel("Экземпляр", { exact: true }).selectOption("001");
    await button("Подтвердить выдачу").click();
    await page.getByRole("status").filter({hasText: "подтверждена"}).waitFor();
    durations.push(Math.round(performance.now() - start));
    const result = await page.request.get(url + "/api/v1/readers/0001");
    const active = (await result.json()).active_loans.find(l => l.book_code === "001");
    assert.equal((await page.request.post(url + "/api/v1/loans/" + active.loan_id + "/return", {data: {return_date: "2026-12-14"}})).status(), 200);
  }
  console.log("Пять автоматических выдач в демо, три действия, мс:", durations.join(", "));
  await button("Просрочки").click();
  await button("Сформировать отчёт").click();
  await page.getByRole("cell", { name: "Возвращена с просрочкой" }).waitFor();
  await page.getByLabel("Дата отчёта").fill("2025-01-01");
  async function download(date, count) {
    const event = page.waitForEvent("download");
    await button("Скачать CSV").click();
    const file = await event;
    assert.equal(file.suggestedFilename(), "overdue_" + date + ".csv");
    const chunks = [];
    for await (const chunk of await file.createReadStream()) chunks.push(chunk);
    assert.equal(
      Buffer.concat(chunks).toString().trimEnd().split("\r\n").length,
      count,
    );
  }
  await download("2026-12-14", 3);
  await button("Сформировать отчёт").click();
  await page.getByText("Просрочек на 2025-01-01 нет").waitFor();
  await download("2025-01-01", 1);
  await button("Выдача").click();
  const copy = page.getByLabel("Экземпляр", { exact: true });
  await copy.selectOption("001");
  await page.getByText("Экземпляр свободен", {exact:true}).waitFor();
  const input = {
    book_code: "001",
    reader_id: "0002",
    issue_date: "2026-12-14",
    due_date: "2026-12-28",
  };
  assert.equal(
    (await page.request.post(url + "/api/v1/loans", { data: input })).status(),
    201,
  );
  await button("Подтвердить выдачу").click();
  await page
    .getByRole("status")
    .filter({ hasText: "Экземпляр уже выдан" })
    .waitFor();
  assert.equal(
    await page.getByLabel("Читатель", { exact: true }).inputValue(),
    "0001",
  );
  assert.equal(
    await page.getByLabel("Срок возврата").inputValue(),
    input.due_date,
  );
  await copy.selectOption("002");
  let posts = 0;
  await page.route("**/api/v1/loans", async (route) => {
    posts++;
    const result = await route.fetch();
    assert.equal(result.status(), 201);
    await route.abort("failed");
  });
  await button("Подтвердить выдачу").click();
  await page
    .getByRole("alert")
    .filter({ hasText: "Итог команды неизвестен" })
    .waitFor();
  assert.equal(await copy.inputValue(), "002");
  assert.equal(await button("Подтвердить выдачу").isDisabled(), true);
  const card = await (
    await page.request.get(url + "/api/v1/readers/0001")
  ).json();
  assert.ok(card.active_loans.some((l) => l.book_code === "002"));
  assert.equal(posts, 1);
  await page.setViewportSize({ width: 375, height: 762 });
  await button("Разделы").focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await page.getByRole("heading", { name: "Каталог", exact: true }).waitFor();
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
  );
  await page.context().clearCookies();
  await page.getByRole("searchbox").fill("003");
  await page.getByRole("heading", { name: "Доступ к формуляру" }).waitFor();
  console.log(
    "Возврат, оба среза и файла CSV, конфликт 409, утраченный ответ без повтора, 375 px, клавиатура и истечение сессии: успешно",
  );
} finally {
  await browser?.close();
  await server.close();
}

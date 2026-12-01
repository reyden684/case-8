import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import serve from "@fastify/static";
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
  const catalogImages = page.locator("tbody img");
  await catalogImages.first().waitFor();
  assert.equal(await catalogImages.count(), 6);
  for (const image of await catalogImages.all()) {
    await image.evaluate((img) => img.decode());
    const size = await image.boundingBox();
    assert.equal(size.width, 40);
    assert.equal(size.height, 56);
  }
  for (const [title, filename] of [
    ["Записки охотника", "wood.jpg"],
    ["Мастер и Маргарита", "moon.jpg"],
    ["Белые ночи", "night.jpg"],
    ["Тихий Дон", "river.jpg"],
    ["Алые паруса", "sail.jpg"],
  ]) {
    const cover = page.getByRole("row").filter({ hasText: title }).locator("img");
    assert.ok(await cover.count(), title);
    for (const image of await cover.all()) {
      assert.equal(await image.getAttribute("src"), "/covers/" + filename);
    }
  }
  const sail = page.getByRole("row").filter({ hasText: "Алые паруса" }).locator("img");
  assert.match(await sail.getAttribute("src"), /covers\/sail\.jpg$/);
  await page.setViewportSize({ width: 375, height: 762 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole("searchbox").fill("Алые");
  await catalogImages.nth(1).waitFor({ state: "detached" });
  await sail.hover();
  const catalogPreview = page.locator("body > span > img");
  await catalogPreview.waitFor({ state: "visible" });
  assert.match(await catalogPreview.getAttribute("src"), /covers\/sail\.jpg$/);
  const enlarged = await catalogPreview.boundingBox();
  assert.equal(enlarged.width, 112);
  assert.equal(enlarged.height, 157);
  assert.equal(await catalogPreview.evaluate((image) => getComputedStyle(image).pointerEvents), "none");
  await page.getByRole("searchbox").hover();
  await catalogPreview.waitFor({ state: "hidden" });
  await page.getByRole("searchbox").focus();
  await page.keyboard.press("Tab");
  await catalogPreview.waitFor({ state: "visible" });
  await page.keyboard.press("Escape");
  await catalogPreview.waitFor({ state: "hidden" });
  await page.route("**/covers/sail.jpg", (route) => route.abort());
  await page.reload();
  await sail.waitFor();
  await page.waitForFunction(() => Array.from(document.images).some(
    (img) => img.src.endsWith("/covers/book.webp") && img.naturalWidth > 0,
  ));
  assert.match(await sail.getAttribute("src"), /covers\/book\.webp$/);
  await page.unroute("**/covers/sail.jpg");
  async function post(path, data) {
    const session = await (await page.request.get(url + "/api/v1/session")).json();
    return page.request.post(url + "/api/v1" + path, { data, headers: {
      "X-Request-Id": randomUUID(), "X-CSRF-Token": session.csrf_token, Origin: url,
    } });
  }
  const button = (name) => page.getByRole("button", { name, exact: true });
  const copy = (code) => page.getByRole("list", { name: "Экземпляры" })
    .getByRole("button", { name: new RegExp(`\\b${code}\\b`) });
  await button("Выдача").click();
  const issueSearch = page.getByRole("searchbox");
  const confirm = button("Подтвердить выдачу");
  const issueDate = page.getByLabel("Дата выдачи");
  const dueDate = page.getByLabel("Срок возврата");
  assert.equal(await page.getByLabel("Читатель", { exact: true }).inputValue(), "");
  await issueSearch.fill("001");
  await copy("001").click();
  assert.equal(await copy("001").getAttribute("aria-pressed"), "true");
  assert.equal(await confirm.isDisabled(), true);
  await button("Выдача").click();
  assert.equal(await issueSearch.inputValue(), "");
  await page.getByText("Найдено: 6", { exact: true }).waitFor();
  assert.equal(await copy("001").getAttribute("aria-pressed"), "false");
  assert.deepEqual(
    await page.getByRole("list", { name: "Экземпляры" }).locator("code").allTextContents(),
    ["001", "002", "004", "005", "006", "003"],
  );
  await issueSearch.fill("Алые");
  await copy("004").waitFor();
  await issueSearch.fill("Мастер");
  await copy("005").click();
  await issueSearch.fill("запрос без совпадений");
  await page.getByText("Экземпляры не найдены").waitFor();
  await issueSearch.fill("  Мастер  ");
  await copy("005").waitFor();
  assert.equal(await copy("005").getAttribute("aria-pressed"), "false");

  await page.setViewportSize({ width: 375, height: 762 });
  await issueSearch.focus();
  await page.keyboard.press("Tab");
  assert.equal(await copy("001").evaluate((element) => document.activeElement === element), true);
  const focusedPreview = copy("001").locator("xpath=..").locator("img").last();
  await focusedPreview.waitFor({ state: "visible" });
  assert.equal(await focusedPreview.evaluate((img) => getComputedStyle(img).pointerEvents), "none");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await copy("001").click({ position: { x: 80, y: 28 } });
  assert.equal(await copy("001").getAttribute("aria-pressed"), "true");
  await page.setViewportSize({ width: 1280, height: 800 });

  await issueDate.fill("2026-12-15");
  assert.equal(await dueDate.inputValue(), "2026-12-29");
  await dueDate.fill("2026-12-30");
  await issueSearch.fill("Алые");
  await copy("004").waitFor();
  assert.equal(await dueDate.inputValue(), "2026-12-30");
  await issueDate.fill("");
  assert.equal(await dueDate.inputValue(), "");
  await issueDate.fill("2026-12-14");
  assert.equal(await dueDate.inputValue(), "2026-12-28");

  await button("Читатели").click();
  await page.getByRole("searchbox").fill("0001");
  await button("Анна Орлова").click();
  await button("Выдать книгу").click();
  const results = page.getByRole("list", { name: "Экземпляры" });
  await copy("003").waitFor();
  assert.equal(await results.getByRole("button").last().innerText().then(text => text.includes("003")), true);
  assert.equal(await copy("003").isDisabled(), true);
  await issueSearch.fill("Мастер");
  await page.getByText("Найдено: 2", { exact: true }).waitFor();
  assert.match(await results.getByRole("button").first().innerText(), /001/);
  assert.match(await results.getByRole("button").last().innerText(), /005/);
  await copy("005").click();
  await issueSearch.fill("без совпадений");
  await page.getByText("Экземпляры не найдены").waitFor();
  assert.equal(await button("Подтвердить выдачу").isDisabled(), true);
  await issueSearch.fill(" Алые ");
  await copy("004").waitFor();
  const thumbnail = copy("004").locator("img");
  await thumbnail.hover();
  const preview = results.getByRole("listitem").locator("img").last();
  await preview.waitFor({ state: "visible" });
  const thumbBounds = await thumbnail.boundingBox();
  const previewBounds = await preview.boundingBox();
  assert.ok(previewBounds.width > thumbBounds.width);
  assert.ok(previewBounds.height > thumbBounds.height);
  const titleBounds = await copy("004").getByText("Алые паруса", { exact: true }).boundingBox();
  assert.ok(thumbBounds.x + thumbBounds.width <= titleBounds.x);
  await page.waitForFunction(() => Array.from(document.images).some(img =>
    img.src.endsWith("/covers/sail.jpg") && img.naturalWidth > 0));
  await issueSearch.fill(" 001 ");
  await copy("001").click();
  assert.equal(await copy("001").getAttribute("aria-pressed"), "true");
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
    await copy("001").click();
    await button("Подтвердить выдачу").click();
    await page.getByRole("status").filter({hasText: "подтверждена"}).waitFor();
    durations.push(Math.round(performance.now() - start));
    const result = await page.request.get(url + "/api/v1/readers/0001");
    const active = (await result.json()).active_loans.find(l => l.book_code === "001");
    assert.equal((await post("/loans/" + active.loan_id + "/return", {return_date: "2026-12-14"})).status(), 200);
  }
  console.log("Пять автоматических выдач в демо, три действия, мс:", durations.join(", "));
  await button("Просрочки").click();
  await button("Сформировать отчёт").click();
  await page.getByRole("cell", { name: "Возвращена с просрочкой" }).waitFor();
  await page.getByRole("heading", { name: "Просрочки на 2026-12-14" }).waitFor();
  const tableRows = await page.locator("tbody tr").evaluateAll((rows) =>
    rows.map((row) => Array.from(row.cells, (cell) => cell.textContent.trim())),
  );
  assert.equal(tableRows.length, 2);
  await page.getByLabel("Дата отчёта").fill("2025-01-01");
  async function download(date) {
    const event = page.waitForEvent("download");
    await button("Скачать CSV").click();
    const file = await event;
    assert.equal(file.suggestedFilename(), "overdue_" + date + ".csv");
    const chunks = [];
    for await (const chunk of await file.createReadStream()) chunks.push(chunk);
    const [header, ...records] = Buffer.concat(chunks).toString().trimEnd().split("\n");
    assert.equal(header, "loan_id,reader_id,fio,book_code,title,due_date,return_date,status,days_overdue");
    return records.map((record) =>
      Array.from(record.matchAll(/(?:"((?:[^"]|"")*)"|([^",]*))(?:,|$)/g), ([, quoted, plain]) => (quoted ?? plain).replaceAll('""', '"')).slice(0, 9),
    );
  }
  const csvRows = await download("2026-12-14");
  assert.deepEqual(
    csvRows.map(([, reader, name, code, title, , , status, days]) => [
      name + " · " + reader, code, title, status, days,
    ]),
    tableRows,
  );
  await button("Сформировать отчёт").click();
  await page.getByText("Просрочек на 2025-01-01 нет").waitFor();
  assert.deepEqual(await download("2025-01-01"), []);
  await button("Выдача").click();
  await copy("001").click();
  const input = {
    book_code: "001",
    reader_id: "0002",
    issue_date: "2026-12-14",
    due_date: "2026-12-28",
  };
  assert.equal(
    (await post("/loans", input)).status(),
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
  assert.equal(await issueDate.inputValue(), input.issue_date);
  await copy("001").waitFor();
  assert.equal(await copy("001").isDisabled(), true);
  assert.deepEqual(
    await results.locator("code").allTextContents(),
    ["002", "004", "005", "006", "001", "003"],
  );
  await copy("002").click();
  let posts = 0;
  await page.route("**/api/v1/loans", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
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
  assert.equal(await copy("002").getAttribute("aria-pressed"), "true");
  assert.equal(await button("Подтвердить выдачу").isDisabled(), true);
  const card = await (
    await page.request.get(url + "/api/v1/readers/0001")
  ).json();
  assert.ok(card.active_loans.some((l) => l.book_code === "002"));
  assert.equal(posts, 1);
  await page.setViewportSize({ width: 375, height: 762 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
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
  await page.reload();
  await button("Проверить результат").click();
  await page.getByRole("status").filter({hasText: "подтверждена"}).waitFor();
  assert.equal(posts, 1);
  const returnLoan = card.active_loans.find((loan) => loan.book_code === "002");
  let lostReturns = 0;
  await page.route("**/api/v1/loans/" + returnLoan.loan_id + "/return", async (route) => {
    lostReturns++;
    assert.equal((await route.fetch()).status(), 200);
    await route.abort("failed");
  });
  const readerCard = page.getByRole("heading", { name: "Активные выдачи" }).locator("..");
  await readerCard.getByRole("row").filter({ has: page.getByRole("cell", { name: "002", exact: true }) })
    .getByRole("button", { name: "К возврату" }).click();
  await button("Подтвердить возврат").click();
  await page.getByRole("alert").filter({ hasText: "Итог команды неизвестен" }).waitFor();
  assert.ok(await button("Подтвердить возврат").isDisabled());
  await button("Проверить результат").click();
  await page.getByRole("status").filter({ hasText: "Возвращена" }).waitFor();
  assert.equal(lostReturns, 1);
  const updated = await (await page.request.get(url + "/api/v1/readers/0001")).json();
  assert.ok(!updated.active_loans.some((loan) => loan.loan_id === returnLoan.loan_id));
  await page.context().clearCookies();
  await page.getByRole("searchbox").fill("003");
  await page.getByRole("heading", { name: "Доступ к формуляру" }).waitFor();
  console.log(
    "Возврат, оба среза и файла CSV, конфликт 409, потеря обоих ответов с восстановлением без повтора, 375 px, клавиатура и истечение сессии: успешно",
  );
  if (process.argv.includes("--pages")) {
    const preview = Fastify();
    try {
      preview.register(serve, {
        root: fileURLToPath(new URL("./dist-pages/", import.meta.url)),
        prefix: "/case-8/",
      });
      const previewUrl = await preview.listen({ host: "127.0.0.1", port: 0 });
      const staticPage = await browser.newPage({ viewport: { width: 375, height: 762 } });
      await staticPage.goto(previewUrl + "/case-8/");
      await staticPage.getByText(/Демо в браузере/).waitFor();
      await staticPage.getByRole("button", { name: "Разделы" }).click();
      await staticPage.getByRole("button", { name: "Выдача", exact: true }).click();
      const images = staticPage.getByRole("list", { name: "Экземпляры" }).locator("img");
      await images.first().waitFor();
      assert.equal(await images.count(), 12);
      await staticPage.waitForFunction(() =>
        Array.from(document.querySelectorAll("img")).every((image) =>
          image.complete && image.naturalWidth > 0 && new URL(image.src).pathname.startsWith("/case-8/covers/"),
        ),
      );
      await staticPage.close();
      console.log("Локальная сборка GitHub Pages под /case-8/: все мини-обложки и увеличенные изображения загрузились");
    } finally {
      await preview.close();
    }
  }
} finally {
  await browser?.close();
  await server.close();
}

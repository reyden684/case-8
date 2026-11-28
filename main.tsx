import { Returns, Reports } from "./operations";
import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { api, base, useRead, DateBox, Search, Table } from "./ui";
import type { Book, Reader, Card, Loan } from "./model";
import s from "./style.module.css";
type Config = { demo: boolean; preview?: boolean; date: string; days: number };
const pages = ["Каталог", "Читатели", "Выдача", "Возврат", "Просрочки"];
function App() {
  const [cfg, setCfg] = useState<Config>(),
    [access, deny] = useState("");
  useEffect(() => {
    api<Config>("/config")
      .then(setCfg)
      .catch((e) => deny(e.message));
    const handler = (e: Event) => deny((e as CustomEvent).detail);
    window.addEventListener("access-error", handler);
    return () => window.removeEventListener("access-error", handler);
  }, []);
  if (access)
    return (
      <main>
        <h1>Доступ к формуляру</h1>
        <p role="alert">{access}</p>
        <button onClick={() => location.reload()}>Проверить доступ</button>
      </main>
    );
  return cfg ? <Desk cfg={cfg} /> : <main>Загрузка формуляра…</main>;
}
function Desk({ cfg }: { cfg: Config }) {
  const [page, show] = useState(0),
    [menu, toggle] = useState(false),
    [q, search] = useState(""),
    [rid, reader] = useState(""),
    [code, book] = useState(""),
    [version, refresh] = useState(0);
  const [issue, setIssue] = useState(cfg.date),
    [due, setDue] = useState(
      new Date(Date.parse(cfg.date) + cfg.days * 86400000)
        .toISOString()
        .slice(0, 10),
    );
  const [busy, wait] = useState(false),
    [msg, note] = useState(""),
    [unknown, lock] = useState(false);
  function go(p: number) {
    show(p);
    search("");
    toggle(false);
    if (!unknown) note("");
  }
  const books = useRead<{ items: Book[] }>(
    [0, 2, 3].includes(page) ? "/books?q=" + encodeURIComponent(q) : "",
    version,
  );
  const readers = useRead<{ items: Reader[] }>(
    page === 1 || page === 2
      ? "/readers?q=" + encodeURIComponent(page === 1 ? q : "")
      : "",
    version,
  );
  const card = useRead<Card>(
    rid ? "/readers/" + encodeURIComponent(rid) : "",
    version,
  );
  const selected = books.data?.items.find((b) => b.book_code === code);
  async function command(path: string, body: object, done: (l: Loan) => void) {
    if (busy || unknown) return;
    wait(true);
    note("");
    try {
      const l = await api<Loan>(base + path, {
        method: "POST",
        body: JSON.stringify(body),
      });
      refresh((v) => v + 1);
      done(l);
    } catch (e: any) {
      note(e.message);
      if (e.code === "OPERATION_OUTCOME_UNKNOWN") lock(true);
      if (e.code === "BOOK_ALREADY_LOANED") refresh((v) => v + 1);
    } finally {
      wait(false);
    }
  }
  const [returnDate, setReturnDate] = useState(cfg.date);
  return (
    <div className={s.layout}>
      <header>
        <strong>Формуляр</strong>
        <span>Рабочее место библиотекаря</span>
        <button
          className={s.menu}
          aria-expanded={menu}
          onClick={() => toggle(!menu)}
        >
          Разделы
        </button>
      </header>
      <nav className={menu ? s.open : ""} aria-label="Разделы">
        {pages.map((p, i) => (
          <button
            key={p}
            disabled={busy}
            aria-current={page === i ? "page" : undefined}
            onClick={() => go(i)}
          >
            {p}
          </button>
        ))}
      </nav>
      <main>
        <aside>
          {cfg.preview ? "Демо в браузере · Данные сбрасываются при обновлении" : cfg.demo ? "Локальное демо" : "Стенд 1С"} · Рабочая дата{" "}
          <code>{cfg.date}</code>
        </aside>
        <h1>{pages[page]}</h1>
        {msg && (
          <p className={s.notice} role="status">
            {msg}
          </p>
        )}
        {unknown && (
          <div role="alert">
            Итог команды неизвестен. Сверьте карточку, экземпляр и журнал 1С.
            При неоднозначности отложите повтор.{" "}
            <button
              onClick={() => {
                lock(false);
                note("");
              }}
            >
              Сверено в 1С, операция отсутствует
            </button>{" "}
            <button
              onClick={() => {
                lock(false);
                book("");
                show(1);
                refresh((v) => v + 1);
                note("Сверка завершена. Карточка обновлена");
              }}
            >
              Операция найдена в 1С
            </button>
          </div>
        )}
        {page === 0 && (
          <>
            <Search
              q={q}
              set={search}
              label="Название, автор или код экземпляра"
            />
            {books.data ? (
              <Table
                heads={["Экземпляр", "Название", "Автор", "Доступность"]}
                rows={books.data.items.map((b) => [
                  <code>{b.book_code}</code>,
                  <b>{b.title}</b>,
                  b.author,
                  b.available ? (
                    "Свободен"
                  ) : (
                    <button
                      onClick={() => {
                        book(b.book_code);
                        go(3);
                      }}
                    >
                      Выдан · К возврату
                    </button>
                  ),
                ])}
              />
            ) : (
              <p>{books.error || "Загрузка каталога…"}</p>
            )}
          </>
        )}
        {page === 1 && (
          <>
            <Search q={q} set={search} label="ФИО или код читателя" />
            {readers.data ? (
              <Table
                heads={["Билет", "Читатель", "Группа"]}
                rows={readers.data.items.map((r) => [
                  <code>{r.reader_id}</code>,
                  <button onClick={() => reader(r.reader_id)}>{r.fio}</button>,
                  r.group,
                ])}
              />
            ) : (
              <p>{readers.error || "Загрузка читателей…"}</p>
            )}
            {rid &&
              (card.data ? (
                <section>
                  <h2>{card.data.fio}</h2>
                  <p>
                    Билет {rid} · {card.data.group}
                  </p>
                  <button
                    className={s.primary}
                    onClick={() => {
                      book("");
                      go(2);
                    }}
                  >
                    Выдать книгу
                  </button>
                  <h3>Активные выдачи</h3>
                  <Table
                    heads={["Экземпляр", "Выдан", "Срок"]}
                    rows={card.data.active_loans.map((l) => [
                      l.book_code,
                      l.issue_date,
                      l.due_date,
                    ])}
                    empty="Активных выдач нет"
                  />
                </section>
              ) : (
                <p>{card.error || "Загрузка карточки…"}</p>
              ))}
          </>
        )}
        {page === 2 && (
          <fieldset disabled={busy}>
            <label>
              Читатель
              <select
                aria-label="Читатель"
                value={rid}
                onChange={(e) => reader(e.target.value)}
              >
                <option value="">Выберите читателя</option>
                {rid && !readers.data && (
                  <option value={rid}>Билет {rid}</option>
                )}
                {readers.data?.items.map((r) => (
                  <option value={r.reader_id} key={r.reader_id}>
                    {r.fio} · {r.reader_id}
                  </option>
                ))}
              </select>
            </label>
            <Search q={q} set={search} label="Найти экземпляр" />
            <label>
              Экземпляр
              <select
                aria-label="Экземпляр"
                value={code}
                onChange={(e) => book(e.target.value)}
              >
                <option value="">Выберите экземпляр</option>
                {code && !books.data && <option value={code}>{code}</option>}
                {books.data?.items.map((b) => (
                  <option
                    disabled={!b.available}
                    key={b.book_code}
                    value={b.book_code}
                  >
                    {b.book_code} · {b.title} ·{" "}
                    {b.available ? "Свободен" : "Выдан"}
                  </option>
                ))}
              </select>
            </label>
            <div className={s.dates}>
              <DateBox label="Дата выдачи" v={issue} set={setIssue} />
              <DateBox label="Срок возврата" v={due} set={setDue} />
            </div>
            <p>
              {books.error ||
                readers.error ||
                (!books.data || !readers.data
                  ? "Загрузка…"
                  : selected
                    ? selected.available
                      ? "Экземпляр свободен"
                      : "Экземпляр уже выдан"
                    : "")}
            </p>
            <button
              className={s.primary}
              disabled={
                !selected?.available || !rid || !issue || !due || unknown
              }
              onClick={() =>
                command(
                  "/loans",
                  {
                    reader_id: rid,
                    book_code: code,
                    issue_date: issue,
                    due_date: due,
                  },
                  (l) => {
                    go(1);
                    note("Выдача " + l.loan_id + " подтверждена");
                  },
                )
              }
            >
              Подтвердить выдачу
            </button>
          </fieldset>
        )}
        {page === 3 && (
          <>
            {books.error && <p role="alert">{books.error}</p>}
            <Returns
              books={books.data?.items}
              code={code}
              choose={book}
              q={q}
              search={search}
              date={returnDate}
              setDate={setReturnDate}
              disabled={busy || unknown}
              send={(l) =>
                command(
                  "/loans/" + encodeURIComponent(l.loan_id) + "/return",
                  { return_date: returnDate },
                  (result) => {
                    note(
                      result.status +
                        " · Экземпляр " +
                        result.book_code +
                        " · " +
                        result.return_date,
                    );
                    book("");
                  },
                )
              }
            />
          </>
        )}
        {page === 4 && <Reports date={cfg.date} />}
      </main>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);

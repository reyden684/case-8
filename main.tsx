import { Returns, Reports } from "./operations";
import { CatalogCover } from "./book-cover";
import { IssueResults } from "./issue-results";
import React, { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { api, base, useRead, DateBox, Search, Table } from "./ui";
import { calendar, type Book, type Reader, type Card, type Loan } from "./model";
import { useCommands } from "./commands";
import s from "./style.module.css";
type Session = { demo: boolean; preview?: boolean; csrf_token: string; operator_scope: string };
type Config = Session & { work_date: string; default_loan_days: number };
const pages = ["Каталог", "Читатели", "Выдача", "Возврат", "Просрочки"];
function defaultDueDate(issue: string, days: number) {
  if (!calendar(issue)) return "";
  const timestamp = Date.parse(issue) + days * 86_400_000;
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return "";
  const day = date.toISOString().split("T")[0];
  return calendar(day) ? day : "";
}
function App() {
  const [cfg, setCfg] = useState<Config>(),
    [access, deny] = useState("");
  useEffect(() => {
    api<Session>(base + "/session")
      .then(async (session) => setCfg({ ...session,
        ...await api<Pick<Config, "work_date" | "default_loan_days">>(base + "/config"),
      }))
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
  return cfg ? <Desk cfg={cfg} logout={() => deny("Сессия завершена")} /> : <main>Загрузка формуляра…</main>;
}
function Desk({ cfg, logout }: { cfg: Config; logout: () => void }) {
  const [page, show] = useState(0),
    [menu, toggle] = useState(false),
    [q, search] = useState(""),
    [rid, reader] = useState(""),
    [code, book] = useState(""),
    [version, refresh] = useState(0);
  const [issue, setIssue] = useState(cfg.work_date),
    [due, setDue] = useState(() => defaultDueDate(cfg.work_date, cfg.default_loan_days));
  function changeIssueDate(value: string) {
    setIssue(value);
    setDue(defaultDueDate(value, cfg.default_loan_days));
  }
  const [msg, note] = useState("");
  const reload = useCallback(() => refresh((v) => v + 1), []);
  const { busy, pending, state, command, lookup } = useCommands(cfg.operator_scope, cfg.csrf_token, reload, note);
  const [cardReturn, setCardReturn] = useState("");
  async function signOut() {
    try {
      await api(base + "/session/logout", { method: "POST",
        headers: { "X-CSRF-Token": cfg.csrf_token }, body: "{}" });
      logout();
    } catch (error) {
      note(error instanceof Error ? error.message : "Не удалось завершить сессию");
    }
  }
  function go(p: number) {
    if (p === 2) book("");
    show(p);
    search("");
    toggle(false);
    if (!pending) note("");
  }
  const books = useRead<{ items: Book[]; truncated: boolean }>(
    [0, 2, 3].includes(page)
      ? "/books?q=" + encodeURIComponent(page === 2 ? q.trim() : q)
      : "",
    version,
  );
  const readers = useRead<{ items: Reader[]; truncated: boolean }>(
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
  const [returnDate, setReturnDate] = useState(cfg.work_date);
  function returnLoan(loan: Loan) {
    if (!calendar(returnDate) || returnDate < loan.issue_date) return;
    return command("/loans/" + encodeURIComponent(loan.loan_id) + "/return", { return_date: returnDate }, (result) => {
      note(result.status + " · Экземпляр " + result.book_code + " · " + result.return_date);
      book("");
      setCardReturn("");
    });
  }
  return (
    <div className={s.layout}>
      <header>
        <strong>Формуляр</strong>
        <span>Рабочее место библиотекаря</span>
        {!cfg.preview && <button disabled={busy} onClick={signOut}>Выйти</button>}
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
          <code>{cfg.work_date}</code>
        </aside>
        <h1>{pages[page]}</h1>
        {msg && (
          <p className={s.notice} role="status">
            {msg}
          </p>
        )}
        {pending && (
          <div role="alert">
            {state === "pending" ? "Команда выполняется." : "Итог команды неизвестен."}{" "}
            <button disabled={busy} onClick={() => lookup((loan, operation) => {
              book("");
              reader(loan.reader_id);
              show(1);
              note(operation === "issue" ? "Выдача " + loan.loan_id + " подтверждена" : loan.status || "Возврат подтверждён");
            })}>Проверить результат</button>
          </div>
        )}
        {((page === 0 || page === 2 || page === 3) && books.data?.truncated ||
          (page === 1 || page === 2) && readers.data?.truncated) && (
          <p>Показаны первые 50 совпадений. Уточните поиск в каталоге или списке читателей.</p>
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
                  <span className={s.catalogTitle}>
                    <CatalogCover title={b.title} />
                    <b>{b.title}</b>
                  </span>,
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
                  r.group ?? "—",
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
                    Билет {rid}{card.data.group ? " · " + card.data.group : ""}
                  </p>
                  <button
                    className={s.primary}
                    onClick={() => go(2)}
                  >
                    Выдать книгу
                  </button>
                  <h3>Активные выдачи</h3>
                  <Table
                    heads={["Экземпляр", "Выдан", "Срок", "Действие"]}
                    rows={card.data.active_loans.map((l) => [
                      l.book_code,
                      l.issue_date,
                      l.due_date,
                      <button onClick={() => setCardReturn(l.loan_id)}>К возврату</button>,
                    ])}
                    empty="Активных выдач нет"
                  />
                  {card.data.active_loans.filter((loan) => loan.loan_id === cardReturn).map((loan) => (
                    <fieldset key={loan.loan_id} disabled={busy || !!pending}>
                      <DateBox label="Дата возврата" v={returnDate} set={setReturnDate} />
                      <button disabled={!calendar(returnDate) || returnDate < loan.issue_date}
                        onClick={() => returnLoan(loan)}>Подтвердить возврат</button>
                    </fieldset>
                  ))}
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
                {rid && !readers.data?.items.some((entry) => entry.reader_id === rid) && (
                  <option value={rid}>{card.data?.fio || "Билет"} · {rid}</option>
                )}
                {readers.data?.items.map((r) => (
                  <option value={r.reader_id} key={r.reader_id}>
                    {r.fio} · {r.reader_id}
                  </option>
                ))}
              </select>
            </label>
            <IssueResults
              query={q}
              onQueryChange={(value) => {
                if (value.trim() !== q.trim()) book("");
                search(value);
              }}
              books={books.data?.items}
              error={books.error}
              code={code}
              choose={book}
            />
            <div className={s.dates}>
              <DateBox label="Дата выдачи" v={issue} set={changeIssueDate} />
              <DateBox label="Срок возврата" v={due} set={setDue} />
            </div>
            {readers.error && <p role="alert">{readers.error}</p>}
            <button
              className={s.primary}
              disabled={
                !selected?.available || !rid || !calendar(issue) || !calendar(due) || due < issue || !!pending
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
              disabled={busy || !!pending}
              send={returnLoan}
            />
          </>
        )}
        {page === 4 && <Reports date={cfg.work_date} />}
      </main>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);

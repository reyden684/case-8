import { Fault, type Client, type Loan, type Recovery, type Book, type Reader } from "./model.ts";
import { compare, csvText, unknown } from "./contract.ts";
const titles = [
  ["Мастер и Маргарита", "Михаил Булгаков"],
  ["Белые ночи", "Фёдор Достоевский"],
  ["Тихий Дон", "Михаил Шолохов"],
  ["Алые паруса", "Александр Грин"],
  ["Мастер и Маргарита", "Михаил Булгаков"],
  ["Записки охотника", "Иван Тургенев"],
];
const demoBooks = titles.map(([title, author], i) => ({
  title,
  author,
  book_code: String(i + 1).padStart(3, "0"),
}));
const demoReaders = ["Анна Орлова", "Илья Соколов", "Мария Лескова"].map(
  (fio, i) => ({ fio, reader_id: "000" + (i + 1), group: "Г-0" + (i + 1) }),
);
type Seed = { books: Pick<Book, "book_code" | "title" | "author">[]; readers: Reader[]; loans: Loan[] };
export function demoClient(workDate = "2026-12-14", seed?: Seed): Client {
  const books = seed?.books ?? demoBooks;
  const readers = seed?.readers ?? demoReaders;
  const loans: Loan[] = seed ? seed.loans.map((loan) => ({ ...loan })) : [
    {
      loan_id: "00001",
      book_code: "003",
      reader_id: "0002",
      issue_date: "2026-12-01",
      due_date: "2026-12-10",
      return_date: null,
    },
    {
      loan_id: "00002",
      book_code: "004",
      reader_id: "0003",
      issue_date: "2026-11-23",
      due_date: "2026-12-07",
      return_date: "2026-12-09",
    },
  ];
  function page<T>(items: T[], key: (item: T) => string) {
    return { truncated: items.length > 50, items: items.sort((a, b) => compare(key(a), key(b))).slice(0, 50) };
  }
  const execute: Client = async ({ path, query, body }) => {
    if (path === "/config") return { work_date: workDate, default_loan_days: 14 };
    const search = (...fields: string[]) =>
      fields.some((s) =>
        s.toLowerCase().includes((query.q || "").toLowerCase()),
      );
    if (path === "/books")
      return page(books
        .filter((b) => search(b.book_code, b.title, b.author))
        .map((b) => {
          const active = loans.find((l) => l.book_code === b.book_code && !l.return_date);
          const { book_code, title, author } = b;
          return { book_code, title, author, available: !active, active_loan_id: active?.loan_id ?? null };
        }), (b) => b.book_code);
    if (path === "/readers")
      return page(readers.filter((r) => search(r.reader_id, r.fio)), (r) => r.reader_id);
    if (path.startsWith("/readers/")) {
      const reader = readers.find(
        (r) => r.reader_id === decodeURIComponent(path.split("/")[2]),
      );
      if (!reader)
        throw new Fault(404, "NOT_FOUND", "Читатель не найден");
      return {
        ...reader,
        active_loans: loans.filter(
          (l) => l.reader_id === reader.reader_id && !l.return_date,
        ),
      };
    }
    if (path === "/loans") {
      const { book_code, reader_id, issue_date, due_date } = body;
      if (!readers.some((r) => r.reader_id === reader_id))
        throw new Fault(404, "NOT_FOUND", "Читатель не найден");
      if (!books.some((b) => b.book_code === book_code))
        throw new Fault(404, "NOT_FOUND", "Экземпляр не найден");
      if (issue_date > due_date)
        throw new Fault(422, "INVALID_DATES", "Срок раньше даты выдачи");
      if (loans.some((l) => l.book_code === book_code && !l.return_date))
        throw new Fault(409, "BOOK_ALREADY_LOANED", "Экземпляр уже выдан");
      const loan = {
        book_code,
        reader_id,
        issue_date,
        due_date,
        loan_id: String(loans.length + 1).padStart(5, "0"),
        return_date: null,
      };
      loans.push(loan);
      return loan;
    }
    if (path.endsWith("/return")) {
      const loan = loans.find(
        (l) => l.loan_id === decodeURIComponent(path.split("/")[2]),
      );
      if (!loan) throw new Fault(404, "NOT_FOUND", "Выдача не найдена");
      if (loan.return_date)
        throw new Fault(409, "LOAN_ALREADY_RETURNED", "Книга уже возвращена");
      if (body.return_date < loan.issue_date)
        throw new Fault(422, "INVALID_DATES", "Возврат раньше выдачи");
      const returned = { ...loan, return_date: body.return_date, status:
        body.return_date > loan.due_date
          ? "Возвращена с просрочкой"
          : "Возвращена" };
      loans[loans.indexOf(loan)] = returned;
      return returned;
    }
    const D = query.report_date;
    const rows = loans
      .filter((l) => l.issue_date <= D)
      .flatMap((l) => {
        const returned =
          l.return_date && l.return_date <= D ? l.return_date : "";
        const days =
          (Date.parse(returned || D) - Date.parse(l.due_date)) / 86400000;
        if (days <= 0) return [];
        return [
          {
            ...l,
            fio: readers.find((r) => r.reader_id === l.reader_id)!.fio,
            title: books.find((b) => b.book_code === l.book_code)!.title,
            days_overdue: days,
            status: returned ? "Возвращена с просрочкой" : "Просрочена",
            return_date: returned || null,
          },
        ];
      })
      .sort(
        (a, b) =>
          compare(a.reader_id, b.reader_id) ||
          compare(a.loan_id, b.loan_id),
      );
    if (path.endsWith("/export")) {
      const csv = csvText(rows);
      return { content_base64: btoa(Array.from(new TextEncoder().encode(csv), (byte) => String.fromCharCode(byte)).join("")) };
    }
    return {
      report_date: D,
      items: rows.map(({ issue_date, ...row }) => row),
    };
  };
  const journal = new Map<string, { actor: string; fingerprint: string; view: Recovery; fault?: Fault }>();
  return async (call) => {
    const { method, path, actor, id, body } = call;
    if (path.startsWith("/loans/by-request/")) {
      const key = path.split("/").at(-1)!;
      const entry = journal.get(key.toLowerCase());
      return entry?.actor === actor ? { ...entry.view, request_id: key } : unknown(key);
    }
    if (method !== "POST") return execute(call);
    const key = id.toLowerCase();
    const fingerprint = JSON.stringify([path, Object.entries(body).sort(([a], [b]) => compare(a, b))]);
    const prior = journal.get(key);
    if (prior) {
      if (prior.actor !== actor) throw new Fault(403, "FORBIDDEN", "Действие запрещено");
      if (prior.fingerprint !== fingerprint) throw new Fault(409, "REQUEST_ID_CONFLICT", "Ключ уже использован для другой команды");
      if (prior.fault) throw prior.fault;
      if (prior.view.state === "confirmed") return prior.view.result;
      throw new Fault(409, "REQUEST_IN_PROGRESS", "Команда выполняется");
    }
    const view: Recovery = { request_id: id, operation: path === "/loans" ? "issue" : "return", state: "pending", result: null };
    const entry: { actor: string; fingerprint: string; view: Recovery; fault?: Fault } = { actor, fingerprint, view };
    journal.set(key, entry);
    try {
      view.result = { ...await execute(call) as Loan };
      view.state = "confirmed";
      return view.result;
    } catch (error) {
      if (error instanceof Fault && error.status < 500) {
        view.state = "not_executed";
        entry.fault = error;
      }
      throw error;
    }
  };
}

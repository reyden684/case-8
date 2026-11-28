import { Fault, type Client, type Loan } from "./model.ts";
const titles = [
  ["Мастер и Маргарита", "Михаил Булгаков"],
  ["Белые ночи", "Фёдор Достоевский"],
  ["Тихий Дон", "Михаил Шолохов"],
  ["Алые паруса", "Александр Грин"],
  ["Мастер и Маргарита", "Михаил Булгаков"],
  ["Записки охотника", "Иван Тургенев"],
];
const books = titles.map(([title, author], i) => ({
  title,
  author,
  book_code: String(i + 1).padStart(3, "0"),
}));
const readers = ["Анна Орлова", "Илья Соколов", "Мария Лескова"].map(
  (fio, i) => ({ fio, reader_id: "000" + (i + 1), group: "Г-0" + (i + 1) }),
);
const columns = [
  "loan_id",
  "reader_id",
  "fio",
  "book_code",
  "title",
  "due_date",
  "return_date",
  "status",
  "days_overdue",
] as const;
export function demoClient(): Client {
  const loans: Loan[] = [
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
  return async ({ path, query, body }) => {
    const search = (...fields: string[]) =>
      fields.some((s) =>
        s.toLowerCase().includes((query.q || "").toLowerCase()),
      );
    if (path === "/books")
      return {
        items: books
          .filter((b) => search(b.book_code, b.title, b.author))
          .map((b) => {
            const active = loans.find(
              (l) => l.book_code === b.book_code && !l.return_date,
            );
            return {
              ...b,
              available: !active,
              active_loan_id: active?.loan_id ?? null,
            };
          }),
      };
    if (path === "/readers")
      return { items: readers.filter((r) => search(r.reader_id, r.fio)) };
    if (path.startsWith("/readers/")) {
      const reader = readers.find(
        (r) => r.reader_id === decodeURIComponent(path.split("/")[2]),
      );
      if (!reader)
        throw new Fault(404, "READER_NOT_FOUND", "Читатель не найден");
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
        throw new Fault(404, "READER_NOT_FOUND", "Читатель не найден");
      if (!books.some((b) => b.book_code === book_code))
        throw new Fault(404, "BOOK_NOT_FOUND", "Экземпляр не найден");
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
      if (!loan) throw new Fault(404, "LOAN_NOT_FOUND", "Выдача не найдена");
      if (loan.return_date)
        throw new Fault(409, "LOAN_ALREADY_RETURNED", "Книга уже возвращена");
      if (body.return_date < loan.issue_date)
        throw new Fault(422, "INVALID_DATES", "Возврат раньше выдачи");
      loan.return_date = body.return_date;
      loan.status =
        loan.return_date > loan.due_date
          ? "Возвращена с просрочкой"
          : "Возвращена";
      return loan;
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
            return_date: returned,
          },
        ];
      })
      .sort(
        (a, b) =>
          a.reader_id.localeCompare(b.reader_id) ||
          a.loan_id.localeCompare(b.loan_id),
      );
    if (path.endsWith("/export")) {
      const csv =
        [
          columns.join(","),
          ...rows.map((r) =>
            columns
              .map((c) => '"' + String(r[c]).replaceAll('"', '""') + '"')
              .join(","),
          ),
        ].join("\r\n") + "\r\n";
      return { content_base64: btoa(Array.from(new TextEncoder().encode(csv), (byte) => String.fromCharCode(byte)).join("")) };
    }
    return {
      report_date: D,
      items: rows.map(
        ({ loan_id, due_date, return_date, issue_date, ...row }) => row,
      ),
    };
  };
}

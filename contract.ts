import { calendar, Fault, type Call, type Row } from "./model.ts";

export const columns = [
  "loan_id", "reader_id", "fio", "book_code", "title", "due_date",
  "return_date", "status", "days_overdue",
] as const;
export const uuid = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
export const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const rowOrder = (a: Row, b: Row) => compare(a.reader_id, b.reader_id) || compare(a.loan_id, b.loan_id);
const string = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const invalid = () => new Fault(502, "UPSTREAM_INVALID_RESPONSE", "Некорректный ответ 1С");
export function csvField(value: unknown) {
  const text = String(value ?? "");
  return /[ ,"\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}
export function csvText(rows: Row[]) {
  return [columns.join(","), ...rows.map((row) => columns.map((key) => csvField(row[key])).join(","))].join("\n") + "\n";
}
export const unknown = (id: string) => ({ request_id: id, operation: null, state: "unknown", result: null });

function loan(r: any, returning: boolean) {
  return string(r?.loan_id) && string(r.book_code) && string(r.reader_id) &&
    calendar(r.issue_date) && calendar(r.due_date) && r.issue_date <= r.due_date &&
    (returning
      ? calendar(r.return_date) && r.return_date >= r.issue_date &&
        r.status === (r.return_date > r.due_date ? "Возвращена с просрочкой" : "Возвращена")
      : r.return_date === null && !Object.hasOwn(r, "status"));
}
function reportRow(r: any, date: string): r is Row {
  return string(r?.loan_id) && string(r.reader_id) && string(r.fio) && string(r.book_code) &&
    string(r.title) && calendar(r.due_date) &&
    (r.return_date === null ? r.status === "Просрочена" :
      calendar(r.return_date) && r.return_date <= date && r.status === "Возвращена с просрочкой") &&
    Number.isSafeInteger(r.days_overdue) && r.days_overdue > 0 &&
    r.days_overdue === (Date.parse(r.return_date ?? date) - Date.parse(r.due_date)) / 86_400_000;
}
function orderedRows(rows: Row[]) {
  return rows.every((r, i) => i === 0 || rowOrder(rows[i - 1], r) < 0) &&
    new Set(rows.map((r) => r.loan_id)).size === rows.length;
}

export function csvBytes(value: any, date: string) {
  const base64 = value?.content_base64;
  if (typeof base64 !== "string" || !base64) throw invalid();
  const bytes = Buffer.from(base64, "base64");
  if (bytes.toString("base64") !== base64) throw invalid();
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw invalid();
  }
  const header = columns.join(",") + "\n";
  if (!text.startsWith(header)) throw invalid();
  const rows: Row[] = [];
  let fields: string[] = [];
  const field = /("(?:[^"]|"")*"|[^",\r\n]*)([\n,])/y;
  let index = header.length;
  while (index < text.length) {
    field.lastIndex = index;
    const match = field.exec(text);
    if (!match) throw invalid();
    index = field.lastIndex;
    const [, raw, delimiter] = match;
    const content = raw.startsWith('"') ? raw.slice(1, -1).replaceAll('""', '"') : raw;
    if (csvField(content) !== raw) throw invalid();
    fields.push(content);
    if (fields.length > columns.length) throw invalid();
    if (delimiter === ",") continue;
    if (fields.length !== columns.length || !/^[1-9]\d*$/.test(fields[8])) throw invalid();
    const row = { ...Object.fromEntries(columns.map((key, i) => [key, fields[i]])),
      return_date: fields[6] || null, days_overdue: Number(fields[8]) };
    if (!reportRow(row, date)) throw invalid();
    rows.push(row);
    fields = [];
  }
  if (fields.length || !orderedRows(rows)) throw invalid();
  return bytes;
}

const reader = (r: any) => string(r?.reader_id) && string(r.fio) &&
  (r.group === null || typeof r.group === "string");
function normalizeReader(r: any) {
  return { reader_id: r.reader_id, fio: r.fio, group: r.group?.trim() ? r.group : null };
}
export function validate(c: Call, r: any): unknown {
  if (c.path === "/config") {
    if (!calendar(r?.work_date) || r.default_loan_days !== 14) throw invalid();
    return { work_date: r.work_date, default_loan_days: 14 };
  }
  if (c.path.startsWith("/loans/by-request/")) {
    const id = c.path.split("/").at(-1)!;
    if (r?.request_id !== id) throw invalid();
    if (r.state === "unknown" && r.operation === null && r.result === null) return unknown(id);
    if (r.operation !== "issue" && r.operation !== "return") throw invalid();
    if ((r.state === "pending" || r.state === "not_executed") && r.result === null)
      return { request_id: id, operation: r.operation, state: r.state, result: null };
    if (r.state === "confirmed" && loan(r.result, r.operation === "return"))
      return { request_id: id, operation: r.operation, state: r.state, result: loanResult(r.result) };
    throw invalid();
  }
  if (c.path === "/loans" || c.path.endsWith("/return")) {
    const returning = c.path !== "/loans";
    if (!loan(r, returning) ||
        (returning && r.loan_id !== decodeURIComponent(c.path.split("/")[2])) ||
        Object.entries(c.body).some(([key, value]) => r[key] !== value)) throw invalid();
    return loanResult(r);
  }
  if (c.path.startsWith("/readers/")) {
    if (!reader(r) || r.reader_id !== decodeURIComponent(c.path.split("/")[2]) ||
        !Array.isArray(r.active_loans) || !r.active_loans.every((l: any) => loan(l, false) && l.reader_id === r.reader_id) ||
        new Set(r.active_loans.map((l: any) => l.loan_id)).size !== r.active_loans.length ||
        new Set(r.active_loans.map((l: any) => l.book_code)).size !== r.active_loans.length) throw invalid();
    return { ...normalizeReader(r), active_loans: r.active_loans.map(loanResult) };
  }
  if (c.path.endsWith("/export")) {
    csvBytes(r, c.query.report_date);
    return { content_base64: r.content_base64 };
  }
  if (!Array.isArray(r?.items)) throw invalid();
  if (c.path === "/reports/overdue") {
    if (r.report_date !== c.query.report_date || !r.items.every((row: unknown) => reportRow(row, r.report_date)) ||
        !orderedRows(r.items)) throw invalid();
    return { report_date: r.report_date, items: r.items.map((row: Row) =>
      Object.fromEntries(columns.map((k) => [k, row[k]]))) };
  }
  const books = c.path === "/books", key = books ? "book_code" : "reader_id";
  const q = (c.query.q ?? "").toLowerCase();
  if (typeof r.truncated !== "boolean" || r.items.length > 50 || (r.truncated && r.items.length !== 50) ||
      !r.items.every((item: any, i: number) => {
        const valid = books ? string(item?.book_code) && string(item.title) && string(item.author) &&
          (item.available === true ? item.active_loan_id === null : item.available === false && string(item.active_loan_id))
          : reader(item);
        return valid && (i === 0 || compare(r.items[i - 1][key], item[key]) < 0) &&
          (books ? [item.book_code, item.title, item.author] : [item.reader_id, item.fio])
            .some((value) => value.toLowerCase().includes(q));
      })) throw invalid();
  if (books) {
    const occupied = r.items.filter((item: any) => !item.available);
    if (new Set(occupied.map((item: any) => item.active_loan_id)).size !== occupied.length) throw invalid();
  }
  return { truncated: r.truncated, items: r.items.map(books ? ({ book_code, title, author, available, active_loan_id }: any) =>
    ({ book_code, title, author, available, active_loan_id }) : normalizeReader) };
}
function loanResult({ loan_id, book_code, reader_id, issue_date, due_date, return_date, status }: any) {
  const result = { loan_id, book_code, reader_id, issue_date, due_date, return_date };
  return return_date === null ? result : { ...result, status };
}

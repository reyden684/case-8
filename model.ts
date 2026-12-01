export type Book = {
  book_code: string;
  title: string;
  author: string;
  available: boolean;
  active_loan_id: string | null;
};
export type Reader = { reader_id: string; fio: string; group: string | null };
export type Loan = {
  loan_id: string;
  reader_id: string;
  book_code: string;
  issue_date: string;
  due_date: string;
  return_date: string | null;
  status?: string;
};
export type Card = Reader & { active_loans: Loan[] };
export type Recovery = {
  request_id: string;
  operation: "issue" | "return" | null;
  state: "confirmed" | "pending" | "unknown" | "not_executed";
  result: Loan | null;
};
export type Row = {
  loan_id: string;
  due_date: string;
  return_date: string | null;
  reader_id: string;
  fio: string;
  book_code: string;
  title: string;
  status: string;
  days_overdue: number;
};
export type Report = { report_date: string; items: Row[] };
export function calendar(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return false;
  const day = new Date(value);
  return Number.isFinite(+day) && day.toISOString().slice(0, 10) === value;
}
export class Fault extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
export type Call = {
  method: string;
  path: string;
  query: Record<string, string>;
  body: Record<string, string>;
  actor: string;
  id: string;
};
export type Client = (call: Call) => Promise<unknown>;

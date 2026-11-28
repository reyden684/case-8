import { calendar, Fault, type Call, type Client } from "./model.ts";
function matches(value: unknown, keys: string[], dates: string[] = []) {
  if (!value || typeof value !== "object") return false;
  const r = value as Record<string, unknown>;
  return (
    keys.every((k) => typeof r[k] === "string" && r[k] !== "") &&
    dates.every((k) => calendar(r[k]))
  );
}
function loan(r: any) {
  return (
    matches(
      r,
      ["loan_id", "book_code", "reader_id"],
      ["issue_date", "due_date"],
    ) &&
    (r.return_date === null || calendar(r.return_date))
  );
}
function confirmed(c: Call, r: any) {
  if (c.path === "/loans")
    return (
      loan(r) &&
      r.return_date === null &&
      Object.entries(c.body).every(([k, v]) => r[k] === v)
    );
  if (c.path.endsWith("/return"))
    return (
      loan(r) &&
      r.loan_id === decodeURIComponent(c.path.split("/")[2]) &&
      r.return_date === c.body.return_date &&
      ["Возвращена", "Возвращена с просрочкой"].includes(r.status)
    );
  if (c.path.endsWith("/export"))
    return (
      typeof r?.content_base64 === "string" &&
      r.content_base64.length > 0 &&
      Buffer.from(r.content_base64, "base64").toString("base64") ===
        r.content_base64
    );
  const reader = (o: any) => matches(o, ["fio", "reader_id", "group"]);
  if (c.path.startsWith("/readers/"))
    return (
      reader(r) &&
      r.reader_id === decodeURIComponent(c.path.slice("/readers/".length)) &&
      Array.isArray(r.active_loans) &&
      r.active_loans.every(
        (o: any) => loan(o) && !o.return_date && o.reader_id === r.reader_id,
      )
    );
  if (!Array.isArray(r?.items)) return false;
  if (c.path === "/books")
    return r.items.every(
      (o: any) =>
        matches(o, ["book_code", "title", "author"]) &&
        (o.available === true
          ? o.active_loan_id === null
          : o.available === false && matches(o, ["active_loan_id"])),
    );
  if (c.path === "/readers") return r.items.every(reader);
  return (
    r.report_date === c.query.report_date &&
    r.items.every(
      (o: any) =>
        matches(o, ["reader_id", "fio", "book_code", "title", "status"]) &&
        Number.isInteger(o.days_overdue) &&
        o.days_overdue > 0,
    )
  );
}
const refusals: Record<number, string[]> = {
  400: ["INVALID_REQUEST"],
  404: ["READER_NOT_FOUND", "BOOK_NOT_FOUND", "LOAN_NOT_FOUND"],
  409: ["BOOK_ALREADY_LOANED", "LOAN_ALREADY_RETURNED"],
  422: ["INVALID_DATES"],
};
export const httpClient: Client = async (c) => {
  const { ONEC_URL, ONEC_TOKEN } = process.env;
  if (!ONEC_URL || !ONEC_TOKEN)
    throw new Fault(
      503,
      "SERVICE_UNAVAILABLE",
      "Подключение к 1С не настроено",
    );
  const url = new URL(ONEC_URL.replace(/\/$/, "") + c.path);
  url.search = new URLSearchParams(c.query).toString();
  const signal = AbortSignal.timeout(
    Number(process.env.ONEC_TIMEOUT_MS || 5000),
  );
  try {
    const res = await fetch(url, {
      method: c.method,
      signal,
      redirect: "error",
      headers: {
        Authorization: "Bearer " + ONEC_TOKEN,
        "X-Actor-Id": c.actor,
        "X-Request-Id": c.id,
        "Content-Type": "application/json",
      },
      body: c.method === "POST" ? JSON.stringify(c.body) : undefined,
    });
    if ([401, 403].includes(res.status))
      throw new Fault(
        502,
        "UPSTREAM_ERROR",
        "1С отклонила межсервисный доступ",
      );
    const data = await res.json();
    if (refusals[res.status]?.includes(data?.error?.code))
      throw new Fault(res.status, data.error.code, String(data.error.message));
    if (res.status !== (c.path === "/loans" ? 201 : 200) || !confirmed(c, data))
      throw Error();
    return data;
  } catch (e) {
    if (e instanceof Fault) throw e;
    const timeout = signal.aborted;
    const cause = (e as { cause?: { code?: string } }).cause?.code;
    if (["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"].includes(cause || ""))
      throw new Fault(
        503,
        "SERVICE_UNAVAILABLE",
        "Нет соединения с 1С. Запрос не отправлен",
      );
    if (c.method === "POST")
      throw new Fault(
        timeout ? 504 : 502,
        "OPERATION_OUTCOME_UNKNOWN",
        "Итог неизвестен. Сверьте документ и журнал в 1С",
      );
    throw new Fault(
      timeout ? 504 : 502,
      timeout ? "UPSTREAM_TIMEOUT" : "UPSTREAM_ERROR",
      timeout
        ? "Истекло время ожидания 1С"
        : "Не удалось получить данные из 1С",
    );
  }
};

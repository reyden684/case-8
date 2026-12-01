import { Fault, type Client } from "./model.ts";
import { unknown } from "./contract.ts";

const errors: Record<number, Record<string, string>> = {
  400: { INVALID_REQUEST: "Проверьте поля запроса" },
  403: { FORBIDDEN: "Действие запрещено" },
  404: { NOT_FOUND: "Запись не найдена" },
  409: {
    BOOK_ALREADY_LOANED: "Экземпляр уже выдан",
    LOAN_ALREADY_RETURNED: "Книга уже возвращена",
    REQUEST_IN_PROGRESS: "Команда выполняется. Проверьте результат",
    REQUEST_ID_CONFLICT: "Ключ уже использован для другой команды",
  },
  422: { INVALID_DATES: "Проверьте порядок дат" },
};
const unavailable = () => new Fault(502, "UPSTREAM_UNAVAILABLE", "Нет связи с 1С");
const invalid = () => new Fault(502, "UPSTREAM_INVALID_RESPONSE", "Некорректный ответ 1С");
export function protectedUrl(value: string) {
  const url = new URL(value);
  const local = process.env.LIBRARY_ALLOW_LOOPBACK_HTTP === "1" &&
    url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname);
  if ((!local && (url.protocol !== "https:" || process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0")) ||
      url.username || url.password || url.search || url.hash) throw unavailable();
  return url;
}
export const httpClient: Client = async (c) => {
  const { ONEC_URL, ONEC_USER, ONEC_PASSWORD } = process.env;
  if (!ONEC_URL || !ONEC_USER || ONEC_USER.includes(":") || !ONEC_PASSWORD) throw unavailable();
  let url: URL;
  try {
    url = protectedUrl(ONEC_URL);
    if (!/^\/library\/hs\/library\/v1\/?$/.test(url.pathname)) throw unavailable();
  } catch {
    throw unavailable();
  }
  url.pathname = url.pathname.replace(/\/$/, "") + c.path;
  url.search = new URLSearchParams(c.query).toString();
  const ms = Number(process.env.ONEC_TIMEOUT_MS || 5000);
  const signal = AbortSignal.timeout(Number.isInteger(ms) && ms > 0 && ms <= 120000 ? ms : 5000);
  const checked = c.path.startsWith("/loans/by-request/");
  let response: Response;
  let raw: string;
  try {
    response = await fetch(url, {
      method: c.method, signal, redirect: "manual",
      headers: {
        Authorization: "Basic " + Buffer.from(ONEC_USER + ":" + ONEC_PASSWORD).toString("base64"),
        "X-Actor-Id": c.actor,
        "X-Request-Id": c.id,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: c.method === "POST" ? JSON.stringify(c.body) : undefined,
    });
    raw = await response.text();
  } catch {
    if (signal.aborted) throw new Fault(504, "UPSTREAM_TIMEOUT", "Истекло время ожидания 1С");
    throw unavailable();
  }
  if (response.status === 401) throw unavailable();
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    if (response.status === 403) throw unavailable();
    throw invalid();
  }
  if (response.status === (c.method === "POST" && c.path === "/loans" ? 201 : 200)) return data;
  const code = data?.error?.code;
  if (data?.error?.request_id === c.id && typeof data.error.message === "string" &&
      typeof code === "string" && Object.hasOwn(errors[response.status] || {}, code)) {
    if (checked && [403, 404].includes(response.status)) return unknown(c.path.split("/").at(-1)!);
    if (response.status !== 403 || c.method === "POST")
      throw new Fault(response.status, code, errors[response.status][code]);
  }
  if (response.status === 403) throw unavailable();
  throw invalid();
};

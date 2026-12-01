import React, { useEffect, useState } from "react";
export class ApiError extends Error {
  code = "";
}
export async function api<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const post = options.method === "POST";
  try {
    const res = import.meta.env.MODE === "pages"
      ? await (await import("./preview")).previewRequest(path, options)
      : await fetch(path, {
          ...options,
          headers: { "Content-Type": "application/json", ...options.headers },
        });
    if (!res.ok) {
      const e = (await res.json()).error;
      if (!e?.code) throw Error();
      const err = new ApiError(
        e.message + (e.request_id ? " · Запрос " + e.request_id : ""),
      );
      err.code = e.code;
      if (res.status === 401 || (res.status === 403 && !post))
        window.dispatchEvent(
          new CustomEvent("access-error", { detail: err.message }),
        );
      throw err;
    }
    if (path.includes("overdue.csv")) return (await res.blob()) as T;
    return (await res.json()) as T;
  } catch (e) {
    if (options.signal?.aborted || e instanceof ApiError) throw e;
    const err = new ApiError(
      post
        ? "Итог неизвестен. Сверьте карточку, экземпляр и документ в 1С перед повтором."
        : "Не удалось получить ответ сервера",
    );
    err.code = post ? "OPERATION_OUTCOME_UNKNOWN" : "NETWORK";
    throw err;
  }
}
export const base = "/api/v1";
export function useRead<T>(path: string, version = 0) {
  const key = path + "#" + version;
  const [result, set] = useState<{ key: string; data?: T; error?: string }>({
    key: "",
  });
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    const timer = setTimeout(
      () =>
        api<T>(base + path, { signal: controller.signal })
          .then((data) => {
            if (!controller.signal.aborted) set({ key, data });
          })
          .catch((e) => {
            if (!controller.signal.aborted) set({ key, error: e.message });
          }),
      180,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [path, key]);
  return result.key === key ? result : { key };
}
export function Table({
  heads,
  rows,
  empty = "Ничего не найдено",
}: {
  heads: string[];
  rows: React.ReactNode[][];
  empty?: string;
}) {
  if (!rows.length) return <p>{empty}</p>;
  return (
    <div style={{ overflowX: "auto" }}>
      <table>
        <thead>
          <tr>
            {heads.map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((v, j) => (
                <td key={j}>{v}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
export function Search({
  q,
  set,
  label,
}: {
  q: string;
  set: (s: string) => void;
  label: string;
}) {
  return (
    <label>
      Поиск
      <input
        type="search"
        value={q}
        placeholder={label}
        onChange={(e) => set(e.target.value)}
      />
    </label>
  );
}
export function DateBox({
  label,
  v,
  set,
}: {
  label: string;
  v: string;
  set: (s: string) => void;
}) {
  return (
    <label>
      {label}
      <input type="date" value={v} onChange={(e) => set(e.target.value)} />
    </label>
  );
}

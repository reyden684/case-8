import { useEffect, useRef, useState } from "react";
import { api, base, ApiError } from "./ui";
import { uuid } from "./contract";
import type { Loan, Recovery } from "./model";

type Pending = { id: string; operation: "issue" | "return" };
function read(key: string): Pending | null {
  const raw = localStorage.getItem(key);
  if (!raw) return null;
  const entry = JSON.parse(raw);
  if (!uuid(entry?.id) || !["issue", "return"].includes(entry?.operation))
    throw Error("Сохранённый ключ команды повреждён");
  return entry;
}
export function useCommands(scope: string, csrf: string, refresh: () => void, note: (message: string) => void) {
  const key = "library.operation." + scope;
  const inFlight = useRef(false);
  const [busy, wait] = useState(false);
  const [pending, setPending] = useState<Pending | null>(() => {
    try { return read(key); } catch { return null; }
  });
  const [state, setState] = useState<"unknown" | "pending">("unknown");
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key !== key) return;
      try {
        setPending(read(key));
        setState("unknown");
        if (!event.newValue) refresh();
      } catch {
        note("Сохранённый ключ команды недоступен");
      }
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [key, refresh, note]);
  function clear(id: string) {
    if (read(key)?.id === id) localStorage.removeItem(key);
    setPending(null);
  }
  async function run(task: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    wait(true);
    note("");
    try {
      if (!navigator.locks) throw Error("Браузер не поддерживает безопасную отправку команд");
      await navigator.locks.request(key, { ifAvailable: true }, async (lock) => {
        if (!lock) throw Error("Команда обрабатывается в другой вкладке");
        await task();
      });
    } catch (error) {
      note(error instanceof Error ? error.message : "Не удалось выполнить команду");
    } finally {
      inFlight.current = false;
      wait(false);
    }
  }
  function command(path: string, body: object, done: (loan: Loan) => void) {
    return run(async () => {
      const current = read(key);
      if (current) { setPending(current); return; }
      const entry: Pending = { id: crypto.randomUUID(), operation: path === "/loans" ? "issue" : "return" };
      localStorage.setItem(key, JSON.stringify(entry));
      setPending(entry);
      setState("unknown");
      let result: Loan;
      try {
        result = await api<Loan>(base + path, {
          method: "POST", headers: { "X-Request-Id": entry.id, "X-CSRF-Token": csrf },
          body: JSON.stringify(body),
        });
      } catch (error) {
        if (error instanceof ApiError) {
          if (error.code === "REQUEST_IN_PROGRESS") setState("pending");
          if (["INVALID_REQUEST", "UNAUTHENTICATED", "FORBIDDEN", "INVALID_DATES",
            "BOOK_ALREADY_LOANED", "LOAN_ALREADY_RETURNED"].includes(error.code)) clear(entry.id);
          // A route/proxy 404 does not establish whether the command was executed.
          if (["BOOK_ALREADY_LOANED", "LOAN_ALREADY_RETURNED"].includes(error.code)) refresh();
        }
        throw error;
      }
      clear(entry.id);
      refresh();
      done(result);
    });
  }
  function lookup(confirmed: (loan: Loan, operation: Pending["operation"]) => void) {
    return run(async () => {
      const entry = read(key);
      if (!entry) { setPending(null); refresh(); return; }
      const result = await api<Recovery>(base + "/loans?request_id=" + entry.id);
      if (result.request_id !== entry.id ||
          (result.state !== "unknown" && result.operation !== entry.operation))
        throw Error("Ответ проверки не совпадает с сохранённой командой");
      if (result.state === "confirmed" && result.result) {
        clear(entry.id);
        refresh();
        confirmed(result.result, entry.operation);
      } else if (result.state === "not_executed") {
        clear(entry.id);
        refresh();
        note("Команда не выполнена. Проверьте данные перед новой отправкой");
      } else {
        setState(result.state === "pending" ? "pending" : "unknown");
      }
    });
  }
  return { busy, pending, state, command, lookup };
}

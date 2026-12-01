import React, { useEffect, useState } from "react";
import { api, base, DateBox, Search, Table } from "./ui";
import { calendar, type Book, type Reader, type Card, type Loan, type Report } from "./model";
import s from "./style.module.css";
type ReturnProps = {
  books?: Book[];
  code: string;
  choose: (v: string) => void;
  q: string;
  search: (v: string) => void;
  date: string;
  setDate: (v: string) => void;
  disabled: boolean;
  send: (loan: Loan) => void;
};
export function Returns(p: ReturnProps) {
  const [detail, set] = useState<{
    id: string;
    card?: Card;
    loan?: Loan;
    error?: string;
  }>();
  const occupied = p.books?.filter((b) => !b.available);
  const selected = occupied?.find((b) => b.book_code === p.code);
  const id = selected?.active_loan_id;
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController(),
      options = { signal: controller.signal };
    // The catalog contains the active loan ID. Reader cards contain its dates.
    async function resolve() {
      const { items, truncated } = await api<{ items: Reader[]; truncated: boolean }>(
        base + "/readers",
        options,
      );
      for (const r of items) {
        const card = await api<Card>(
          base + "/readers/" + encodeURIComponent(r.reader_id),
          options,
        );
        const loan = card.active_loans.find(
          (l) => l.loan_id === id && l.book_code === p.code,
        );
        if (loan) {
          set({ id: id!, card, loan });
          return;
        }
      }
      throw Error(truncated ? "Найдите читателя в разделе «Читатели» и откройте возврат из карточки." : "Выдача уже закрыта или изменилась. Обновите поиск.");
    }
    resolve().catch((e) => {
      if (!controller.signal.aborted) set({ id, error: e.message });
    });
    return () => controller.abort();
  }, [id, p.code]);
  const current = id && detail?.id === id ? detail : undefined;
  return (
    <fieldset disabled={p.disabled}>
      <Search
        q={p.q}
        set={p.search}
        label="Название, автор или код выданного экземпляра"
      />
      <Table
        heads={["Экземпляр", "Название", "Выдача", "Действие"]}
        rows={(occupied || []).map((b) => [
          b.book_code,
          b.title,
          b.active_loan_id,
          <button onClick={() => p.choose(b.book_code)}>Выбрать</button>,
        ])}
        empty={p.books ? "Активных выдач по запросу нет" : "Загрузка…"}
      />
      {selected && (
        <section>
          <h2>{selected.title}</h2>
          {current?.loan ? (
            <>
              <p>
                {current.card?.fio} · Билет {current.card?.reader_id}
              </p>
              <p>
                Экземпляр {selected.book_code} · Выдача {id} · Срок{" "}
                {current.loan.due_date}
              </p>
              <DateBox label="Дата возврата" v={p.date} set={p.setDate} />
              <button
                disabled={!calendar(p.date) || p.date < current.loan.issue_date}
                className={s.primary}
                onClick={() => p.send(current.loan!)}
              >
                Подтвердить возврат
              </button>
            </>
          ) : (
            <p>{current?.error || "Проверка карточки читателя…"}</p>
          )}
        </section>
      )}
    </fieldset>
  );
}
export function Reports({ date }: { date: string }) {
  const [d, set] = useState(date),
    [report, save] = useState<Report>(),
    [busy, wait] = useState(false),
    [error, note] = useState("");
  async function run(csv: boolean) {
    wait(true);
    note("");
    try {
      if (csv && report) {
        const blob = await api<Blob>(
          base + "/reports/overdue.csv?report_date=" + report.report_date,
        );
        const url = URL.createObjectURL(blob),
          a = document.createElement("a");
        a.href = url;
        a.download = "overdue_" + report.report_date + ".csv";
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } else
        save(
          await api<Report>(
            base + "/reports/overdue?report_date=" + encodeURIComponent(d),
          ),
        );
    } catch (e: any) {
      note(e.message);
    } finally {
      wait(false);
    }
  }
  return (
    <>
      <DateBox label="Дата отчёта" v={d} set={set} />
      <button
        disabled={busy || !d}
        className={s.primary}
        onClick={() => run(false)}
      >
        Сформировать отчёт
      </button>
      {busy && <p role="status">Запрос выполняется…</p>}
      {error && <p role="alert">{error}</p>}
      {report && (
        <section>
          <h2>Просрочки на {report.report_date}</h2>
          <Table
            heads={["Читатель", "Экземпляр", "Название", "Статус", "Дни"]}
            rows={report.items.map((r) => [
              r.fio + " · " + r.reader_id,
              r.book_code,
              r.title,
              <span className={s.late}>{r.status}</span>,
              r.days_overdue,
            ])}
            empty={"Просрочек на " + report.report_date + " нет"}
          />
          <button disabled={busy} onClick={() => run(true)}>
            Скачать CSV
          </button>
        </section>
      )}
    </>
  );
}

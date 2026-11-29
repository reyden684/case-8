import React from "react";
import type { Book } from "./model";
import s from "./style.module.css";

const demoCovers = new Map([
  ["Мастер и Маргарита", "moon"],
  ["Белые ночи", "night"],
  ["Тихий Дон", "river"],
  ["Алые паруса", "sail"],
  ["Записки охотника", "wood"],
]);

export function IssueResults({ books, error, code, choose }: {
  books?: Book[];
  error?: string;
  code: string;
  choose: (code: string) => void;
}) {
  const results = books?.toSorted((a, b) =>
    Number(b.available) - Number(a.available) ||
    a.book_code.localeCompare(b.book_code, "ru", { numeric: true }),
  );

  return (
    <div className={s.issueResults}>
      {error ? (
        <p role="alert">{error}</p>
      ) : (
        <p className={s.resultSummary} role="status">
          {!results ? "Поиск экземпляров…" : results.length ?
            `Найдено: ${results.length}` : "Экземпляры не найдены"}
        </p>
      )}
      {!!results?.length && (
        <ul className={s.resultList} aria-label="Экземпляры">
          {results.map((book) => {
            const cover = `${import.meta.env.BASE_URL}covers/${demoCovers.get(book.title) ?? "book"}.webp`;
            const selected = book.book_code === code && book.available;
            return (
              <li className={s.resultItem} key={book.book_code}>
                <button
                  type="button"
                  className={s.resultChoice}
                  aria-pressed={selected}
                  disabled={!book.available}
                  onClick={() => choose(book.book_code)}
                >
                  <img className={s.coverThumb} src={cover} alt="" width={40} height={56} />
                  <span className={s.resultBook}>
                    <strong>{book.title}</strong>
                    <span>{book.author} · <code>{book.book_code}</code></span>
                  </span>
                  <span className={s.resultAvailability}>
                    {selected ? "Выбран" : book.available ? "Свободен" : "Выдан"}
                  </span>
                </button>
                <img className={s.coverPreview} src={cover} alt="" width={112} height={157} />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

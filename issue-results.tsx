import React from "react";
import type { Book } from "./model";
import s from "./style.module.css";

import { BookCover } from "./book-cover";

export function IssueResults({ query, onQueryChange, books, error, code, choose }: {
  query: string;
  onQueryChange: (value: string) => void;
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
      <label>
        Найти экземпляр
        <input type="search" value={query} placeholder="Название книги или код экземпляра"
          onChange={(event) => onQueryChange(event.target.value)} />
      </label>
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
                  <BookCover className={s.coverThumb} title={book.title} width={40} height={56} />
                  <span className={s.resultBook}>
                    <strong>{book.title}</strong>
                    <span>{book.author} · <code>{book.book_code}</code></span>
                  </span>
                  <span className={s.resultAvailability}>
                    {selected ? "Выбран" : book.available ? "Свободен" : "Выдан"}
                  </span>
                </button>
                <BookCover className={s.coverPreview} title={book.title} width={112} height={157} />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

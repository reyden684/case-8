import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import s from "./style.module.css";

const demoCovers = new Map([
  ["Мастер и Маргарита", "moon.jpg"],
  ["Белые ночи", "night.jpg"],
  ["Тихий Дон", "river.jpg"],
  ["Алые паруса", "sail.jpg"],
  ["Записки охотника", "wood.jpg"],
]);

export function BookCover({ title, className, width, height }: {
  title: string;
  className: string;
  width: number;
  height: number;
}) {
  const base = import.meta.env.BASE_URL + "covers/";
  const fallback = base + "book.webp";
  const image = demoCovers.get(title);
  return (
    <img className={className} alt="" width={width} height={height}
      src={image ? base + image : fallback}
      onError={({ currentTarget }) => {
        if (currentTarget.getAttribute("src") !== fallback) currentTarget.src = fallback;
      }}
    />
  );
}

export function CatalogCover({ title }: { title: string }) {
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);

  function show(anchor: HTMLElement) {
    const cover = anchor.getBoundingClientRect();
    setPosition({
      left: Math.min(cover.left + 60, window.innerWidth - 116),
      top: Math.max(4, Math.min(cover.top, window.innerHeight - 161)),
    });
  }

  useEffect(() => {
    if (!position) return;
    const hide = () => setPosition(null);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    return () => {
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
    };
  }, [position]);

  return (
    <span
      className={s.catalogCover}
      tabIndex={0}
      aria-label={`Обложка книги «${title}»`}
      onMouseEnter={(event) => show(event.currentTarget)}
      onMouseLeave={() => setPosition(null)}
      onFocus={(event) => {
        if (event.currentTarget.matches(":focus-visible")) show(event.currentTarget);
      }}
      onBlur={() => setPosition(null)}
      onKeyDown={(event) => {
        if (event.key === "Escape") setPosition(null);
      }}
    >
      <BookCover title={title} className={s.coverThumb} width={40} height={56} />
      {position && createPortal(
        <span className={s.catalogCoverPreview} style={position}>
          <BookCover title={title} className={s.coverPreview} width={112} height={157} />
        </span>,
        document.body,
      )}
    </span>
  );
}

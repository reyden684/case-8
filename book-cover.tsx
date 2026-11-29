import React from "react";

const demoCovers = new Map([
  ["Мастер и Маргарита", "moon"],
  ["Белые ночи", "night"],
  ["Тихий Дон", "river"],
  ["Алые паруса", "sail"],
  ["Записки охотника", "wood"],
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
      src={image ? base + image + ".webp" : fallback}
      onError={({ currentTarget }) => {
        if (currentTarget.getAttribute("src") !== fallback) currentTarget.src = fallback;
      }}
    />
  );
}

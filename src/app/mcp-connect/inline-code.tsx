import type { ReactNode } from "react";

/** Код в тексте инструкций размечают обратными кавычками: `вот так`. */
export function inlineCode(text: string): ReactNode[] {
  return text.split("`").map((part, index) =>
    index % 2 === 1 ? <code key={index}>{part}</code> : part,
  );
}

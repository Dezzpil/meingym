"use client";

import { useEffect, useRef, useState } from "react";
import type { McpSnippet } from "../clients";

const LANG_LABELS: Record<McpSnippet["lang"], string> = {
  bash: "терминал",
  json: "json",
  jsonc: "jsonc",
  toml: "toml",
};

export default function CodeSnippet({ snippet }: { snippet: McpSnippet }) {
  const [copied, setCopied] = useState(false);
  const [selected, setSelected] = useState(false);
  const codeRef = useRef<HTMLElement>(null);

  useEffect(() => {
    setCopied(false);
    setSelected(false);
  }, [snippet.code]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(snippet.code);
      setCopied(true);
      return;
    } catch (e) {
      console.error(e);
    }
    const node = codeRef.current;
    const selection = window.getSelection();
    if (!node || !selection) return;
    const range = document.createRange();
    range.selectNodeContents(node);
    selection.removeAllRanges();
    selection.addRange(range);
    setSelected(true);
  };

  const label = copied
    ? "Скопировано"
    : selected
      ? "Выделили текст — Ctrl+C"
      : "Скопировать";

  return (
    <div className="mcp-snippet">
      <div className="mcp-snippet-head">
        <span className="mcp-snippet-title">{snippet.title}</span>
        <div className="d-flex align-items-center gap-2">
          <span className="mcp-snippet-lang">{LANG_LABELS[snippet.lang]}</span>
          <button
            type="button"
            className="btn btn-sm btn-outline-secondary"
            onClick={copy}
          >
            {label}
          </button>
        </div>
      </div>
      <pre>
        <code ref={codeRef}>{snippet.code}</code>
      </pre>
    </div>
  );
}

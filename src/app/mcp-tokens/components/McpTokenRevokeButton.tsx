"use client";

import { useState } from "react";
import { handleMcpTokenRevoke } from "@/app/mcp-tokens/actions";

type Props = {
  id: number;
  name: string;
};

export default function McpTokenRevokeButton({ id, name }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onClick = async () => {
    if (!confirm(`Отозвать токен «${name}»? Клиенты с ним потеряют доступ.`)) {
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await handleMcpTokenRevoke(id);
    } catch (e) {
      console.error(e);
      setError("Не удалось отозвать токен");
      setBusy(false);
    }
  };

  return (
    <div className="d-flex flex-column gap-1">
      <button
        type="button"
        className="btn btn-sm btn-outline-danger"
        onClick={onClick}
        disabled={busy}
      >
        Отозвать
      </button>
      {error && <span className="small text-danger">{error}</span>}
    </div>
  );
}

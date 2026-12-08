"use client";

import { useState } from "react";
import type { PlanStatus } from "@prisma/client";
import {
  activatePlanAction,
  archivePlanAction,
  generatePlanSlotsAction,
  materializePlanSlotsAction,
  type PlanActionResult,
} from "@/app/trainings/plan/actions";

type Props = {
  planId: number;
  status: PlanStatus;
  /** Сколько слотов ждут материализации. */
  plannedSlots: number;
};

type ActionKey = "materialize" | "generate" | "activate" | "archive";

const FALLBACK_ERROR = "Не удалось выполнить действие, попробуйте ещё раз";

export default function PlanActionsPanel({
  planId,
  status,
  plannedSlots,
}: Props) {
  const [busy, setBusy] = useState<ActionKey | null>(null);
  const [result, setResult] = useState<PlanActionResult | null>(null);

  const run = async (
    key: ActionKey,
    action: () => Promise<PlanActionResult>,
  ) => {
    setBusy(key);
    setResult(null);
    try {
      setResult(await action());
    } catch (e) {
      console.error(e);
      setResult({ ok: false, error: FALLBACK_ERROR, messages: [] });
    }
    setBusy(null);
  };

  const materialize = () =>
    run("materialize", () => materializePlanSlotsAction({ planId }));

  const generate = () => {
    if (
      !window.confirm(
        "Пересобрать расписание? Запланированные слоты будут перезаписаны, материализованные и пропущенные сохранятся.",
      )
    ) {
      return;
    }
    void run("generate", () => generatePlanSlotsAction({ planId }));
  };

  const activate = () =>
    run("activate", () => activatePlanAction({ planId }));

  const archive = () => {
    if (
      !window.confirm(
        "Отправить план в архив? Расписание и тренировки останутся, но менять план будет нельзя.",
      )
    ) {
      return;
    }
    void run("archive", () => archivePlanAction({ planId }));
  };

  const canMaterialize = status === "ACTIVE" && plannedSlots > 0;
  const materializeHint =
    status !== "ACTIVE"
      ? "Собрать тренировки можно только у активного плана"
      : plannedSlots === 0
        ? "Нет запланированных слотов — сначала пересобери расписание"
        : null;

  return (
    <div className="card mb-3">
      <div className="card-body">
        <h2 className="h6 card-title">Действия с планом</h2>
        <div className="d-flex flex-wrap gap-2">
          <button
            type="button"
            className="btn btn-primary"
            onClick={materialize}
            disabled={busy !== null || !canMaterialize}
          >
            {busy === "materialize" ? "Собираем…" : "Собрать тренировки"}
          </button>

          {status !== "ARCHIVED" && (
            <button
              type="button"
              className="btn btn-outline-primary"
              onClick={generate}
              disabled={busy !== null}
            >
              {busy === "generate" ? "Пересобираем…" : "Пересобрать расписание"}
            </button>
          )}

          {status === "DRAFT" && (
            <button
              type="button"
              className="btn btn-outline-success"
              onClick={activate}
              disabled={busy !== null}
            >
              {busy === "activate" ? "Активируем…" : "Активировать план"}
            </button>
          )}

          {status !== "ARCHIVED" && (
            <button
              type="button"
              className="btn btn-outline-secondary"
              onClick={archive}
              disabled={busy !== null}
            >
              {busy === "archive" ? "Архивируем…" : "В архив"}
            </button>
          )}
        </div>

        {materializeHint && (
          <p className="small text-muted mt-2 mb-0">{materializeHint}</p>
        )}

        {result && (
          <div
            className={`alert mt-3 mb-0 ${
              result.ok ? "alert-success" : "alert-danger"
            }`}
            role="status"
          >
            {result.error && <div>{result.error}</div>}
            {result.messages.length > 0 && (
              <ul className="mb-0 ps-3">
                {result.messages.map((message) => (
                  <li key={message}>{message}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

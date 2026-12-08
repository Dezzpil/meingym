"use client";

import { useState } from "react";
import type { PlanSlotStatus } from "@prisma/client";
import {
  movePlanSlotAction,
  restorePlanSlotAction,
  skipPlanSlotAction,
  type PlanActionResult,
} from "@/app/trainings/plan/actions";
import { formatUtcDate, isSlotEditable } from "@/app/trainings/plan/view";

type Props = {
  planId: number;
  slotId: number;
  status: PlanSlotStatus;
  plannedTo: Date;
};

const FALLBACK_ERROR = "Не удалось выполнить действие, попробуйте ещё раз";

/**
 * Действия одного слота: перенос на дату и пометка пропущенным. Дата приходит
 * в UTC — так значение input совпадает на сервере и клиенте.
 */
export default function PlanSlotActions({
  planId,
  slotId,
  status,
  plannedTo,
}: Props) {
  const [date, setDate] = useState(() => formatUtcDate(plannedTo));
  const [shiftTail, setShiftTail] = useState(true);
  const [busy, setBusy] = useState<"move" | "skip" | "restore" | null>(null);
  const [result, setResult] = useState<PlanActionResult | null>(null);

  const skipped = status === "SKIPPED";
  if (!isSlotEditable(status) && !skipped) return null;

  const dateId = `plan-slot-date-${slotId}`;
  const tailId = `plan-slot-tail-${slotId}`;

  const run = async (
    key: "move" | "skip" | "restore",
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

  const move = () =>
    run("move", () =>
      movePlanSlotAction({ planId, slotId, plannedTo: date, shiftTail }),
    );

  const skip = () => {
    if (
      !window.confirm(
        "Отметить слот пропущенным? Тренировка по нему создаваться не будет.",
      )
    ) {
      return;
    }
    void run("skip", () => skipPlanSlotAction({ planId, slotId }));
  };

  const restore = () =>
    run("restore", () => restorePlanSlotAction({ planId, slotId }));

  return (
    <div className="plan-slot-actions">
      {skipped ? (
        <div className="plan-slot-actions-row">
          <button
            type="button"
            className="btn btn-sm btn-outline-primary"
            onClick={restore}
            disabled={busy !== null}
          >
            {busy === "restore" ? "Возвращаем…" : "Вернуть в расписание"}
          </button>
        </div>
      ) : (
        <>
          <div className="plan-slot-actions-row">
            <label className="visually-hidden" htmlFor={dateId}>
              Новая дата слота
            </label>
            <input
              id={dateId}
              type="date"
              className="form-control form-control-sm plan-slot-date"
              value={date}
              onChange={(event) => setDate(event.target.value)}
              disabled={busy !== null}
            />
            <button
              type="button"
              className="btn btn-sm btn-outline-primary"
              onClick={move}
              disabled={busy !== null}
            >
              {busy === "move" ? "Переносим…" : "Перенести"}
            </button>
            {status === "PLANNED" && (
              <button
                type="button"
                className="btn btn-sm btn-outline-secondary"
                onClick={skip}
                disabled={busy !== null}
              >
                {busy === "skip" ? "Отмечаем…" : "Пропустить"}
              </button>
            )}
          </div>

          <div className="form-check mb-0">
            <input
              id={tailId}
              type="checkbox"
              className="form-check-input"
              checked={shiftTail}
              onChange={(event) => setShiftTail(event.target.checked)}
              disabled={busy !== null}
            />
            <label className="form-check-label small text-muted" htmlFor={tailId}>
              Сдвинуть хвост расписания
            </label>
          </div>
        </>
      )}

      {result && (
        <div className="small" role="status">
          {result.error && <div className="text-danger">{result.error}</div>}
          {result.messages.map((message) => (
            <div key={message} className="text-muted">
              {message}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

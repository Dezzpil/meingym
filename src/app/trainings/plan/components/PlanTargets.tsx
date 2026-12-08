import classNames from "classnames";
import type { PlanReviewTarget } from "@/core/planReview";
import {
  METER_CELLS,
  TARGET_KIND_LABEL,
  TARGET_STATUS_BADGE,
  TARGET_STATUS_LABEL,
  buildTargetMeter,
  formatWithUnit,
  type TargetStatus,
} from "@/app/trainings/plan/view";

const METER_TONE: Record<TargetStatus, string> = {
  achieved: "plan-meter-tone-success",
  ahead: "plan-meter-tone-success",
  on_track: "plan-meter-tone-primary",
  behind: "plan-meter-tone-warning",
  no_data: "plan-meter-tone-primary",
};

type Props = {
  targets: PlanReviewTarget[];
  durationWeeks: number;
};

function PlanTargetCard({
  target,
  durationWeeks,
}: {
  target: PlanReviewTarget;
  durationWeeks: number;
}) {
  const meter = buildTargetMeter(target, durationWeeks);
  const factText =
    target.fact === null
      ? "нет данных"
      : formatWithUnit(target.fact, target.unit);

  return (
    <div className="plan-target">
      <div className="d-flex flex-wrap justify-content-between align-items-baseline gap-2">
        <div>
          <h3 className="h6 mb-0">{target.label}</h3>
          <div className="small text-muted">
            {TARGET_KIND_LABEL[target.kind]}
            {target.direction === "DOWN" ? " · снижаем" : " · набираем"}
          </div>
        </div>
        <span className={`badge ${TARGET_STATUS_BADGE[target.status]}`}>
          {TARGET_STATUS_LABEL[target.status]}
        </span>
      </div>

      <div
        className={`plan-meter ${METER_TONE[target.status]}`}
        role="img"
        aria-label={`Факт: ${meter.filled} из ${METER_CELLS}; ожидание на неделю ${target.weekIndex}: ${meter.expected} из ${METER_CELLS}`}
      >
        {Array.from({ length: METER_CELLS }, (_, index) => {
          const cell = index + 1;
          return (
            <span
              key={cell}
              className={classNames("plan-meter-cell", {
                "plan-meter-cell-filled": cell <= meter.filled,
                "plan-meter-cell-expected": cell === meter.expected,
              })}
            />
          );
        })}
      </div>

      <div className="chip-row mb-0">
        <span className="stat-chip">
          <span className="chip-label">Старт</span>
          <b>{formatWithUnit(target.baselineValue, target.unit)}</b>
        </span>
        <span className="stat-chip">
          <span className="chip-label">Факт</span>
          <b>{factText}</b>
        </span>
        <span className="stat-chip">
          <span className="chip-label">Ожидание</span>
          <b>{formatWithUnit(target.expected, target.unit)}</b>
        </span>
        <span className="stat-chip">
          <span className="chip-label">Цель</span>
          <b>{formatWithUnit(target.targetValue, target.unit)}</b>
        </span>
      </div>

      <p className="small text-muted mt-2 mb-0">
        Закрашено — факт, отметка ▲ — ожидание на неделю {target.weekIndex} из{" "}
        {durationWeeks}.
      </p>
    </div>
  );
}

export default function PlanTargets({ targets, durationWeeks }: Props) {
  return (
    <section className="mb-4" aria-labelledby="plan-targets-title">
      <h2 id="plan-targets-title" className="h5 mb-3">
        Цели плана
      </h2>
      {targets.length === 0 ? (
        <p className="text-muted mb-0">
          У плана нет измеримых целей — попроси агента добавить их через MCP.
        </p>
      ) : (
        <div className="plan-targets">
          {targets.map((target) => (
            <PlanTargetCard
              key={target.id}
              target={target}
              durationWeeks={durationWeeks}
            />
          ))}
        </div>
      )}
    </section>
  );
}

import Link from "next/link";
import type { PlanStatus } from "@prisma/client";
import type { PlanReviewSlot } from "@/core/planReview";
import { formatShortDateUtc, formatUtcTime } from "@/tools/dates";
import PlanSlotActions from "@/app/trainings/plan/components/PlanSlotActions";
import {
  SLOT_STATE_BADGE,
  SLOT_STATE_LABEL,
} from "@/app/trainings/plan/view";

type Props = {
  planId: number;
  planStatus: PlanStatus;
  slots: PlanReviewSlot[];
};

function SlotBadges({ slot }: { slot: PlanReviewSlot }) {
  return (
    <div className="d-flex flex-wrap align-items-center gap-1">
      <span className={`badge ${SLOT_STATE_BADGE[slot.state]}`}>
        {SLOT_STATE_LABEL[slot.state]}
      </span>
      {slot.movedFrom && (
        <span
          className="tag-chip"
          title={`Изначально слот стоял на ${formatShortDateUtc(slot.movedFrom)}`}
        >
          Перенесено
        </span>
      )}
    </div>
  );
}

function SlotTrainingLink({ slot }: { slot: PlanReviewSlot }) {
  if (!slot.trainingId) {
    return <span className="text-muted">—</span>;
  }
  return <Link href={`/trainings/${slot.trainingId}`}>Тренировка</Link>;
}

function SlotMeta({ slot }: { slot: PlanReviewSlot }) {
  return (
    <>
      <div>{slot.templateName ?? "без шаблона"}</div>
      {slot.note && <div className="small text-muted">{slot.note}</div>}
    </>
  );
}

export default function PlanSchedule({ planId, planStatus, slots }: Props) {
  const editable = planStatus !== "ARCHIVED";

  return (
    <section className="mb-4" aria-labelledby="plan-schedule-title">
      <h2 id="plan-schedule-title" className="h5 mb-3">
        Расписание
      </h2>
      <p className="text-muted small mb-3">
        Дата и время слота показаны в UTC — так же, как они хранятся в плане.
      </p>

      {slots.length === 0 ? (
        <p className="text-muted mb-0">
          Расписание ещё не собрано — нажми «Пересобрать расписание», и слоты
          лягут по шаблонам, дням и времени плана.
        </p>
      ) : (
        <>
          {/* Широкая версия: таблица, на узком экране её заменяют карточки */}
          <div className="table-responsive d-none d-md-block">
            <table className="table align-middle plan-table mb-0">
              <thead>
                <tr>
                  <th scope="col">Дата</th>
                  <th scope="col">Шаблон</th>
                  <th scope="col">Статус</th>
                  <th scope="col">Тренировка</th>
                  {editable && (
                    <th scope="col" className="text-end">
                      Действия
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {slots.map((slot) => (
                  <tr key={slot.id}>
                    <td>
                      <div>{formatShortDateUtc(slot.plannedTo)}</div>
                      <div className="small text-muted">
                        {formatUtcTime(slot.plannedTo)}
                      </div>
                    </td>
                    <td>
                      <SlotMeta slot={slot} />
                    </td>
                    <td>
                      <SlotBadges slot={slot} />
                    </td>
                    <td>
                      <SlotTrainingLink slot={slot} />
                    </td>
                    {editable && (
                      <td className="text-end">
                        <PlanSlotActions
                          planId={planId}
                          slotId={slot.id}
                          status={slot.status}
                          plannedTo={slot.plannedTo}
                        />
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="plan-slot-cards d-md-none">
            {slots.map((slot) => (
              <div className="plan-slot-card" key={slot.id}>
                <div className="d-flex flex-wrap justify-content-between align-items-baseline gap-2 mb-1">
                  <div>
                    <span className="fw-semibold">
                      {formatShortDateUtc(slot.plannedTo)}
                    </span>{" "}
                    <span className="small text-muted">
                      {formatUtcTime(slot.plannedTo)}
                    </span>
                  </div>
                  <SlotBadges slot={slot} />
                </div>
                <div className="small mb-2">
                  <SlotMeta slot={slot} />
                </div>
                <div className="small mb-2">
                  <SlotTrainingLink slot={slot} />
                </div>
                {editable && (
                  <PlanSlotActions
                    planId={planId}
                    slotId={slot.id}
                    status={slot.status}
                    plannedTo={slot.plannedTo}
                  />
                )}
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

import Link from "next/link";
import { getCurrentUserId } from "@/tools/auth";
import { listPlans } from "@/core/plan";
import { computePlanReview } from "@/core/planReview";
import type { PageParams } from "@/tools/types";
import PlanActionsPanel from "@/app/trainings/plan/components/PlanActionsPanel";
import PlanEmptyState from "@/app/trainings/plan/components/PlanEmptyState";
import PlanOptsChanges from "@/app/trainings/plan/components/PlanOptsChanges";
import PlanSchedule from "@/app/trainings/plan/components/PlanSchedule";
import PlanSignals from "@/app/trainings/plan/components/PlanSignals";
import PlanTargets from "@/app/trainings/plan/components/PlanTargets";
import {
  PLAN_STATUS_BADGE,
  PLAN_STATUS_LABEL,
  formatPercent,
  formatUtcDate,
  formatWeekdays,
} from "@/app/trainings/plan/view";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "План тренировок — Me In Gym",
};

export default async function TrainingPlanPage({ searchParams }: PageParams) {
  const userId = await getCurrentUserId();
  const plans = await listPlans(userId);

  if (plans.length === 0) {
    return (
      <div className="plan-page">
        <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3">
          <h1 className="h3 mb-0">План тренировок</h1>
          <Link className="btn btn-outline-secondary" href="/trainings">
            К тренировкам
          </Link>
        </div>
        <PlanEmptyState />
      </div>
    );
  }

  const requestedId = Number.parseInt(searchParams.planId ?? "", 10);
  const selected =
    plans.find((plan) => plan.id === requestedId) ??
    plans.find((plan) => plan.status === "ACTIVE") ??
    plans[0];

  const review = await computePlanReview(userId, selected.id);
  const { plan, stats } = review;
  const plannedSlots = stats.planned;
  const preferredDays = formatWeekdays(plan.preferredDays);

  return (
    <div className="plan-page">
      <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3">
        <h1 className="h3 mb-0">План тренировок</h1>
        <Link className="btn btn-outline-secondary" href="/trainings">
          К тренировкам
        </Link>
      </div>

      {plans.length > 1 && (
        <nav className="nav nav-pills flex-wrap gap-2 mb-3" aria-label="Планы">
          {plans.map((item) => (
            <Link
              key={item.id}
              href={`/trainings/plan?planId=${item.id}`}
              className={`nav-link plan-switcher-link${
                item.id === plan.id ? " active" : ""
              }`}
              aria-current={item.id === plan.id ? "page" : undefined}
            >
              <span className="clamp-1">{item.goalText}</span>
              <span className={`badge ${PLAN_STATUS_BADGE[item.status]}`}>
                {PLAN_STATUS_LABEL[item.status]}
              </span>
            </Link>
          ))}
        </nav>
      )}

      <div className="card mb-3 plan-summary">
        <div className="card-body">
          <div className="d-flex flex-wrap justify-content-between align-items-start gap-2 mb-2">
            <h2 className="h5 mb-0">{plan.goalText}</h2>
            <span className={`badge ${PLAN_STATUS_BADGE[plan.status]}`}>
              {PLAN_STATUS_LABEL[plan.status]}
            </span>
          </div>

          <dl className="plan-facts">
            <div className="plan-fact-row">
              <dt>Период</dt>
              <dd>
                {formatUtcDate(plan.startDate)} —{" "}
                {formatUtcDate(plan.endDate)}
              </dd>
            </div>
            <div className="plan-fact-row">
              <dt>Длительность</dt>
              <dd>{plan.durationWeeks} нед.</dd>
            </div>
            <div className="plan-fact-row">
              <dt>Регулярность</dt>
              <dd>{plan.trainingsPerWeek} тренировки в неделю</dd>
            </div>
            <div className="plan-fact-row">
              <dt>Удобные дни</dt>
              <dd>{preferredDays || "не заданы — равномерная раскладка"}</dd>
            </div>
            <div className="plan-fact-row">
              <dt>Удобное время</dt>
              <dd>
                {plan.preferredTime ? `${plan.preferredTime} UTC` : "не задано"}
              </dd>
            </div>
          </dl>

          <div className="chip-row mt-3 mb-0">
            <span className="stat-chip">
              <span className="chip-label">Слотов</span>
              <b>{stats.total}</b>
            </span>
            <span className="stat-chip">
              <span className="chip-label">Выполнено</span>
              <b>{stats.completed}</b>
            </span>
            <span className="stat-chip">
              <span className="chip-label">В процессе</span>
              <b>{stats.active}</b>
            </span>
            <span className="stat-chip">
              <span className="chip-label">Запланировано</span>
              <b>{stats.planned}</b>
            </span>
            <span className="stat-chip">
              <span className="chip-label">Не выполнено</span>
              <b>{stats.missed}</b>
            </span>
            <span className="stat-chip">
              <span className="chip-label">Пропущено</span>
              <b>{stats.skipped}</b>
            </span>
            <span className="stat-chip">
              <span className="chip-label">Перенесено</span>
              <b>{stats.moved}</b>
            </span>
            <span className="stat-chip">
              <span className="chip-label">Выполнение</span>
              <b>{formatPercent(stats.adherenceRate)}</b>
            </span>
          </div>
        </div>
      </div>

      <PlanActionsPanel
        planId={plan.id}
        status={plan.status}
        plannedSlots={plannedSlots}
      />

      <PlanSignals signals={review.signals} />

      <PlanTargets
        targets={review.targets}
        durationWeeks={plan.durationWeeks}
      />

      <PlanSchedule
        planId={plan.id}
        planStatus={plan.status}
        slots={review.slots}
      />

      <PlanOptsChanges changes={review.optsChanges} />
    </div>
  );
}

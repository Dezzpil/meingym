export type PlanSignalSeverity = "info" | "warn" | "critical";

export type PlanSignal = {
  code:
    | "adherence_low"
    | "slots_missed"
    | "slots_moved"
    | "targets_behind"
    | "plateau"
    | "recovery_conflicts"
    | "burnout_risk"
    | "underloaded_groups"
    | "plan_ending";
  severity: PlanSignalSeverity;
  message: string;
  details?: Record<string, unknown>;
};

export type PlanSignalsInput = {
  now: Date;
  endDate: Date;
  /** Доля выполненных среди тренировок с известным исходом; null — исходов нет. */
  adherenceRate: number | null;
  completedSlots: number;
  /** Слоты, которые неявно пропущены: дата прошла, тренировки нет. */
  missedSlots: number;
  explicitlySkippedSlots: number;
  movedSlots: number;
  targetsBehind: string[];
  plateauVerdict: "growth" | "plateau" | "regression" | "insufficient_data" | null;
  recoveryConflicts: number;
  burnoutRisk: boolean;
  underloadedGroups: string[];
};

/** Ниже этой доли выполнения план считается под угрозой. */
export const ADHERENCE_WARN_THRESHOLD = 0.7;
export const ADHERENCE_CRITICAL_THRESHOLD = 0.5;
/** За сколько дней до конца плана пора напомнить о продлении или новом плане. */
export const PLAN_ENDING_DAYS = 7;
const DAY_MS = 86_400_000;

export function buildPlanSignals(input: PlanSignalsInput): PlanSignal[] {
  const signals: PlanSignal[] = [];

  if (
    input.adherenceRate !== null &&
    input.adherenceRate < ADHERENCE_CRITICAL_THRESHOLD
  ) {
    signals.push({
      code: "adherence_low",
      severity: "critical",
      message: `Выполнено ${Math.round(input.adherenceRate * 100)}% тренировок с известным исходом — план под угрозой`,
      details: { adherenceRate: input.adherenceRate },
    });
  } else if (
    input.adherenceRate !== null &&
    input.adherenceRate < ADHERENCE_WARN_THRESHOLD
  ) {
    signals.push({
      code: "adherence_low",
      severity: "warn",
      message: `Выполнено ${Math.round(input.adherenceRate * 100)}% тренировок — риск не успеть к цели`,
      details: { adherenceRate: input.adherenceRate },
    });
  }

  const missed = input.missedSlots + input.explicitlySkippedSlots;
  if (missed > 0) {
    signals.push({
      code: "slots_missed",
      severity: missed >= 3 ? "warn" : "info",
      message: `Пропущено слотов: ${missed} — перенеси их или пересобери расписание`,
      details: {
        missedSlots: input.missedSlots,
        explicitlySkippedSlots: input.explicitlySkippedSlots,
      },
    });
  }

  if (input.movedSlots > 0) {
    signals.push({
      code: "slots_moved",
      severity: "info",
      message: `Перенесено слотов: ${input.movedSlots}`,
      details: { movedSlots: input.movedSlots },
    });
  }

  if (input.targetsBehind.length > 0) {
    signals.push({
      code: "targets_behind",
      severity: "warn",
      message: `Отстаём от графика по целям: ${input.targetsBehind.join(", ")}`,
      details: { targets: input.targetsBehind },
    });
  }

  if (input.plateauVerdict === "plateau" || input.plateauVerdict === "regression") {
    signals.push({
      code: "plateau",
      severity: input.plateauVerdict === "regression" ? "critical" : "warn",
      message:
        input.plateauVerdict === "regression"
          ? "Результат снижается — пересмотри объём и восстановление"
          : "Рост остановился — пересмотри нагрузку или подходы",
      details: { verdict: input.plateauVerdict },
    });
  }

  if (input.recoveryConflicts > 0) {
    signals.push({
      code: "recovery_conflicts",
      severity: "warn",
      message: `Конфликтов восстановления: ${input.recoveryConflicts} — группы нагружаются раньше окна`,
      details: { conflicts: input.recoveryConflicts },
    });
  }

  if (input.burnoutRisk) {
    signals.push({
      code: "burnout_risk",
      severity: "critical",
      message: "Признаки выгорания по чекапам — снизь объём",
    });
  }

  if (input.underloadedGroups.length > 0) {
    signals.push({
      code: "underloaded_groups",
      severity: "info",
      message: `Недогруженные группы: ${input.underloadedGroups.join(", ")}`,
      details: { groups: input.underloadedGroups },
    });
  }

  const daysLeft = Math.ceil((input.endDate.getTime() - input.now.getTime()) / DAY_MS);
  if (daysLeft >= 0 && daysLeft <= PLAN_ENDING_DAYS) {
    signals.push({
      code: "plan_ending",
      severity: "info",
      message: `До конца плана ${daysLeft} дн. — пора подводить итоги или планировать следующий`,
      details: { daysLeft },
    });
  }

  return signals;
}

import { DifficultyChoice } from "@prisma/client";
import {
  CheckupFlags,
  CheckupWellbeing,
  DifficultyChoiceName,
} from "@/app/checkup/types";
import { formatCheckupFlag } from "@/core/checkup";
import { isBurnoutRisk } from "@/core/burnout";

type CheckupData = {
  sleep: number;
  nutrition: number;
  preWorkoutTaken: boolean | null;
  stressPresent: boolean | null;
  burnoutScore: number | null;
  difficultyChoice: DifficultyChoice | null;
};

type Props = {
  checkup: CheckupData;
};

export function CheckupSummary({ checkup }: Props) {
  const { burnoutScore, difficultyChoice } = checkup;

  return (
    <div className="mb-3">
      <div className="chip-row">
        <span className="chip-label">Чекап:</span>
        {CheckupWellbeing.map(({ label, key }) => (
          <span
            className="stat-chip"
            key={label}
            title={`${label}: ${checkup[key]} из 5`}
          >
            <span className="chip-label">{label}</span>
            <b>{checkup[key]}</b>
          </span>
        ))}
        {CheckupFlags.map((flag) => {
          const { text, isKnown } = formatCheckupFlag(checkup[flag.key], flag);
          return (
            <span
              className="stat-chip"
              key={flag.label}
              title={`${flag.label}: ${text}`}
            >
              <span className="chip-label">{flag.label}</span>
              <b className={isKnown ? undefined : "fw-normal text-muted"}>
                {text}
              </b>
            </span>
          );
        })}
        {burnoutScore !== null && (
          <span
            className={
              isBurnoutRisk(burnoutScore)
                ? "stat-chip text-danger"
                : "stat-chip"
            }
            title="Средний балл четырёх вопросов о состоянии (1–5)"
          >
            <span className="chip-label">Выгорание</span>
            <b>{burnoutScore.toFixed(1)}</b>
          </span>
        )}
        {difficultyChoice && (
          <span
            className="tag-chip tag-chip-strong"
            title="Выбранный режим тренировки"
          >
            {DifficultyChoiceName[difficultyChoice]}
          </span>
        )}
      </div>
    </div>
  );
}

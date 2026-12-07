"use client";

import type {
  DifficultyChoice,
  PersonalRecord,
  Purpose,
  Training,
  TrainingRating,
} from "@prisma/client";
import Link from "next/link";
import moment from "moment/moment";
import { useMemo } from "react";
import type { ReactNode } from "react";
import classNames from "classnames";
import type { MuscleGroupTitleToExercisesCnt } from "@/app/trainings/page";
import type { TrainingDynamics } from "@/core/dynamics";
import {
  RATING_LABEL,
  computeMuscleLoadBreakdown,
  computePurposeShares,
  formatTonnage,
  pickBestRecord,
  resolveTrainingStatus,
  sumApproachSets,
  sumTrainingVolume,
  summarizeWarmUp,
  tallyRatings,
  topMuscleGroups,
  type TrainingStatus,
} from "@/core/trainingSummary";
import { formatShortDate } from "@/tools/dates";
import { PurposeText } from "@/components/PurposeText";
import {
  CheckupFlags,
  CheckupWellbeing,
  DifficultyChoiceName,
} from "@/app/checkup/types";
import { formatCheckupFlag } from "@/core/checkup";
import { isBurnoutRisk } from "@/core/burnout";
import {
  formatRecordDelta,
  formatRecordValue,
} from "@/components/records/format";
import { TrainingRatingEmoji } from "@/app/trainings/components/TrainingRatingEmoji";

type ListExercise = {
  id: number;
  purpose: Purpose;
  rating: TrainingRating;
  completedAt: Date | null;
  liftedSum: number;
  liftedCountTotal: number;
  ApproachGroup: { count: number };
  Action: { title: string };
};

type ListCheckup = {
  sleep: number;
  nutrition: number;
  preWorkoutTaken: boolean | null;
  stressPresent: boolean | null;
  burnoutScore: number | null;
  difficultyChoice: DifficultyChoice | null;
};

type ListWarmUp = {
  estimatedTimeSec: number;
  isSkipped: boolean;
  completedAt: Date | null;
  durationSec: number | null;
};

type ListRecord = Pick<
  PersonalRecord,
  "id" | "type" | "isAllTime" | "value" | "reps" | "previousValue"
> & { Action: { title: string } };

type Props = {
  training: Training & {
    TrainingExercise: ListExercise[];
    MuscleLoad: {
      plannedLoad: number;
      executedLoad: number;
      agonyCnt: number;
      MuscleGroup: { title: string };
    }[];
    Checkup: ListCheckup | null;
    WarmUp: ListWarmUp | null;
    PersonalRecords: ListRecord[];
  };
  muscleGroupsCounts?: MuscleGroupTitleToExercisesCnt;
  dynamics?: TrainingDynamics;
  now: Date;
};

const STATUS_LABEL: Record<Exclude<TrainingStatus, "done">, string> = {
  active: "В процессе",
  planned: "Запланирована",
  missed: "Не выполнена",
};

type Part = { key: string; node: ReactNode };

// Факты одной группы: разделитель между ними рисует CSS, а nowrap
// не даёт фразе вроде «Грудь 41%» разорваться на две строки
function FactParts({ parts }: { parts: Part[] }) {
  return (
    <>
      {parts.map(({ key, node }) => (
        <span className="fact-part" key={key}>
          {node}
        </span>
      ))}
    </>
  );
}

function Fact({ label, parts }: { label: string; parts: Part[] }) {
  return (
    <div className="fact-row">
      <dt>{label}</dt>
      <dd>
        <FactParts parts={parts} />
      </dd>
    </div>
  );
}

export function TrainingListCard({
  training,
  muscleGroupsCounts,
  dynamics,
  now,
}: Props) {
  const exercises = training.TrainingExercise;
  const exercisesCnt = exercises.length;
  const checkup = training.Checkup;

  const title = useMemo(() => {
    const groups = topMuscleGroups(muscleGroupsCounts ?? {});
    if (groups.length) return groups.join(" · ");
    return exercisesCnt ? "Мышцы не заданы" : "Без упражнений";
  }, [muscleGroupsCounts, exercisesCnt]);

  const status = resolveTrainingStatus(training, now);
  const isDone = status === "done";

  const realMins =
    training.startedAt && training.completedAt
      ? moment(training.completedAt).diff(training.startedAt, "minute")
      : null;
  const plannedMins = Math.round(training.timeScoreInMins);

  // Нулевая оценка означает отсутствие данных, а не лёгкую тренировку.
  const planScore = training.difficultyScore;
  const factScore = training.executedDifficultyScore;
  const hasScore = planScore > 0 || factScore > 0;

  const delta =
    dynamics?.hasEnoughData && dynamics.relativeToMean !== null
      ? dynamics.relativeToMean
      : null;

  const mainPurpose = useMemo(
    () => computePurposeShares(exercises.map((e) => e.purpose))[0] ?? null,
    [exercises],
  );

  const breakdown = useMemo(() => {
    const loads = training.MuscleLoad.map((l) => ({
      title: l.MuscleGroup.title,
      plannedLoad: l.plannedLoad,
      executedLoad: l.executedLoad,
      agonyCnt: l.agonyCnt,
    }));
    // Пока фоновый расчёт не готов, показываем доли упражнений.
    const source = loads.length
      ? loads
      : Object.entries(muscleGroupsCounts ?? {}).map(([title, cnt]) => ({
          title,
          plannedLoad: 0,
          executedLoad: 0,
          agonyCnt: cnt,
        }));
    return computeMuscleLoadBreakdown(source, { executed: isDone });
  }, [training.MuscleLoad, muscleGroupsCounts, isDone]);

  const volume = useMemo(() => sumTrainingVolume(exercises), [exercises]);
  const hasVolume = volume.tonnageKg > 0 || volume.reps > 0;
  const setsCnt = useMemo(
    () => sumApproachSets(exercises.map((e) => e.ApproachGroup.count)),
    [exercises],
  );

  const ratings = useMemo(() => tallyRatings(exercises), [exercises]);
  const warmUp = useMemo(
    () => summarizeWarmUp(training.WarmUp, { isDone }),
    [training.WarmUp, isDone],
  );

  const records = training.PersonalRecords;
  const recordsCnt = records.length;
  const bestRecord = useMemo(() => pickBestRecord(records), [records]);

  const exercisePreview = useMemo(
    () => exercises.map((e) => e.Action.title).join(", "),
    [exercises],
  );

  // Тот же порядок, что на странице тренировки: план серым → факт жирным
  const scoreNode =
    planScore > 0 && factScore > 0 ? (
      <span
        className="d-inline-flex align-items-baseline column-gap-1"
        title="Плановая сложность → сложность по фактическим подъёмам"
      >
        <span className="text-muted">{planScore.toFixed(1)}</span>
        <span className="text-muted small">&rarr;</span>
        <b>{factScore.toFixed(1)}</b>
      </span>
    ) : factScore > 0 ? (
      <b title="Сложность по фактическим подъёмам">{factScore.toFixed(1)}</b>
    ) : (
      <span title="Плановая сложность">{planScore.toFixed(1)}</span>
    );

  const scoreParts = [
    { key: "score", node: scoreNode },
    delta !== null && {
      key: "delta",
      node: (
        <span
          className={classNames({ "text-success": delta >= 0 })}
          title="Сложность относительно среднего по этой же нити тренировок"
        >
          {delta > 0 ? "+" : ""}
          {delta.toFixed(0)}% к среднему
        </span>
      ),
    },
  ].filter(Boolean) as Part[];

  const volumeParts = [
    volume.tonnageKg > 0 && {
      key: "tonnage",
      node: <b>{formatTonnage(volume.tonnageKg)}</b>,
    },
    volume.reps > 0 && {
      key: "reps",
      node: (
        <>
          <b>{volume.reps}</b> повт.
        </>
      ),
    },
    setsCnt > 0 && {
      key: "sets",
      node: (
        <>
          <b>{setsCnt}</b> подх.
        </>
      ),
    },
  ].filter(Boolean) as Part[];

  const timeParts: Part[] = isDone
    ? realMins !== null
      ? [
          {
            key: "fact",
            node: (
              <>
                <b>{realMins}</b> мин
              </>
            ),
          },
        ]
      : []
    : plannedMins > 0
      ? [
          {
            key: "plan",
            node: (
              <>
                ~<b>{plannedMins}</b> мин
              </>
            ),
          },
        ]
      : [];

  const warmUpPart = warmUp && {
    key: "warmup",
    node: (
      <>
        разминка{" "}
        <b className={warmUp.isSkipped ? "text-muted fw-normal" : undefined}>
          {warmUp.text}
        </b>
      </>
    ),
  };

  const loadParts = [
    ...breakdown.segments.map((s) => ({
      key: s.title,
      node: (
        <>
          {s.title} <b>{Math.round(s.share)}%</b>
        </>
      ),
    })),
    breakdown.restCnt > 0 && {
      key: "rest",
      node: (
        <span className="text-muted" title="Остальные мышечные группы">
          +{breakdown.restCnt} гр. {Math.round(breakdown.restShare)}%
        </span>
      ),
    },
  ].filter(Boolean) as Part[];

  const ratingParts = ratings.map(({ rating, cnt }) => ({
    key: rating,
    node: (
      <span title={RATING_LABEL[rating]}>
        <TrainingRatingEmoji rating={rating} /> <b>{cnt}</b>
      </span>
    ),
  }));

  const hasFacts =
    hasScore ||
    hasVolume ||
    loadParts.length > 0 ||
    timeParts.length > 0 ||
    !!warmUpPart ||
    ratingParts.length > 0 ||
    !!checkup ||
    recordsCnt > 0 ||
    !!training.commonComment;

  return (
    <li className="list-group-item training-card">
      <div className="training-card-body">
        <div className="training-card-summary">
          <div className="d-flex flex-wrap align-items-baseline gap-2">
            <h2 className="h6 mb-0">
              <Link
                href={`/trainings/${training.id}`}
                className="training-card-title stretched-link"
                aria-label={`${title}, ${formatShortDate(training.plannedTo)}`}
              >
                {title}
              </Link>
            </h2>
            {mainPurpose && (
              <span className="text-muted training-card-purpose">
                (<PurposeText purpose={mainPurpose.purpose} brackets={false} />
                {mainPurpose.share < 100 && ` · ${mainPurpose.share}%`})
              </span>
            )}
          </div>
          <div className="training-card-meta small text-muted">
            <time dateTime={moment(training.plannedTo).format("YYYY-MM-DD")}>
              {formatShortDate(training.plannedTo)}
            </time>
            <span>{exercisesCnt} упр.</span>
            {training.isCircuit && <span>Круговая</span>}
            {!isDone && (
              <span
                className={classNames("training-card-status", {
                  "text-primary": status === "active",
                })}
              >
                {STATUS_LABEL[status]}
              </span>
            )}
          </div>
          {exercisePreview && (
            <p className="training-card-exercises small text-muted mb-0 clamp-1">
              {exercisePreview}
            </p>
          )}
        </div>

        {hasFacts && (
          <dl className="training-card-facts">
            {hasScore && (
              <div className="fact-row">
                <dt>Сложность</dt>
                <dd>
                  <Link
                    href="/trainings/dynamics"
                    className="training-card-score"
                    title="Открыть динамику сложности тренировок"
                  >
                    <FactParts parts={scoreParts} />
                  </Link>
                </dd>
              </div>
            )}

            {hasVolume && <Fact label="Объём" parts={volumeParts} />}

            {loadParts.length > 0 && (
              <Fact
                label={breakdown.basis === "count" ? "Упражнения" : "Нагрузка"}
                parts={loadParts}
              />
            )}

            {(timeParts.length > 0 || warmUpPart) && (
              <Fact
                label="Время"
                parts={warmUpPart ? [...timeParts, warmUpPart] : timeParts}
              />
            )}

            {ratingParts.length > 0 && (
              <Fact label="Оценки" parts={ratingParts} />
            )}

            {checkup && (
              <div className="fact-row fact-row-stack">
                <dt>Чекап</dt>
                <dd>
                  <div className="chip-row mb-0">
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
                      const { text, isKnown } = formatCheckupFlag(
                        checkup[flag.key],
                        flag,
                      );
                      return (
                        <span
                          className="stat-chip"
                          key={flag.label}
                          title={`${flag.label}: ${text}`}
                        >
                          <span className="chip-label">{flag.label}</span>
                          <b
                            className={
                              isKnown ? undefined : "fw-normal text-muted"
                            }
                          >
                            {text}
                          </b>
                        </span>
                      );
                    })}
                    {checkup.burnoutScore !== null && (
                      <span
                        className={classNames("stat-chip", {
                          "text-danger": isBurnoutRisk(checkup.burnoutScore),
                        })}
                        title="Средний балл выгорания BAT-4 (1–5)"
                      >
                        <span className="chip-label">Выгорание</span>
                        <b>{checkup.burnoutScore.toFixed(1)}</b>
                      </span>
                    )}
                    {checkup.difficultyChoice && (
                      <span
                        className="tag-chip tag-chip-strong"
                        title="Выбранный режим тренировки"
                      >
                        {DifficultyChoiceName[checkup.difficultyChoice]}
                      </span>
                    )}
                  </div>
                </dd>
              </div>
            )}

            {recordsCnt > 0 && (
              <div className="fact-row">
                <dt>Рекорды</dt>
                <dd>
                  <span className="fact-part">
                    <b className="text-success">{recordsCnt}</b>
                  </span>
                  {bestRecord && (
                    <span className="training-card-record">
                      {bestRecord.Action.title}{" "}
                      <b>{formatRecordValue(bestRecord)}</b>{" "}
                      <span className="record-delta">
                        {formatRecordDelta(bestRecord)}
                      </span>
                    </span>
                  )}
                </dd>
              </div>
            )}

            {training.commonComment && (
              <div className="fact-row fact-row-stack">
                <dt>Комментарий</dt>
                <dd className="training-card-comment">
                  {training.commonComment}
                </dd>
              </div>
            )}
          </dl>
        )}
      </div>
    </li>
  );
}

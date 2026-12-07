"use client";

import React, { useState } from "react";
import SegmentedSlider from "@/components/SegmentedSlider";
import ToggleChip from "@/components/ToggleChip";
import { FaBolt, FaBrain } from "react-icons/fa6";
import { DifficultyChoice } from "@prisma/client";
import { saveCheckup } from "@/app/checkup/actions";
import { calculateBurnoutScore, isBurnoutRisk } from "@/core/burnout";
import { formatCheckupFlag } from "@/core/checkup";
import { CheckupFlags } from "@/app/checkup/types";

type Props = {
  trainingId: number;
  daysSinceLastTraining: number | null;
};

const WELLBEING_OPTIONS = [
  { value: "1", label: "1", hint: "Ужасно" },
  { value: "2", label: "2" },
  { value: "3", label: "3", hint: "Нормально" },
  { value: "4", label: "4" },
  { value: "5", label: "5", hint: "Отлично" },
];

const STATE_OPTIONS = [
  { value: "1", label: "1", hint: "Никогда" },
  { value: "2", label: "2" },
  { value: "3", label: "3", hint: "Иногда" },
  { value: "4", label: "4" },
  { value: "5", label: "5", hint: "Всегда" },
];

export function CheckupForm({ trainingId, daysSinceLastTraining }: Props) {
  const [sleep, setSleep] = useState("3");
  const [nutrition, setNutrition] = useState("3");
  const [preWorkoutTaken, setPreWorkoutTaken] = useState<boolean | null>(null);
  const [stressPresent, setStressPresent] = useState<boolean | null>(null);

  const [exhaustion, setExhaustion] = useState("1");
  const [distance, setDistance] = useState("1");
  const [cognitive, setCognitive] = useState("1");
  const [emotional, setEmotional] = useState("1");

  const [showBurnoutDecision, setShowBurnoutDecision] = useState(false);
  const [burnoutScore, setBurnoutScore] = useState(0);
  const [handling, setHandling] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  const flagValues = { preWorkoutTaken, stressPresent };

  const payload = (difficultyChoice: DifficultyChoice) => ({
    trainingId,
    sleep: parseInt(sleep),
    nutrition: parseInt(nutrition),
    preWorkoutTaken,
    stressPresent,
    burnoutExhaustion: parseInt(exhaustion),
    burnoutDistance: parseInt(distance),
    burnoutCognitive: parseInt(cognitive),
    burnoutEmotional: parseInt(emotional),
    difficultyChoice,
  });

  const handleSubmit = async () => {
    setHandling(true);
    try {
      const score = calculateBurnoutScore({
        exhaustion: parseInt(exhaustion),
        distance: parseInt(distance),
        cognitive: parseInt(cognitive),
        emotional: parseInt(emotional),
      });

      if (isBurnoutRisk(score)) {
        setBurnoutScore(score);
        setShowBurnoutDecision(true);
        setHandling(false);
        return;
      }

      await saveCheckup(payload(DifficultyChoice.NORMAL));
    } catch (e) {
      console.error(e);
    }
    setHandling(false);
  };

  const handleBurnoutChoice = async (choice: DifficultyChoice) => {
    setHandling(true);
    try {
      await saveCheckup(payload(choice));
    } catch (e) {
      console.error(e);
    }
    setHandling(false);
  };

  // Пропущенная анкета не становится ответом «нет»: записи в БД просто нет.
  const handleSkip = () => setDismissed(true);

  if (dismissed) return null;

  if (showBurnoutDecision) {
    return (
      <div className="card mb-3">
        <div className="card-body">
          <h5 className="card-title">
            Уровень выгорания: {burnoutScore.toFixed(1)}/5
          </h5>
          <p className="text-muted">
            Ты выгораешь. Тренировка поможет — погнали?
          </p>
          <div className="d-flex gap-2 flex-wrap">
            <button
              className="btn btn-danger"
              disabled={handling}
              onClick={() => handleBurnoutChoice(DifficultyChoice.BOOST)}
            >
              Ебашить
            </button>
            <button
              className="btn btn-outline-secondary"
              disabled={handling}
              onClick={() => handleBurnoutChoice(DifficultyChoice.NORMAL)}
            >
              Как есть
            </button>
            <button
              className="btn btn-outline-info"
              disabled={handling}
              onClick={() => handleBurnoutChoice(DifficultyChoice.EASY)}
            >
              Пощадить
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="card mb-3">
      <div className="card-body">
        <h5 className="card-title">Чекап перед тренировкой</h5>

        <div className="mb-3">
          <label className="form-label">Сон</label>
          <SegmentedSlider
            options={WELLBEING_OPTIONS}
            value={sleep}
            onChange={setSleep}
            ariaLabel="Качество сна"
          />
        </div>

        <div className="mb-3">
          <label className="form-label">Питание</label>
          <SegmentedSlider
            options={WELLBEING_OPTIONS}
            value={nutrition}
            onChange={setNutrition}
            ariaLabel="Качество питания"
          />
        </div>

        {CheckupFlags.map((flag) => {
          const value = flagValues[flag.key];
          const set =
            flag.key === "preWorkoutTaken"
              ? setPreWorkoutTaken
              : setStressPresent;
          return (
            <div className="mb-3" key={flag.key}>
              <label className="form-label">{flag.label}</label>
              <div className="d-flex align-items-center flex-wrap gap-2">
                <ToggleChip
                  checked={value === true}
                  onChange={set}
                  icon={
                    flag.key === "preWorkoutTaken" ? <FaBolt /> : <FaBrain />
                  }
                  label={flag.yes}
                  ariaLabel={`${flag.label}: ${flag.yes}`}
                  tone={flag.key === "stressPresent" ? "warning" : "secondary"}
                />
                {value !== true && (
                  <span className="text-muted small">
                    {
                      formatCheckupFlag(value, {
                        yes: flag.yes,
                        no: flag.no,
                      }).text
                    }
                  </span>
                )}
              </div>
            </div>
          );
        })}

        <hr />
        <p className="text-muted small">
          Как ты себя чувствуешь сейчас
          {daysSinceLastTraining === null
            ? " — выполненной тренировки ещё не было"
            : ` — с последней тренировки прошло ${daysSinceLastTraining} ${pluralDays(
                daysSinceLastTraining,
              )}`}
        </p>

        <div className="mb-3">
          <label className="form-label">Опустошённость</label>
          <SegmentedSlider
            options={STATE_OPTIONS}
            value={exhaustion}
            onChange={setExhaustion}
            ariaLabel="Ментальное истощение"
          />
        </div>

        <div className="mb-3">
          <label className="form-label">Потеря интереса</label>
          <SegmentedSlider
            options={STATE_OPTIONS}
            value={distance}
            onChange={setDistance}
            ariaLabel="Потеря интереса к делам"
          />
        </div>

        <div className="mb-3">
          <label className="form-label">Трудно сосредоточиться</label>
          <SegmentedSlider
            options={STATE_OPTIONS}
            value={cognitive}
            onChange={setCognitive}
            ariaLabel="Когнитивные трудности"
          />
        </div>

        <div className="mb-3">
          <label className="form-label">Эмоциональные срывы</label>
          <SegmentedSlider
            options={STATE_OPTIONS}
            value={emotional}
            onChange={setEmotional}
            ariaLabel="Эмоциональная нестабильность"
          />
        </div>

        <div className="d-flex gap-2 justify-content-end">
          <button
            className="btn btn-outline-secondary"
            disabled={handling}
            onClick={handleSkip}
          >
            Пропустить
          </button>
          <button
            className="btn btn-primary"
            disabled={handling}
            onClick={handleSubmit}
          >
            Далее
          </button>
        </div>
      </div>
    </div>
  );
}

function pluralDays(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return "день";
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return "дня";
  return "дней";
}

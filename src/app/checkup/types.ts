import { z } from "zod";
import { DifficultyChoice } from "@prisma/client";

export const CheckupFormFields = z.object({
  trainingId: z.number(),
  sleep: z.number().min(1).max(5),
  nutrition: z.number().min(1).max(5),
  preWorkoutTaken: z.boolean().nullable().optional(),
  stressPresent: z.boolean().nullable().optional(),
  burnoutExhaustion: z.number().min(1).max(5).nullable().optional(),
  burnoutDistance: z.number().min(1).max(5).nullable().optional(),
  burnoutCognitive: z.number().min(1).max(5).nullable().optional(),
  burnoutEmotional: z.number().min(1).max(5).nullable().optional(),
  difficultyChoice: z.nativeEnum(DifficultyChoice).nullable().optional(),
});

export type CheckupFormFieldsType = z.infer<typeof CheckupFormFields>;

export const DifficultyChoiceName: Record<DifficultyChoice, string> = {
  [DifficultyChoice.BOOST]: "Ебашить",
  [DifficultyChoice.NORMAL]: "Как есть",
  [DifficultyChoice.EASY]: "Пощадить",
};

export type CheckupWellbeingKey = "sleep" | "nutrition";

// Порядок и подписи показателей самочувствия общие для страницы тренировки
// и списка тренировок, чтобы одни и те же факты читались одинаково
export const CheckupWellbeing: { label: string; key: CheckupWellbeingKey }[] = [
  { label: "Сон", key: "sleep" },
  { label: "Питание", key: "nutrition" },
];

export type CheckupFlagKey = "preWorkoutTaken" | "stressPresent";

// Два вопроса перестали быть шкалой 1–5: у них честный ответ «да/нет»
export const CheckupFlags: {
  label: string;
  key: CheckupFlagKey;
  yes: string;
  no: string;
}[] = [
  { label: "Предтрен", key: "preWorkoutTaken", yes: "принял", no: "не принял" },
  { label: "Стресс", key: "stressPresent", yes: "есть", no: "нету" },
];

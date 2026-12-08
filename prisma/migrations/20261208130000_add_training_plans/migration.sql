-- CreateEnum
CREATE TYPE "PlanStatus" AS ENUM ('DRAFT', 'ACTIVE', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "PlanSlotStatus" AS ENUM ('PLANNED', 'MATERIALIZED', 'SKIPPED');

-- CreateEnum
CREATE TYPE "PlanTargetKind" AS ENUM ('EXERCISE_RESULT', 'EXERCISE_SCORE', 'BODY_WEIGHT', 'ADHERENCE', 'MUSCLE_LOAD', 'RECORD', 'TRAINING_COUNT');

-- CreateEnum
CREATE TYPE "PlanTargetDirection" AS ENUM ('UP', 'DOWN');

-- CreateTable
CREATE TABLE "TrainingPlan" (
    "id" SERIAL NOT NULL,
    "userId" TEXT NOT NULL,
    "periodId" INTEGER NOT NULL,
    "goalText" TEXT NOT NULL,
    "durationWeeks" INTEGER NOT NULL,
    "startDate" TIMESTAMP(3) NOT NULL,
    "endDate" TIMESTAMP(3) NOT NULL,
    "trainingsPerWeek" INTEGER NOT NULL,
    "preferredDays" INTEGER[],
    "preferredTime" TEXT,
    "progressionOpts" JSONB,
    "status" "PlanStatus" NOT NULL DEFAULT 'DRAFT',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TrainingPlan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlanTarget" (
    "id" SERIAL NOT NULL,
    "planId" INTEGER NOT NULL,
    "kind" "PlanTargetKind" NOT NULL,
    "actionId" INTEGER,
    "purpose" "Purpose",
    "muscleGroupId" INTEGER,
    "recordType" "PersonalRecordType",
    "baselineValue" DOUBLE PRECISION NOT NULL,
    "targetValue" DOUBLE PRECISION NOT NULL,
    "unit" TEXT NOT NULL,
    "direction" "PlanTargetDirection" NOT NULL DEFAULT 'UP',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlanTarget_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlanTemplate" (
    "id" SERIAL NOT NULL,
    "planId" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "focus" TEXT,

    CONSTRAINT "PlanTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlanTemplateExercise" (
    "id" SERIAL NOT NULL,
    "templateId" INTEGER NOT NULL,
    "actionId" INTEGER NOT NULL,
    "purpose" "Purpose" NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "PlanTemplateExercise_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlanSlot" (
    "id" SERIAL NOT NULL,
    "planId" INTEGER NOT NULL,
    "templateId" INTEGER,
    "plannedTo" TIMESTAMP(3) NOT NULL,
    "movedFrom" TIMESTAMP(3),
    "status" "PlanSlotStatus" NOT NULL DEFAULT 'PLANNED',
    "trainingId" INTEGER,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlanSlot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlanProgressionOptsChange" (
    "id" SERIAL NOT NULL,
    "planId" INTEGER NOT NULL,
    "periodId" INTEGER NOT NULL,
    "before" JSONB NOT NULL,
    "after" JSONB NOT NULL,
    "changedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlanProgressionOptsChange_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TrainingPlan_userId_periodId_status_idx" ON "TrainingPlan"("userId", "periodId", "status");

-- CreateIndex
CREATE INDEX "PlanTarget_planId_idx" ON "PlanTarget"("planId");

-- CreateIndex
CREATE UNIQUE INDEX "PlanTemplate_planId_name_key" ON "PlanTemplate"("planId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "PlanTemplateExercise_templateId_actionId_key" ON "PlanTemplateExercise"("templateId", "actionId");

-- CreateIndex
CREATE UNIQUE INDEX "PlanSlot_trainingId_key" ON "PlanSlot"("trainingId");

-- CreateIndex
CREATE INDEX "PlanSlot_planId_plannedTo_idx" ON "PlanSlot"("planId", "plannedTo");

-- CreateIndex
CREATE INDEX "PlanProgressionOptsChange_planId_changedAt_idx" ON "PlanProgressionOptsChange"("planId", "changedAt");

-- AddForeignKey
ALTER TABLE "TrainingPlan" ADD CONSTRAINT "TrainingPlan_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrainingPlan" ADD CONSTRAINT "TrainingPlan_periodId_fkey" FOREIGN KEY ("periodId") REFERENCES "TrainingPeriod"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanTarget" ADD CONSTRAINT "PlanTarget_planId_fkey" FOREIGN KEY ("planId") REFERENCES "TrainingPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanTarget" ADD CONSTRAINT "PlanTarget_actionId_fkey" FOREIGN KEY ("actionId") REFERENCES "Action"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanTarget" ADD CONSTRAINT "PlanTarget_muscleGroupId_fkey" FOREIGN KEY ("muscleGroupId") REFERENCES "MuscleGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanTemplate" ADD CONSTRAINT "PlanTemplate_planId_fkey" FOREIGN KEY ("planId") REFERENCES "TrainingPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanTemplateExercise" ADD CONSTRAINT "PlanTemplateExercise_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "PlanTemplate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanTemplateExercise" ADD CONSTRAINT "PlanTemplateExercise_actionId_fkey" FOREIGN KEY ("actionId") REFERENCES "Action"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanSlot" ADD CONSTRAINT "PlanSlot_planId_fkey" FOREIGN KEY ("planId") REFERENCES "TrainingPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanSlot" ADD CONSTRAINT "PlanSlot_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "PlanTemplate"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanSlot" ADD CONSTRAINT "PlanSlot_trainingId_fkey" FOREIGN KEY ("trainingId") REFERENCES "Training"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanProgressionOptsChange" ADD CONSTRAINT "PlanProgressionOptsChange_planId_fkey" FOREIGN KEY ("planId") REFERENCES "TrainingPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanProgressionOptsChange" ADD CONSTRAINT "PlanProgressionOptsChange_periodId_fkey" FOREIGN KEY ("periodId") REFERENCES "TrainingPeriod"("id") ON DELETE CASCADE ON UPDATE CASCADE;

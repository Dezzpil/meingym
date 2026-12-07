-- AlterTable
ALTER TABLE "Checkup" ADD COLUMN     "preWorkoutTaken" BOOLEAN,
ADD COLUMN     "stressPresent" BOOLEAN,
ALTER COLUMN "preWorkout" DROP NOT NULL,
ALTER COLUMN "stress" DROP NOT NULL;

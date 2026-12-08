import { BiErrorAlt, BiErrorCircle, BiInfoCircle } from "react-icons/bi";
import type { PlanSignal, PlanSignalSeverity } from "@/core/planSignals";
import { SIGNAL_SEVERITY_LABEL } from "@/app/trainings/plan/view";

const SEVERITY_ICON: Record<PlanSignalSeverity, typeof BiInfoCircle> = {
  info: BiInfoCircle,
  warn: BiErrorAlt,
  critical: BiErrorCircle,
};

type Props = {
  signals: PlanSignal[];
};

/** Сигналы плана: критичные отличаются от предупреждений цветом и иконкой. */
export default function PlanSignals({ signals }: Props) {
  if (signals.length === 0) return null;

  return (
    <section className="mb-4" aria-labelledby="plan-signals-title">
      <h2 id="plan-signals-title" className="h5 mb-3">
        Сигналы
      </h2>
      <div className="plan-signals">
        {signals.map((signal) => {
          const Icon = SEVERITY_ICON[signal.severity];
          return (
            <div
              key={`${signal.code}-${signal.message}`}
              className={`plan-signal plan-signal-${signal.severity}`}
            >
              <span className="plan-signal-icon" aria-hidden="true">
                <Icon />
              </span>
              <div>
                <div className="fw-semibold">
                  {SIGNAL_SEVERITY_LABEL[signal.severity]}
                </div>
                <div>{signal.message}</div>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

import moment from "moment";
import { DateFormat, TimeFormat } from "@/tools/dates";
import { diffOpts } from "@/app/trainings/plan/view";

type OptsChange = {
  changedAt: Date;
  before: unknown;
  after: unknown;
};

type Props = {
  changes: OptsChange[];
};

/** Аудит: какие опции прогрессии периода план перезаписал при активации. */
export default function PlanOptsChanges({ changes }: Props) {
  const blocks = changes
    .map((change) => ({
      changedAt: change.changedAt,
      rows: diffOpts(change.before, change.after),
    }))
    .filter((block) => block.rows.length > 0);

  if (blocks.length === 0) return null;

  return (
    <section className="mb-4" aria-labelledby="plan-opts-title">
      <h2 id="plan-opts-title" className="h5 mb-3">
        Опции прогрессии изменены планом
      </h2>
      {blocks.map((block) => (
        <div className="card mb-2" key={block.changedAt.toISOString()}>
          <div className="card-body">
            <div className="small text-muted mb-2">
              {moment(block.changedAt).format(DateFormat)}{" "}
              {moment(block.changedAt).format(TimeFormat)}
            </div>
            <div className="table-responsive">
              <table className="table table-sm align-middle plan-table mb-0">
                <thead>
                  <tr>
                    <th scope="col">Параметр</th>
                    <th scope="col">Было</th>
                    <th scope="col">Стало</th>
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row) => (
                    <tr key={row.field}>
                      <td>{row.label}</td>
                      <td className="text-muted">{row.before}</td>
                      <td className="fw-semibold">{row.after}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ))}
    </section>
  );
}

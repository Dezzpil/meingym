import type { Prisma } from "@prisma/client";

type JsonValue = Prisma.JsonValue;

function formatNumber(value: number): string {
  if (Number.isInteger(value)) return String(value);
  return String(Number(value.toFixed(2)));
}

function isJsonObject(value: JsonValue): value is Prisma.JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function Empty() {
  return <span className="text-muted">—</span>;
}

function PayloadEntries({ value }: { value: Prisma.JsonObject }) {
  const entries = Object.entries(value).filter(
    ([, item]) => item !== undefined,
  ) as [string, JsonValue][];

  if (entries.length === 0) return <Empty />;

  return (
    <div className="table-responsive">
      <table className="table table-sm mb-0">
        <tbody>
          {entries.map(([key, item]) => (
            <tr key={key}>
              <th scope="row" className="w-25 fw-normal text-muted">
                {key}
              </th>
              <td>
                <PayloadValue value={item} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PayloadValue({ value }: { value: JsonValue }) {
  if (value === null) return <Empty />;
  if (typeof value === "boolean") return <>{value ? "да" : "нет"}</>;
  if (typeof value === "number") return <>{formatNumber(value)}</>;
  if (typeof value === "string") return <>{value}</>;
  if (Array.isArray(value)) {
    if (value.length === 0) return <Empty />;
    return (
      <ul className="list-unstyled mb-0 d-flex flex-column gap-2">
        {value.map((item, index) => (
          <li key={index}>
            <PayloadValue value={item} />
          </li>
        ))}
      </ul>
    );
  }
  return <PayloadEntries value={value} />;
}

export default function DigestPayload({ payload }: { payload: JsonValue }) {
  return <PayloadValue value={payload} />;
}

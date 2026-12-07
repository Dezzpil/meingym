import Link from "next/link";
import moment from "moment";
import { prisma } from "@/tools/db";
import { getCurrentUserId } from "@/tools/auth";
import { DateFormat } from "@/tools/dates";
import DigestPayload from "./components/DigestPayload";

export const dynamic = "force-dynamic";

const WEEKS_LIMIT = 52;

export default async function DigestsPage() {
  const userId = await getCurrentUserId();
  const digests = await prisma.weeklyDigest.findMany({
    where: { userId },
    orderBy: { weekStart: "desc" },
    take: WEEKS_LIMIT,
    select: { id: true, weekStart: true, payload: true, createdAt: true },
  });

  return (
    <>
      <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3">
        <h1 className="h3 mb-0">Еженедельные сводки</h1>
        <Link className="btn btn-outline-primary" href="/mcp-tokens">
          MCP-токены
        </Link>
      </div>

      <p className="text-muted">
        Готовая сводка прошедшей недели: тренировки, нагрузка по группам мышц,
        самочувствие и рекорды. Эти же данные отдаёт инструмент{" "}
        <code>get_weekly_digest</code> MCP-сервера.
      </p>

      {digests.length === 0 ? (
        <div className="card">
          <div className="card-body">
            <h5 className="card-title">Сводок пока нет</h5>
            <p className="text-muted mb-0">
              Сводка собирается фоновой задачей раз в неделю по завершённой
              неделе и появится здесь автоматически. Чтобы получать её в
              сторонних агентах, выпустите токен на странице{" "}
              <Link href="/mcp-tokens">MCP-токены</Link>.
            </p>
          </div>
        </div>
      ) : (
        <div className="d-flex flex-column gap-3">
          {digests.map((digest, index) => (
            <details
              key={digest.id}
              className="border rounded p-3"
              open={index === 0}
            >
              <summary className="fw-semibold">
                Неделя с {moment(digest.weekStart).format(DateFormat)}
                <span className="text-muted fw-normal small ms-2">
                  собрана {moment(digest.createdAt).format(DateFormat)}
                </span>
              </summary>
              <div className="mt-3">
                <DigestPayload payload={digest.payload} />
              </div>
            </details>
          ))}
        </div>
      )}
    </>
  );
}

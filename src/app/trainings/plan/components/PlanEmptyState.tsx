import Link from "next/link";
import { BiCalendarPlus } from "react-icons/bi";

const START_REQUIREMENTS = [
  "цель плана словами — что именно хочешь получить к концу;",
  "длительность: 2, 4, 6 или 8 недель;",
  "регулярность: 2, 3 или 4 тренировки в неделю;",
  "удобные дни недели и время тренировок;",
  "измеримые цели — например, вес в упражнении, рекорд или вес тела;",
  "шаблоны тренировок: состав упражнений на каждый день.",
];

/** Пустое состояние: план создаёт агент, поэтому объясняем, как его подключить. */
export default function PlanEmptyState() {
  return (
    <div className="plan-empty-state">
      <div>
        <div className="mb-3 text-secondary opacity-50">
          <BiCalendarPlus size={48} />
        </div>
        <h2 className="h4 fw-bold">Плана тренировок пока нет</h2>
        <p className="text-muted">
          План создаёт агент через MCP: он раскладывает тренировки на весь период,
          ставит измеримые цели и следит за их выполнением. Здесь появится
          расписание, прогресс по целям и сигналы.
        </p>
      </div>
      <div>
        <ul className="plan-empty-requirements text-muted">
          {START_REQUIREMENTS.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
        <div className="d-flex flex-wrap justify-content-center gap-2">
          <Link className="btn btn-outline-primary" href="/mcp-connect">
            Как подключить агента
          </Link>
          <Link className="btn btn-outline-secondary" href="/mcp-tokens">
            MCP-токены
          </Link>
          <Link className="btn btn-outline-secondary" href="/trainings">
            К тренировкам
          </Link>
        </div>
        <p className="small text-muted mt-3 mb-0">
          Агенту нужен токен с правом записи — выпусти его на странице MCP-токенов.
        </p>
      </div>
    </div>
  );
}

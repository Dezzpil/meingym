process.env.MOBILE_JWT_SECRET = "test-jwt-secret-key";
process.env.MOBILE_JWT_EXPIRES_IN_SECONDS = "3600";

import { describe, it, before, beforeEach, after, mock } from "node:test";
import { expect } from "chai";
import { NextRequest } from "next/server";

// ─── Dynamic module references ─────────────────────────────────────────
let GET: (request: NextRequest) => Promise<Response>;
let POST: (
  request: NextRequest,
  context: { params: { slotId: string } },
) => Promise<Response>;

let verifyMobileTokenImpl: (token: string) => Promise<{ userId: string } | null>;
let getPlanForMobileImpl: (...args: any[]) => Promise<any>;
let skipPlanSlotForMobileImpl: (...args: any[]) => Promise<any>;
let movePlanSlotForMobileImpl: (...args: any[]) => Promise<any>;

const USER_ID = "user-123";
const VALID_TOKEN = "valid-token";
const SLOT_ID = 42;

function emptyPlanResponse() {
  return {
    plan: null,
    targets: [],
    slots: [],
    stats: null,
    signals: [],
    optsChanges: [],
  };
}

function slotActionResponse() {
  return {
    slot: {
      id: SLOT_ID,
      plannedTo: "2026-12-20T18:00:00.000Z",
      movedFrom: null,
      status: "SKIPPED",
      templateId: 7,
      templateName: "Силовая А",
      trainingId: null,
      note: null,
    },
    warnings: [],
  };
}

function resetMocks() {
  verifyMobileTokenImpl = async () => ({ userId: USER_ID });
  getPlanForMobileImpl = async () => emptyPlanResponse();
  skipPlanSlotForMobileImpl = async () => slotActionResponse();
  movePlanSlotForMobileImpl = async () => slotActionResponse();
}

// ─── Helpers ───────────────────────────────────────────────────────────
function buildGetRequest(authHeader?: string): NextRequest {
  const headers = new Headers();
  if (authHeader) headers.set("authorization", authHeader);

  return new NextRequest("https://example.com/api/mobile/v1/plan", { headers });
}

function buildPostRequest(
  body: unknown,
  authHeader?: string,
  slotId: string = String(SLOT_ID),
): NextRequest {
  const headers = new Headers();
  headers.set("content-type", "application/json");
  if (authHeader) headers.set("authorization", authHeader);

  return new NextRequest(
    `https://example.com/api/mobile/v1/plan/slots/${slotId}`,
    {
      method: "POST",
      headers,
      body: typeof body === "string" ? body : JSON.stringify(body),
    },
  );
}

function domainError(message: string, status: number): Error {
  return Object.assign(new Error(message), { status });
}

// ─── Module mocks ──────────────────────────────────────────────────────
describe("/api/mobile/v1/plan", () => {
  before(async () => {
    resetMocks();

    (mock as any).module("@/mobile/tools/jwt", {
      namedExports: {
        verifyMobileToken: (token: string) => verifyMobileTokenImpl(token),
      },
    });

    (mock as any).module("@/mobile/plan", {
      namedExports: {
        getPlanForMobile: (...args: any[]) => getPlanForMobileImpl(...args),
        skipPlanSlotForMobile: (...args: any[]) =>
          skipPlanSlotForMobileImpl(...args),
        movePlanSlotForMobile: (...args: any[]) =>
          movePlanSlotForMobileImpl(...args),
      },
    });

    const planRoute = await import("@/app/api/mobile/v1/plan/route");
    GET = planRoute.GET;

    const slotRoute = await import(
      "@/app/api/mobile/v1/plan/slots/[slotId]/route"
    );
    POST = slotRoute.POST;
  });

  beforeEach(() => {
    resetMocks();
  });

  after(() => {
    mock.restoreAll();
  });

  // ═══════════════════════════════════════════════════════════════════════
  // GET
  // ═══════════════════════════════════════════════════════════════════════
  describe("GET", () => {
    it("returns 401 when authorization header is missing", async () => {
      const response = await GET(buildGetRequest());

      expect(response.status).to.equal(401);
      const body = await response.json();
      expect(body.error).to.equal(
        "Authorization header with Bearer token is required",
      );
    });

    it("returns 401 when authorization header is not Bearer", async () => {
      const response = await GET(buildGetRequest("Basic dXNlcjpwYXNz"));

      expect(response.status).to.equal(401);
      const body = await response.json();
      expect(body.error).to.equal(
        "Authorization header with Bearer token is required",
      );
    });

    it("returns 401 when token is invalid or expired", async () => {
      verifyMobileTokenImpl = async () => null;

      const response = await GET(buildGetRequest(`Bearer ${VALID_TOKEN}`));

      expect(response.status).to.equal(401);
      const body = await response.json();
      expect(body.error).to.equal("Invalid or expired token");
    });

    it("returns 200 with plan: null when there is no active plan", async () => {
      getPlanForMobileImpl = async () => emptyPlanResponse();

      const response = await GET(buildGetRequest(`Bearer ${VALID_TOKEN}`));

      expect(response.status).to.equal(200);
      const body = await response.json();
      expect(body.plan).to.equal(null);
      expect(body.targets).to.deep.equal([]);
      expect(body.slots).to.deep.equal([]);
      expect(body.stats).to.equal(null);
      expect(body.signals).to.deep.equal([]);
      expect(body.optsChanges).to.deep.equal([]);
    });

    it("passes userId to getPlanForMobile and returns its payload as is", async () => {
      const payload = {
        plan: {
          id: 3,
          periodId: 11,
          goalText: "Жим 100 кг",
          status: "ACTIVE",
          durationWeeks: 8,
          startDate: "2026-12-01T00:00:00.000Z",
          endDate: "2027-01-26T00:00:00.000Z",
          trainingsPerWeek: 3,
          preferredDays: [1, 3, 5],
          preferredTime: "18:00",
        },
        targets: [
          {
            id: 1,
            kind: "EXERCISE_RESULT",
            label: "Жим лёжа",
            unit: "кг",
            baselineValue: 80,
            targetValue: 100,
            direction: "UP",
            fact: 85,
            expected: 90,
            progress: 0.25,
            weekIndex: 2,
            status: "behind",
          },
        ],
        slots: [
          {
            id: SLOT_ID,
            plannedTo: "2026-12-20T18:00:00.000Z",
            movedFrom: null,
            status: "PLANNED",
            state: "planned",
            templateId: 7,
            templateName: "Силовая А",
            trainingId: null,
            note: null,
          },
        ],
        stats: {
          total: 1,
          completed: 0,
          active: 0,
          planned: 1,
          missed: 0,
          skipped: 0,
          moved: 0,
          adherenceRate: null,
        },
        signals: [
          {
            code: "targets_behind",
            severity: "warn",
            message: "Отстаём от графика по целям: Жим лёжа",
          },
        ],
        optsChanges: [
          {
            changedAt: "2026-12-01T00:00:00.000Z",
            before: { step: 2 },
            after: { step: 2.5 },
          },
        ],
      };

      let capturedUserId: string | undefined;
      getPlanForMobileImpl = async (userId: string) => {
        capturedUserId = userId;
        return payload;
      };

      const response = await GET(buildGetRequest(`Bearer ${VALID_TOKEN}`));

      expect(response.status).to.equal(200);
      expect(await response.json()).to.deep.equal(payload);
      expect(capturedUserId).to.equal(USER_ID);
    });

    it("returns 500 when getPlanForMobile throws an unexpected error", async () => {
      getPlanForMobileImpl = async () => {
        throw new Error("database unreachable");
      };

      const response = await GET(buildGetRequest(`Bearer ${VALID_TOKEN}`));

      expect(response.status).to.equal(500);
      const body = await response.json();
      expect(body.error).to.equal("Internal server error");
    });
  });

  // ═══════════════════════════════════════════════════════════════════════
  // POST
  // ═══════════════════════════════════════════════════════════════════════
  describe("POST /plan/slots/:slotId", () => {
    it("returns 401 when authorization header is missing", async () => {
      const response = await POST(buildPostRequest({ action: "skip" }), {
        params: { slotId: String(SLOT_ID) },
      });

      expect(response.status).to.equal(401);
      const body = await response.json();
      expect(body.error).to.equal(
        "Authorization header with Bearer token is required",
      );
    });

    it("returns 401 when token is invalid or expired", async () => {
      verifyMobileTokenImpl = async () => null;

      const response = await POST(
        buildPostRequest({ action: "skip" }, `Bearer ${VALID_TOKEN}`),
        { params: { slotId: String(SLOT_ID) } },
      );

      expect(response.status).to.equal(401);
      const body = await response.json();
      expect(body.error).to.equal("Invalid or expired token");
    });

    it("returns 400 when slotId is not a positive integer", async () => {
      for (const slotId of ["abc", "0", "-5", "1.5"]) {
        const response = await POST(
          buildPostRequest({ action: "skip" }, `Bearer ${VALID_TOKEN}`, slotId),
          { params: { slotId } },
        );

        expect(response.status, `slotId=${slotId}`).to.equal(400);
        const body = await response.json();
        expect(body.error).to.equal("slotId must be a positive integer");
      }
    });

    it("returns 400 when body is not a valid JSON object", async () => {
      const response = await POST(
        buildPostRequest("{ not json", `Bearer ${VALID_TOKEN}`),
        { params: { slotId: String(SLOT_ID) } },
      );

      expect(response.status).to.equal(400);
      const body = await response.json();
      expect(body.error).to.equal("Request body must be a valid JSON object");
    });

    it("returns 400 when body is an array", async () => {
      const response = await POST(
        buildPostRequest([{ action: "skip" }], `Bearer ${VALID_TOKEN}`),
        { params: { slotId: String(SLOT_ID) } },
      );

      expect(response.status).to.equal(400);
      const body = await response.json();
      expect(body.error).to.equal("Request body must be a valid JSON object");
    });

    it("returns 400 when action is missing", async () => {
      const response = await POST(
        buildPostRequest({}, `Bearer ${VALID_TOKEN}`),
        { params: { slotId: String(SLOT_ID) } },
      );

      expect(response.status).to.equal(400);
      const body = await response.json();
      expect(body.error).to.equal("action must be 'skip' or 'move'");
    });

    it("returns 400 when action is unknown", async () => {
      const response = await POST(
        buildPostRequest({ action: "delete" }, `Bearer ${VALID_TOKEN}`),
        { params: { slotId: String(SLOT_ID) } },
      );

      expect(response.status).to.equal(400);
      const body = await response.json();
      expect(body.error).to.equal("action must be 'skip' or 'move'");
    });

    it("returns 400 when plannedTo is missing for action move", async () => {
      const response = await POST(
        buildPostRequest({ action: "move" }, `Bearer ${VALID_TOKEN}`),
        { params: { slotId: String(SLOT_ID) } },
      );

      expect(response.status).to.equal(400);
      const body = await response.json();
      expect(body.error).to.equal("plannedTo is required for action 'move'");
    });

    it("returns 400 when plannedTo is not a valid ISO 8601 datetime", async () => {
      for (const plannedTo of ["not-a-date", 1732100000000, null]) {
        const response = await POST(
          buildPostRequest({ action: "move", plannedTo }, `Bearer ${VALID_TOKEN}`),
          { params: { slotId: String(SLOT_ID) } },
        );

        expect(response.status, `plannedTo=${String(plannedTo)}`).to.equal(400);
        const body = await response.json();
        expect(body.error).to.equal(
          "plannedTo must be a valid ISO 8601 datetime",
        );
      }
    });

    it("returns 400 when shiftTail is not a boolean", async () => {
      const response = await POST(
        buildPostRequest(
          { action: "move", plannedTo: "2026-12-20T18:00:00.000Z", shiftTail: "yes" },
          `Bearer ${VALID_TOKEN}`,
        ),
        { params: { slotId: String(SLOT_ID) } },
      );

      expect(response.status).to.equal(400);
      const body = await response.json();
      expect(body.error).to.equal("shiftTail must be a boolean");
    });

    it("returns 400 when note is not a string", async () => {
      const response = await POST(
        buildPostRequest({ action: "skip", note: 42 }, `Bearer ${VALID_TOKEN}`),
        { params: { slotId: String(SLOT_ID) } },
      );

      expect(response.status).to.equal(400);
      const body = await response.json();
      expect(body.error).to.equal("note must be a string");
    });

    it("returns 400 when move-only fields are sent with action skip", async () => {
      const withPlannedTo = await POST(
        buildPostRequest(
          { action: "skip", plannedTo: "2026-12-20T18:00:00.000Z" },
          `Bearer ${VALID_TOKEN}`,
        ),
        { params: { slotId: String(SLOT_ID) } },
      );
      expect(withPlannedTo.status).to.equal(400);
      expect((await withPlannedTo.json()).error).to.equal(
        "plannedTo is not supported for action 'skip'",
      );

      const withShiftTail = await POST(
        buildPostRequest({ action: "skip", shiftTail: true }, `Bearer ${VALID_TOKEN}`),
        { params: { slotId: String(SLOT_ID) } },
      );
      expect(withShiftTail.status).to.equal(400);
      expect((await withShiftTail.json()).error).to.equal(
        "shiftTail is not supported for action 'skip'",
      );
    });

    it("returns 400 when note is sent with action move", async () => {
      const response = await POST(
        buildPostRequest(
          {
            action: "move",
            plannedTo: "2026-12-20T18:00:00.000Z",
            note: "командировка",
          },
          `Bearer ${VALID_TOKEN}`,
        ),
        { params: { slotId: String(SLOT_ID) } },
      );

      expect(response.status).to.equal(400);
      const body = await response.json();
      expect(body.error).to.equal("note is not supported for action 'move'");
    });

    it("skips a slot and returns the updated slot with warnings", async () => {
      const payload = slotActionResponse();
      let captured: unknown[] | undefined;

      skipPlanSlotForMobileImpl = async (...args: unknown[]) => {
        captured = args;
        return payload;
      };

      const response = await POST(
        buildPostRequest(
          { action: "skip", note: "болею" },
          `Bearer ${VALID_TOKEN}`,
        ),
        { params: { slotId: String(SLOT_ID) } },
      );

      expect(response.status).to.equal(200);
      expect(await response.json()).to.deep.equal(payload);
      expect(captured).to.deep.equal([USER_ID, SLOT_ID, "болею"]);
    });

    it("skips a slot without note", async () => {
      let captured: unknown[] | undefined;
      skipPlanSlotForMobileImpl = async (...args: unknown[]) => {
        captured = args;
        return slotActionResponse();
      };

      const response = await POST(
        buildPostRequest({ action: "skip" }, `Bearer ${VALID_TOKEN}`),
        { params: { slotId: String(SLOT_ID) } },
      );

      expect(response.status).to.equal(200);
      expect(captured).to.deep.equal([USER_ID, SLOT_ID, undefined]);
    });

    it("moves a slot and passes Date + shiftTail to the domain", async () => {
      const payload = slotActionResponse();
      let captured: unknown[] | undefined;

      movePlanSlotForMobileImpl = async (...args: unknown[]) => {
        captured = args;
        return payload;
      };

      const plannedTo = "2026-12-20T18:00:00.000Z";
      const response = await POST(
        buildPostRequest(
          { action: "move", plannedTo, shiftTail: false },
          `Bearer ${VALID_TOKEN}`,
        ),
        { params: { slotId: String(SLOT_ID) } },
      );

      expect(response.status).to.equal(200);
      expect(await response.json()).to.deep.equal(payload);

      expect(captured).to.have.length(4);
      expect(captured![0]).to.equal(USER_ID);
      expect(captured![1]).to.equal(SLOT_ID);
      expect(captured![2]).to.be.instanceOf(Date);
      expect((captured![2] as Date).toISOString()).to.equal(plannedTo);
      expect(captured![3]).to.equal(false);
    });

    it("returns 404 when the slot belongs to another user", async () => {
      skipPlanSlotForMobileImpl = async () => {
        throw domainError("Слот не найден", 404);
      };

      const response = await POST(
        buildPostRequest({ action: "skip" }, `Bearer ${VALID_TOKEN}`),
        { params: { slotId: String(SLOT_ID) } },
      );

      expect(response.status).to.equal(404);
      const body = await response.json();
      expect(body.error).to.equal("Слот не найден");
    });

    it("returns 400 with the guard message when the domain rejects the move", async () => {
      movePlanSlotForMobileImpl = async () => {
        throw domainError("Слот нельзя перенести в прошлое", 400);
      };

      const response = await POST(
        buildPostRequest(
          { action: "move", plannedTo: "2020-01-01T10:00:00.000Z" },
          `Bearer ${VALID_TOKEN}`,
        ),
        { params: { slotId: String(SLOT_ID) } },
      );

      expect(response.status).to.equal(400);
      const body = await response.json();
      expect(body.error).to.equal("Слот нельзя перенести в прошлое");
    });

    it("returns 400 with the guard message when the slot is already materialized", async () => {
      skipPlanSlotForMobileImpl = async () => {
        throw domainError(
          "Слот уже материализован — сначала удали тренировку, потом отмечай пропуск",
          400,
        );
      };

      const response = await POST(
        buildPostRequest({ action: "skip" }, `Bearer ${VALID_TOKEN}`),
        { params: { slotId: String(SLOT_ID) } },
      );

      expect(response.status).to.equal(400);
      const body = await response.json();
      expect(body.error).to.equal(
        "Слот уже материализован — сначала удали тренировку, потом отмечай пропуск",
      );
    });

    it("returns 500 when the domain throws an unexpected error", async () => {
      movePlanSlotForMobileImpl = async () => {
        throw new Error("database unreachable");
      };

      const response = await POST(
        buildPostRequest(
          { action: "move", plannedTo: "2026-12-20T18:00:00.000Z" },
          `Bearer ${VALID_TOKEN}`,
        ),
        { params: { slotId: String(SLOT_ID) } },
      );

      expect(response.status).to.equal(500);
      const body = await response.json();
      expect(body.error).to.equal("Internal server error");
    });
  });
});

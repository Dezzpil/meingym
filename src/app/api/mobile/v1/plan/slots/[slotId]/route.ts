import { NextRequest, NextResponse } from "next/server";
import { verifyMobileToken } from "@/mobile/tools/jwt";
import { movePlanSlotForMobile, skipPlanSlotForMobile } from "@/mobile/plan";

// POST /api/mobile/v1/plan/slots/:slotId
// Body: { "action": "skip" | "move", "plannedTo"?: ISO8601, "shiftTail"?: boolean, "note"?: string }
export async function POST(
  request: NextRequest,
  { params }: { params: { slotId: string } },
) {
  try {
    const authHeader = request.headers.get("authorization");
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return NextResponse.json(
        { error: "Authorization header with Bearer token is required" },
        { status: 401 },
      );
    }
    const token = authHeader.slice(7);
    const payload = await verifyMobileToken(token);
    if (!payload) {
      return NextResponse.json(
        { error: "Invalid or expired token" },
        { status: 401 },
      );
    }

    // Строгий разбор: `parseInt("1.5")` молча дал бы 1 и действие ушло бы чужому слоту.
    const rawSlotId = params.slotId ?? "";
    const slotId = Number(rawSlotId);
    if (!/^\d+$/.test(rawSlotId) || !Number.isSafeInteger(slotId) || slotId <= 0) {
      return NextResponse.json(
        { error: "slotId must be a positive integer" },
        { status: 400 },
      );
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { error: "Request body must be a valid JSON object" },
        { status: 400 },
      );
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json(
        { error: "Request body must be a valid JSON object" },
        { status: 400 },
      );
    }

    const { action, plannedTo, shiftTail, note } = body as Record<
      string,
      unknown
    >;

    if (action !== "skip" && action !== "move") {
      return NextResponse.json(
        { error: "action must be 'skip' or 'move'" },
        { status: 400 },
      );
    }

    // Поля чужого действия отклоняем, а не молча теряем: клиент должен знать,
    // что заметка или дата не сохранились.
    if (action === "skip") {
      if (plannedTo !== undefined) {
        return NextResponse.json(
          { error: "plannedTo is not supported for action 'skip'" },
          { status: 400 },
        );
      }
      if (shiftTail !== undefined) {
        return NextResponse.json(
          { error: "shiftTail is not supported for action 'skip'" },
          { status: 400 },
        );
      }
      if (note !== undefined && typeof note !== "string") {
        return NextResponse.json(
          { error: "note must be a string" },
          { status: 400 },
        );
      }

      const result = await skipPlanSlotForMobile(
        payload.userId,
        slotId,
        note as string | undefined,
      );
      return NextResponse.json(result);
    }

    if (plannedTo === undefined) {
      return NextResponse.json(
        { error: "plannedTo is required for action 'move'" },
        { status: 400 },
      );
    }
    if (typeof plannedTo !== "string") {
      return NextResponse.json(
        { error: "plannedTo must be a valid ISO 8601 datetime" },
        { status: 400 },
      );
    }
    const plannedToDate = new Date(plannedTo);
    if (isNaN(plannedToDate.getTime())) {
      return NextResponse.json(
        { error: "plannedTo must be a valid ISO 8601 datetime" },
        { status: 400 },
      );
    }
    if (shiftTail !== undefined && typeof shiftTail !== "boolean") {
      return NextResponse.json(
        { error: "shiftTail must be a boolean" },
        { status: 400 },
      );
    }
    if (note !== undefined) {
      return NextResponse.json(
        { error: "note is not supported for action 'move'" },
        { status: 400 },
      );
    }

    const result = await movePlanSlotForMobile(
      payload.userId,
      slotId,
      plannedToDate,
      shiftTail as boolean | undefined,
    );
    return NextResponse.json(result);
  } catch (error) {
    // Ошибки домена плана (guard'ы core, чужой слот) несут HTTP-код — отдаём их как есть.
    const status = (error as { status?: unknown } | null)?.status;
    if (error instanceof Error && typeof status === "number") {
      return NextResponse.json({ error: error.message }, { status });
    }

    console.error("Mobile plan slot action error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}

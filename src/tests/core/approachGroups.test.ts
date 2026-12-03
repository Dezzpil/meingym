import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Approach, ApproachesGroup, Purpose } from "@prisma/client";
import type { PrismaTransactionClient } from "@/tools/types";
import type { SetsStats } from "@/core/types";
import {
  cloneApproachGroup,
  hasDataBearingExecution,
  isPlaceholderExecution,
  replaceTrainingApproachGroup,
  toApproachData,
} from "@/core/approachGroups";
import type { ApproachData } from "@/core/approaches";

const stats: SetsStats = {
  len: 2,
  weightSum: 300,
  weightMean: 150,
  weightMax: 160,
  countSum: 10,
  countMean: 5,
};

const approaches: ApproachData[] = [
  { priority: 0, weight: 140, count: 6, isBoost: false },
  { priority: 1, weight: 160, count: 4, isBoost: false },
];

type FakeState = {
  training: {
    id: number;
    userId: string;
    startedAt: Date | null;
    completedAt: Date | null;
  } | null;
  exercises: {
    id: number;
    trainingId: number;
    approachGroupId: number;
    purpose: Purpose;
    purposeId: number;
  }[];
  executions: {
    exerciseId: number;
    executedAt: Date | null;
    liftedCount: number;
    liftedWeight: number;
    isPassed: boolean;
  }[];
  groups: { id: number; actionId: number }[];
  current: { purpose: Purpose; purposeId: number; groupId: number }[];
};

function makeTx(state: FakeState) {
  const calls = {
    created: [] as any[],
    repointed: [] as any[],
    deletedExecutions: [] as any[],
    published: [] as { purpose: Purpose; purposeId: number; groupId: number }[],
  };
  let nextGroupId = 900;

  const publish = (purpose: Purpose, args: any) => {
    const row = state.current.find(
      (c) =>
        c.purpose === purpose &&
        c.purposeId === args.where.id &&
        c.groupId === args.where.currentApproachGroupId,
    );
    if (!row) return { count: 0 };
    calls.published.push({
      purpose,
      purposeId: row.purposeId,
      groupId: args.data.currentApproachGroupId,
    });
    return { count: 1 };
  };

  const base: any = {
    training: {
      findUnique: async () => state.training,
    },
    trainingExercise: {
      findMany: async ({ where }: any) =>
        state.exercises
          .filter(
            (e) =>
              e.trainingId === where.trainingId &&
              e.approachGroupId === where.approachGroupId,
          )
          .map((e) => ({
            id: e.id,
            purpose: e.purpose,
            purposeId: e.purposeId,
          })),
      updateMany: async ({ where, data }: any) => {
        calls.repointed.push({ where, data });
        return { count: where.id.in.length };
      },
    },
    trainingExerciseExecution: {
      findMany: async ({ where }: any) =>
        state.executions
          .filter((e) => where.exerciseId.in.includes(e.exerciseId))
          .map((e) => ({
            executedAt: e.executedAt,
            liftedCount: e.liftedCount,
            liftedWeight: e.liftedWeight,
            isPassed: e.isPassed,
          })),
      deleteMany: async ({ where }: any) => {
        calls.deletedExecutions.push(where);
        return { count: 0 };
      },
    },
    approachesGroup: {
      findUnique: async ({ where }: any) =>
        state.groups.find((g) => g.id === where.id) ?? null,
      create: async ({ data }: any) => {
        const created = { id: nextGroupId++, ...data };
        calls.created.push(created);
        return created;
      },
    },
    actionMass: { updateMany: async (args: any) => publish("MASS", args) },
    actionStrength: {
      updateMany: async (args: any) => publish("STRENGTH", args),
    },
    actionLoss: { updateMany: async (args: any) => publish("LOSS", args) },
  };

  // любое обращение к подходам — провал: правка плана не должна их трогать
  const tx = new Proxy(base, {
    get(target, prop) {
      if (prop === "approach") {
        throw new Error("подходы нельзя ни удалять, ни переписывать");
      }
      return target[prop];
    },
  }) as unknown as PrismaTransactionClient;

  return { tx, calls };
}

function plannedState(overrides: Partial<FakeState> = {}): FakeState {
  return {
    training: {
      id: 1,
      userId: "u1",
      startedAt: null,
      completedAt: null,
    },
    exercises: [
      {
        id: 11,
        trainingId: 1,
        approachGroupId: 5,
        purpose: "MASS" as Purpose,
        purposeId: 7,
      },
    ],
    executions: [
      {
        exerciseId: 11,
        executedAt: null,
        liftedCount: 0,
        liftedWeight: 0,
        isPassed: false,
      },
    ],
    groups: [{ id: 5, actionId: 3 }],
    current: [{ purpose: "MASS" as Purpose, purposeId: 7, groupId: 5 }],
    ...overrides,
  };
}

describe("isPlaceholderExecution / hasDataBearingExecution", () => {
  it("заготовка — ничего не поднято, не отмечено выполненным и не пропущено", () => {
    assert.equal(
      isPlaceholderExecution({
        executedAt: null,
        liftedCount: 0,
        liftedWeight: 0,
        isPassed: false,
      }),
      true,
    );
  });

  it("поднятый вес делает подход данными", () => {
    assert.equal(
      isPlaceholderExecution({
        executedAt: null,
        liftedCount: 0,
        liftedWeight: 20,
        isPassed: false,
      }),
      false,
    );
  });

  it("отметка выполнения делает подход данными", () => {
    assert.equal(
      isPlaceholderExecution({
        executedAt: new Date(),
        liftedCount: 0,
        liftedWeight: 0,
        isPassed: false,
      }),
      false,
    );
  });

  it("пропущенный подход — тоже данные, даже если ничего не поднято", () => {
    assert.equal(
      isPlaceholderExecution({
        executedAt: null,
        liftedCount: 0,
        liftedWeight: 0,
        isPassed: true,
      }),
      false,
    );
  });

  it("пустой список не содержит данных", () => {
    assert.equal(hasDataBearingExecution([]), false);
  });
});

describe("toApproachData", () => {
  it("переносит порядок, вес, повторы и признак буста", () => {
    const source = [
      { priority: 0, weight: 40, count: 10, isBoost: false },
      { priority: 1, weight: 45, count: 8, isBoost: true },
    ] as ApproachSnapshotInput[];

    assert.deepEqual(toApproachData(source), [
      { priority: 0, weight: 40, count: 10, isBoost: false },
      { priority: 1, weight: 45, count: 8, isBoost: true },
    ]);
  });
});

type ApproachSnapshotInput = Pick<
  Approach,
  "priority" | "weight" | "count" | "isBoost"
>;

describe("cloneApproachGroup", () => {
  it("создаёт новую группу с теми же подходами и той же статистикой", async () => {
    const { tx, calls } = makeTx(plannedState());
    const source = {
      id: 5,
      actionId: 3,
      userId: "u1",
      count: 2,
      sum: 300,
      mean: 150,
      max: 160,
      countTotal: 10,
      countMean: 5,
      Approaches: [
        { priority: 0, weight: 140, count: 6, isBoost: false },
        { priority: 1, weight: 160, count: 4, isBoost: true },
      ],
    } as unknown as ApproachesGroup & { Approaches: ApproachSnapshotInput[] };

    const clone = await cloneApproachGroup(tx, source);

    assert.notEqual(clone.id, source.id);
    assert.equal(calls.created.length, 1);
    const data = calls.created[0];
    assert.equal(data.actionId, 3);
    assert.equal(data.userId, "u1");
    assert.equal(data.sum, 300);
    assert.equal(data.mean, 150);
    assert.equal(data.max, 160);
    assert.equal(data.countTotal, 10);
    assert.equal(data.countMean, 5);
    assert.deepEqual(data.Approaches.createMany.data, [
      { priority: 0, weight: 140, count: 6, isBoost: false },
      { priority: 1, weight: 160, count: 4, isBoost: true },
    ]);
  });
});

describe("replaceTrainingApproachGroup", () => {
  it("создаёт новую группу и переподставляет её упражнению", async () => {
    const { tx, calls } = makeTx(plannedState());

    const result = await replaceTrainingApproachGroup(tx, {
      trainingId: 1,
      groupId: 5,
      approaches,
      stats,
    });

    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.notEqual(result.newGroupId, 5);
    assert.deepEqual(result.exerciseIds, [11]);
    assert.equal(calls.created.length, 1);
    assert.deepEqual(calls.created[0].Approaches.createMany.data, approaches);
    assert.deepEqual(calls.repointed, [
      {
        where: { id: { in: [11] } },
        data: { approachGroupId: result.newGroupId },
      },
    ]);
  });

  it("удаляет только заготовки подходов", async () => {
    const { tx, calls } = makeTx(plannedState());

    await replaceTrainingApproachGroup(tx, {
      trainingId: 1,
      groupId: 5,
      approaches,
      stats,
    });

    assert.deepEqual(calls.deletedExecutions, [
      {
        exerciseId: { in: [11] },
        executedAt: null,
        liftedCount: 0,
        liftedWeight: 0,
        isPassed: false,
      },
    ]);
  });

  it("публикует новую группу как текущую, если заменяемая была текущей", async () => {
    const { tx, calls } = makeTx(plannedState());

    const result = await replaceTrainingApproachGroup(tx, {
      trainingId: 1,
      groupId: 5,
      approaches,
      stats,
    });

    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.published, true);
    assert.deepEqual(calls.published, [
      { purpose: "MASS", purposeId: 7, groupId: result.newGroupId },
    ]);
  });

  it("не публикует, если текущей уже стала другая группа", async () => {
    const { tx, calls } = makeTx(
      plannedState({
        current: [{ purpose: "MASS" as Purpose, purposeId: 7, groupId: 42 }],
      }),
    );

    const result = await replaceTrainingApproachGroup(tx, {
      trainingId: 1,
      groupId: 5,
      approaches,
      stats,
    });

    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.published, false);
    assert.deepEqual(calls.published, []);
  });

  it("отказывает, если по упражнению есть выполненные подходы", async () => {
    const { tx, calls } = makeTx(
      plannedState({
        executions: [
          {
            exerciseId: 11,
            executedAt: null,
            liftedCount: 0,
            liftedWeight: 0,
            isPassed: false,
          },
          {
            exerciseId: 11,
            executedAt: new Date(),
            liftedCount: 6,
            liftedWeight: 140,
            isPassed: false,
          },
        ],
      }),
    );

    const result = await replaceTrainingApproachGroup(tx, {
      trainingId: 1,
      groupId: 5,
      approaches,
      stats,
    });

    assert.equal(result.ok, false);
    assert.equal(calls.created.length, 0);
    assert.equal(calls.repointed.length, 0);
    assert.equal(calls.deletedExecutions.length, 0);
  });

  it("отказывает, если по упражнению есть пропущенные подходы", async () => {
    const { tx, calls } = makeTx(
      plannedState({
        executions: [
          {
            exerciseId: 11,
            executedAt: null,
            liftedCount: 0,
            liftedWeight: 0,
            isPassed: true,
          },
        ],
      }),
    );

    const result = await replaceTrainingApproachGroup(tx, {
      trainingId: 1,
      groupId: 5,
      approaches,
      stats,
    });

    assert.equal(result.ok, false);
    assert.equal(calls.created.length, 0);
    assert.equal(calls.deletedExecutions.length, 0);
  });

  it("отказывает, если тренировка уже начата", async () => {
    const { tx, calls } = makeTx(
      plannedState({
        training: {
          id: 1,
          userId: "u1",
          startedAt: new Date(),
          completedAt: null,
        },
      }),
    );

    const result = await replaceTrainingApproachGroup(tx, {
      trainingId: 1,
      groupId: 5,
      approaches,
      stats,
    });

    assert.equal(result.ok, false);
    assert.equal(calls.created.length, 0);
  });

  it("отказывает, если в тренировке нет упражнения с этой группой", async () => {
    const { tx, calls } = makeTx(
      plannedState({
        exercises: [
          {
            id: 11,
            trainingId: 1,
            approachGroupId: 77,
            purpose: "MASS" as Purpose,
            purposeId: 7,
          },
        ],
      }),
    );

    const result = await replaceTrainingApproachGroup(tx, {
      trainingId: 1,
      groupId: 5,
      approaches,
      stats,
    });

    assert.equal(result.ok, false);
    assert.equal(calls.created.length, 0);
  });

  it("не трогает чужую группу: подходы не удаляются и не переписываются", async () => {
    const state = plannedState();
    state.exercises.push({
      id: 12,
      trainingId: 2,
      approachGroupId: 5,
      purpose: "MASS" as Purpose,
      purposeId: 7,
    });
    const { tx, calls } = makeTx(state);

    const result = await replaceTrainingApproachGroup(tx, {
      trainingId: 1,
      groupId: 5,
      approaches,
      stats,
    });

    assert.equal(result.ok, true);
    if (!result.ok) return;
    // упражнение чужой тренировки осталось на старой группе
    assert.deepEqual(result.exerciseIds, [11]);
    assert.deepEqual(calls.repointed[0].where, { id: { in: [11] } });
  });
});

import { Test, TestingModule } from "@nestjs/testing";
import { MongooseModule, getModelToken } from "@nestjs/mongoose";
import { Model } from "mongoose";
import { randomUUID } from "crypto";
import { GameService } from "../game/game.service";
import { ResultsService } from "../results/results.service";
import { MembersService } from "../members/members.service";
import { SystemService } from "../system/system.service";
import { RedisService } from "../redis/redis.service";
import { GamePhase, GameState } from "../system/game-state";
import { Member, MemberDocument, MemberSchema } from "../members/schemas/member.schema";
import { Task, TaskDocument, TaskSchema, TaskType } from "../tasks/schemas/task.schema";
import { Result, ResultDocument, ResultSchema } from "../results/schemas/result.schema";
import {
  GameAction,
  GameActionDocument,
  GameActionSchema,
} from "../game/schemas/game-action.schema";
import {
  SurpriseChallenge,
  SurpriseChallengeDocument,
  SurpriseChallengeSchema,
} from "../game/schemas/surprise-challenge.schema";
import { FakeRedisService } from "./fake-redis.service";

/**
 * MongoDB used by the game tests. Never the event database: the default is the
 * throw-away test container on port 27118, and every run uses its own
 * database (noel_test_…) that is dropped afterwards.
 *
 *   docker run -d --rm --name noel-test-mongo -p 127.0.0.1:27118:27017 mongo:7
 */
export const TEST_MONGODB_URI = process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:27118";

/** Game settings as in the spec; tests override single values. */
export const DEFAULT_GAME_ENV: Record<string, string> = {
  PROGRAM_MINUTES: "60",
  POWER_PHASE_MINUTES: "8",
  ACTION_GRACE_SECONDS: "30",
  SLOT_CLAIM_NOW: "10",
  SLOT_RED: "10",
  SLOT_BLUE: "7",
  SLOT_WHITE: "6",
  WEIGHT_RED: "40",
  WEIGHT_BLUE: "30",
  WEIGHT_WHITE: "30",
};

export function setGameEnv(overrides: Record<string, string | number> = {}) {
  for (const [k, v] of Object.entries({ ...DEFAULT_GAME_ENV, ...overrides })) {
    process.env[k] = String(v);
  }
}

/** Only one card colour can be drawn. */
export const onlyColour = (colour: "RED" | "BLUE" | "WHITE") => ({
  WEIGHT_RED: colour === "RED" ? 1 : 0,
  WEIGHT_BLUE: colour === "BLUE" ? 1 : 0,
  WEIGHT_WHITE: colour === "WHITE" ? 1 : 0,
});

export interface SeedOptions {
  players?: number;
  tasks?: Partial<Record<TaskType, number>>;
  results?: number;
}

export interface GameKit {
  moduleRef: TestingModule;
  game: GameService;
  members: MembersService;
  system: SystemService;
  redis: FakeRedisService;
  memberModel: Model<MemberDocument>;
  taskModel: Model<TaskDocument>;
  resultModel: Model<ResultDocument>;
  actionModel: Model<GameActionDocument>;
  surpriseModel: Model<SurpriseChallengeDocument>;
  /** Empty every collection and the fake Redis; phase back to SETUP. */
  reset(): Promise<void>;
  seed(opts?: SeedOptions): Promise<{ players: MemberDocument[]; admin: MemberDocument }>;
  setPhase(phase: GamePhase, extra?: Partial<GameState>): Promise<void>;
  reload(id: unknown): Promise<MemberDocument>;
  close(): Promise<void>;
}

export async function createGameKit(): Promise<GameKit> {
  setGameEnv();
  const dbName = `noel_test_${process.pid}_${randomUUID().slice(0, 8)}`;
  const redis = new FakeRedisService();

  let moduleRef: TestingModule;
  try {
    moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(TEST_MONGODB_URI, {
          dbName,
          serverSelectionTimeoutMS: 4000,
          retryAttempts: 0,
        }),
        MongooseModule.forFeature([
          { name: Member.name, schema: MemberSchema },
          { name: Task.name, schema: TaskSchema },
          { name: Result.name, schema: ResultSchema },
          { name: GameAction.name, schema: GameActionSchema },
          { name: SurpriseChallenge.name, schema: SurpriseChallengeSchema },
        ]),
      ],
      providers: [
        GameService,
        ResultsService,
        MembersService,
        SystemService,
        { provide: RedisService, useValue: redis },
      ],
    }).compile();
    await moduleRef.init();
  } catch (err: any) {
    throw new Error(
      `Không kết nối được MongoDB test tại ${TEST_MONGODB_URI} (${err?.message}).\n` +
        "Chạy: docker run -d --rm --name noel-test-mongo -p 127.0.0.1:27118:27017 mongo:7\n" +
        "hoặc đặt TEST_MONGODB_URI trỏ tới một MongoDB dùng để test.",
    );
  }

  const memberModel = moduleRef.get<Model<MemberDocument>>(getModelToken(Member.name));
  const taskModel = moduleRef.get<Model<TaskDocument>>(getModelToken(Task.name));
  const resultModel = moduleRef.get<Model<ResultDocument>>(getModelToken(Result.name));
  const actionModel = moduleRef.get<Model<GameActionDocument>>(getModelToken(GameAction.name));
  const surpriseModel = moduleRef.get<Model<SurpriseChallengeDocument>>(
    getModelToken(SurpriseChallenge.name),
  );
  const system = moduleRef.get(SystemService);

  const kit: GameKit = {
    moduleRef,
    game: moduleRef.get(GameService),
    members: moduleRef.get(MembersService),
    system,
    redis,
    memberModel,
    taskModel,
    resultModel,
    actionModel,
    surpriseModel,

    async reset() {
      await Promise.all([
        memberModel.deleteMany({}),
        taskModel.deleteMany({}),
        resultModel.deleteMany({}),
        actionModel.deleteMany({}),
        surpriseModel.deleteMany({}),
      ]);
      redis.clear();
      setGameEnv();
    },

    async seed({ players = 5, tasks = { RED: 3, BLUE: 3, WHITE: 3 }, results = players } = {}) {
      const admin = await memberModel.create({ UUID: "admin", Name: "ADMIN", IsAdmin: true });
      const created = await memberModel.insertMany(
        Array.from({ length: players }, (_, i) => ({
          UUID: `p${i + 1}`,
          Name: `Player ${String(i + 1).padStart(2, "0")}`,
        })),
      );
      const taskDocs = Object.entries(tasks).flatMap(([type, n]) =>
        Array.from({ length: n ?? 0 }, (_, i) => ({
          descriptions: `${type} challenge ${i + 1}`,
          TaskType: type,
        })),
      );
      if (taskDocs.length) await taskModel.insertMany(taskDocs);
      if (results > 0) {
        await resultModel.insertMany(
          Array.from({ length: results }, (_, i) => ({ ResultNumber: String(i + 1) })),
        );
      }
      return { players: created as unknown as MemberDocument[], admin };
    },

    async setPhase(phase, extra = {}) {
      const now = Date.now();
      const state: GameState = { phase, ...extra };
      if (phase === GamePhase.POWER && !extra.powerEndsAt) {
        state.powerStartedAt = now;
        state.powerEndsAt = now + 8 * 60000;
      }
      await system.setGameState(state);
    },

    async reload(id) {
      return memberModel.findById(String(id)).exec();
    },

    async close() {
      try {
        await memberModel.db.dropDatabase();
      } finally {
        await moduleRef.close();
      }
    },
  };
  return kit;
}

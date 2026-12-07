import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
import { SelectOption } from "./game.service";
import { GamePhase } from "../system/game-state";
import { CardType, ChosenTaskType, MemberStatus } from "../members/schemas/member.schema";
import { TaskStatus } from "../tasks/schemas/task.schema";
import { ResultStatus } from "../results/schemas/result.schema";
import { GameKit, createGameKit, onlyColour, setGameEnv } from "../testing/game-test-kit";

const { CLAIM_NOW, RANDOM_CARD } = SelectOption;

describe("GameService.select: chọn lựa chọn", () => {
  let kit: GameKit;

  beforeAll(async () => {
    kit = await createGameKit();
  });
  afterAll(async () => kit?.close());
  beforeEach(async () => kit.reset());

  describe("Nhận quà ngay", () => {
    it("chỉ nhận mã quà: không thẻ, không thử thách", async () => {
      const { players } = await kit.seed();
      const p = players[0];

      const res: any = await kit.game.select(p.id, CLAIM_NOW);

      expect(res.option).toBe(CLAIM_NOW);
      expect(res.result.ResultNumber).toBeDefined();
      expect(res.task).toBeUndefined();
      const m = await kit.reload(p.id);
      expect(m.ChosenTaskType).toBe(ChosenTaskType.CLAIM_REWARD);
      expect(m.CardType).toBeUndefined();
      expect(m.TaskId).toBeUndefined();
      expect(m.Status).toBe(MemberStatus.CHOSEN);
      expect(m.ResultId).toBe(String(res.result.id));
      const gift = await kit.resultModel.findById(m.ResultId);
      expect(gift.Status).toBe(ResultStatus.HOLD);
      expect(gift.OwnerId).toBe(p.id);
      expect(await kit.taskModel.countDocuments({ Status: TaskStatus.HOLD })).toBe(0);
    });

    it("hết vé: trả 409 SOLD_OUT kèm số vé, người chơi vẫn chọn được random thẻ", async () => {
      setGameEnv({ SLOT_CLAIM_NOW: 1 });
      const { players } = await kit.seed();
      await kit.game.select(players[0].id, CLAIM_NOW);

      const err = await kit.game.select(players[1].id, CLAIM_NOW).catch((e) => e);
      expect(err).toBeInstanceOf(ConflictException);
      expect(err.getResponse()).toMatchObject({ code: "SOLD_OUT" });
      expect(err.getResponse().slots.claimNow.remaining).toBe(0);
      expect((await kit.reload(players[1].id)).ChosenTaskType).toBeUndefined();

      await expect(kit.game.select(players[1].id, RANDOM_CARD)).resolves.toBeDefined();
    });
  });

  describe("Random thẻ", () => {
    it.each([CardType.RED, CardType.BLUE])(
      "thẻ %s: nhận thẻ + quà + thử thách CÙNG MÀU, trạng thái TODO",
      async (colour) => {
        setGameEnv(onlyColour(colour));
        const { players } = await kit.seed({ tasks: { RED: 3, BLUE: 3, WHITE: 3 } });
        const p = players[0];

        const res: any = await kit.game.select(p.id, RANDOM_CARD);

        expect(res.cardType).toBe(colour);
        expect(res.task.TaskType).toBe(colour);
        expect(res.result.ResultNumber).toBeDefined();
        const m = await kit.reload(p.id);
        expect(m.CardType).toBe(colour);
        expect(m.ChosenTaskType).toBe(ChosenTaskType.TAKE_CHALLENGE);
        expect(m.Status).toBe(MemberStatus.TODO);
        expect(m.ResultId).toBe(String(res.result.id));
        const task = await kit.taskModel.findById(m.TaskId);
        expect(task.TaskType).toBe(colour);
        expect(task.Status).toBe(TaskStatus.HOLD);
      },
    );

    it("thẻ WHITE: nhận thẻ + quà, KHÔNG có thử thách, trạng thái CHOSEN", async () => {
      setGameEnv(onlyColour("WHITE"));
      const { players } = await kit.seed({ tasks: { RED: 3, BLUE: 3, WHITE: 3 } });
      const p = players[0];

      const res: any = await kit.game.select(p.id, RANDOM_CARD);

      expect(res.cardType).toBe(CardType.WHITE);
      expect(res.task).toBeNull();
      expect(res.result.ResultNumber).toBeDefined();
      const m = await kit.reload(p.id);
      expect(m.CardType).toBe(CardType.WHITE);
      expect(m.TaskId).toBeUndefined();
      expect(m.Status).toBe(MemberStatus.CHOSEN);
      expect(m.ResultId).toBeDefined();
      // WHITE challenges in the database stay untouched.
      expect(await kit.taskModel.countDocuments({ Status: TaskStatus.HOLD })).toBe(0);
    });

    it("chỉ bốc trong các màu còn vé", async () => {
      setGameEnv({ SLOT_RED: 0 });
      const { players } = await kit.seed({ players: 12, results: 12 });
      for (const p of players) {
        const res: any = await kit.game.select(p.id, RANDOM_CARD);
        expect(res.cardType).not.toBe(CardType.RED);
      }
    });

    it("không bao giờ vượt số vé của từng màu", async () => {
      setGameEnv({ SLOT_RED: 2, SLOT_BLUE: 1, SLOT_WHITE: 1 });
      const { players } = await kit.seed({ players: 6, results: 6 });
      for (const p of players.slice(0, 4)) await kit.game.select(p.id, RANDOM_CARD);

      const slots = await kit.game.getSlots();
      expect(slots.cards.RED.used).toBe(2);
      expect(slots.cards.BLUE.used).toBe(1);
      expect(slots.cards.WHITE.used).toBe(1);
      const err = await kit.game.select(players[4].id, RANDOM_CARD).catch((e) => e);
      expect(err).toBeInstanceOf(ConflictException);
      expect(err.getResponse()).toMatchObject({ code: "SOLD_OUT" });
    });

    it("thử thách: ưu tiên thử thách chưa ai nhận", async () => {
      setGameEnv(onlyColour("RED"));
      const { players } = await kit.seed({ players: 3, tasks: { RED: 3 } });
      for (const p of players) await kit.game.select(p.id, RANDOM_CARD);

      const used = await kit.memberModel.distinct("TaskId", { TaskId: { $exists: true } });
      expect(used).toHaveLength(3);
    });

    it("hết thử thách chưa ai nhận: dùng lại thử thách ít người nhận nhất (chia đều)", async () => {
      setGameEnv({ ...onlyColour("RED"), SLOT_RED: 20 });
      const { players } = await kit.seed({ players: 8, tasks: { RED: 3 } });
      for (const p of players) await kit.game.select(p.id, RANDOM_CARD);

      const perTask = await kit.memberModel.aggregate([
        { $match: { TaskId: { $exists: true } } },
        { $group: { _id: "$TaskId", n: { $sum: 1 } } },
      ]);
      const counts = perTask.map((t) => t.n).sort();
      // 8 people over 3 challenges: 3 / 3 / 2, never 4 on one.
      expect(counts).toEqual([2, 3, 3]);
    });

    it("không có thử thách nào cùng màu: vẫn nhận thẻ + quà, TaskId trống", async () => {
      setGameEnv(onlyColour("RED"));
      const { players } = await kit.seed({ tasks: { BLUE: 2 } });
      const res: any = await kit.game.select(players[0].id, RANDOM_CARD);
      expect(res.task).toBeNull();
      expect((await kit.reload(players[0].id)).TaskId).toBeUndefined();
    });
  });

  describe("Quy tắc chung", () => {
    it("mỗi người chỉ chọn 1 lần", async () => {
      const { players } = await kit.seed();
      await kit.game.select(players[0].id, RANDOM_CARD);
      await expect(kit.game.select(players[0].id, CLAIM_NOW)).rejects.toThrow(
        "Bạn đã chọn rồi",
      );
      await expect(kit.game.select(players[0].id, RANDOM_CARD)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it("admin không được chọn", async () => {
      const { admin } = await kit.seed();
      await expect(kit.game.select(admin.id, CLAIM_NOW)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it.each([GamePhase.POWER, GamePhase.SURPRISE, GamePhase.ENDED])(
      "chỉ chọn được ở SETUP (đang %s thì bị từ chối)",
      async (phase) => {
        const { players } = await kit.seed();
        await kit.setPhase(phase);
        await expect(kit.game.select(players[0].id, CLAIM_NOW)).rejects.toThrow(
          "Đã hết thời gian chọn chương trình",
        );
      },
    );

    it.each([RANDOM_CARD, CLAIM_NOW])(
      "%s lỗi giữa chừng (hết quà): trả lại vé, thẻ và thử thách, chọn lại được",
      async (option) => {
        setGameEnv(onlyColour("RED"));
        const { players } = await kit.seed({ players: 2, tasks: { RED: 1 }, results: 0 });
        const p = players[0];

        await expect(kit.game.select(p.id, option)).rejects.toBeInstanceOf(NotFoundException);

        const m = await kit.reload(p.id);
        expect(m.Status).toBe(MemberStatus.PENDING);
        expect(m.ChosenTaskType).toBeUndefined();
        expect(m.CardType).toBeUndefined();
        expect(m.TaskId).toBeUndefined();
        expect(m.ResultId).toBeUndefined();
        expect(await kit.taskModel.countDocuments({ Status: TaskStatus.OPEN })).toBe(1);
        const slots = await kit.game.getSlots();
        expect(slots.cards.RED.used).toBe(0);
        expect(slots.claimNow.used).toBe(0);

        // Once gifts exist again the same member can choose.
        await kit.resultModel.create({ ResultNumber: "1" });
        await expect(kit.game.select(p.id, option)).resolves.toBeDefined();
      },
    );

    it("lỗi giữa chừng không trả lại thử thách mà người khác đang giữ", async () => {
      setGameEnv({ ...onlyColour("RED"), SLOT_RED: 5 });
      const { players } = await kit.seed({ players: 2, tasks: { RED: 1 }, results: 1 });
      await kit.game.select(players[0].id, RANDOM_CARD); // takes the only gift and task
      await expect(kit.game.select(players[1].id, RANDOM_CARD)).rejects.toThrow("Đã hết quà");

      const task = await kit.taskModel.findOne();
      expect(task.Status).toBe(TaskStatus.HOLD);
      expect((await kit.reload(players[0].id)).TaskId).toBe(task.id);
    });
  });

  describe("Nhiều người bấm cùng lúc", () => {
    it("38 người (30 random, 5 bấm đúp, 8 nhận quà ngay): không trùng quà, đúng màu, đúng số vé", async () => {
      const { players } = await kit.seed({
        players: 38,
        tasks: { RED: 8, BLUE: 8, WHITE: 7 },
        results: 38,
      });
      const card = players.slice(0, 30);
      const claim = players.slice(30);
      const calls = [
        ...card.map((p) => ({ id: p.id, option: RANDOM_CARD })),
        ...card.slice(0, 5).map((p) => ({ id: p.id, option: RANDOM_CARD })),
        ...claim.map((p) => ({ id: p.id, option: CLAIM_NOW })),
      ];

      const outcomes = await Promise.allSettled(
        calls.map((c) => kit.game.select(c.id, c.option)),
      );

      const ok = outcomes.filter((o) => o.status === "fulfilled") as PromiseFulfilledResult<any>[];
      const failed = outcomes.filter((o) => o.status === "rejected") as PromiseRejectedResult[];
      expect(ok).toHaveLength(23 + 8);
      for (const f of failed) {
        expect(f.reason.message).toMatch(/Đã hết thẻ|Bạn đã chọn rồi/);
      }

      const all = await kit.memberModel.find({ IsAdmin: false });
      const withGift = all.filter((m) => m.ResultId);
      expect(new Set(withGift.map((m) => m.ResultId)).size).toBe(withGift.length);
      expect(withGift).toHaveLength(31);
      // Nobody half-way: a choice always comes with its gift.
      expect(all.filter((m) => m.ChosenTaskType && !m.ResultId)).toHaveLength(0);

      const count = (c: CardType) => all.filter((m) => m.CardType === c).length;
      expect([count(CardType.RED), count(CardType.BLUE), count(CardType.WHITE)]).toEqual([
        10, 7, 6,
      ]);
      expect(all.filter((m) => m.ChosenTaskType === ChosenTaskType.CLAIM_REWARD)).toHaveLength(8);

      for (const m of all.filter((x) => x.CardType)) {
        if (m.CardType === CardType.WHITE) {
          expect(m.TaskId).toBeUndefined();
        } else {
          const task = await kit.taskModel.findById(m.TaskId);
          expect(task.TaskType).toBe(m.CardType);
        }
      }

      for (const m of withGift) {
        const gift = await kit.resultModel.findById(m.ResultId);
        expect(gift.OwnerId).toBe(m.id);
      }
    });
  });
});

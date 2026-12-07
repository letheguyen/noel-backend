import { BadRequestException } from "@nestjs/common";
import { SelectOption } from "./game.service";
import { GamePhase } from "../system/game-state";
import { MemberDocument, MemberStatus } from "../members/schemas/member.schema";
import { ActionSource, ActionStatus, ActionType } from "./schemas/game-action.schema";
import { DEFAULT_SURPRISES, SurpriseStatus } from "./schemas/surprise-challenge.schema";
import { GameKit, createGameKit, onlyColour, setGameEnv } from "../testing/game-test-kit";

const CARD = ActionSource.CARD;

describe("GameService: sau khi chọn, 8 phút quyền năng, Surprise", () => {
  let kit: GameKit;

  beforeAll(async () => {
    kit = await createGameKit();
  });
  afterAll(async () => kit?.close());
  beforeEach(async () => kit.reset());

  /** Seeds players and gives each one the requested choice. */
  async function setup(choices: Array<"RED" | "BLUE" | "WHITE" | "CLAIM" | "NONE">) {
    const { players, admin } = await kit.seed({
      players: choices.length,
      tasks: { RED: 3, BLUE: 3, WHITE: 3 },
    });
    for (const [i, c] of choices.entries()) {
      if (c === "NONE") continue;
      if (c === "CLAIM") {
        await kit.game.select(players[i].id, SelectOption.CLAIM_NOW);
      } else {
        setGameEnv(onlyColour(c));
        await kit.game.select(players[i].id, SelectOption.RANDOM_CARD);
      }
    }
    setGameEnv();
    const fresh = await Promise.all(players.map((p) => kit.reload(p.id)));
    return { players: fresh, admin };
  }

  const use = (m: MemberDocument, type: ActionType, extra: Record<string, string> = {}) =>
    kit.game.useAbility(m.id, { source: CARD, type, ...extra });

  const ability = async (m: MemberDocument, type: ActionType) =>
    (await kit.game.getMyState(m.id)).abilities.find((a) => a.type === type);

  const giftOf = async (m: MemberDocument) =>
    kit.resultModel.findById((await kit.reload(m.id)).ResultId);

  describe("Màn hình người chơi (my-state)", () => {
    it("RED/BLUE: có thử thách cùng màu; thẻ có hiệu lực ngay, không chờ admin", async () => {
      const { players } = await setup(["RED", "BLUE"]);
      for (const [p, colour] of [
        [players[0], "RED"],
        [players[1], "BLUE"],
      ] as const) {
        const me = await kit.game.getMyState(p.id);
        expect(me.member.Status).toBe(MemberStatus.TODO);
        expect(me.member.cardGranted).toBe(true);
        expect(me.task.TaskType).toBe(colour);
        expect(me.task.descriptions).toMatch(colour);
        expect(me.gift.ResultNumber).toBeDefined();
      }
    });

    it("WHITE: có thẻ và quà, không có thử thách", async () => {
      const { players } = await setup(["WHITE"]);
      const me = await kit.game.getMyState(players[0].id);
      expect(me.member.cardGranted).toBe(true);
      expect(me.task).toBeNull();
      expect(me.gift).not.toBeNull();
      expect(me.abilities.map((a) => a.type)).toEqual([ActionType.BLOCK]);
    });

    it("Nhận quà ngay: chỉ có quà, không thẻ, không thử thách, không quyền năng", async () => {
      const { players } = await setup(["CLAIM"]);
      const me = await kit.game.getMyState(players[0].id);
      expect(me.member.cardGranted).toBe(false);
      expect(me.task).toBeNull();
      expect(me.gift).not.toBeNull();
      expect(me.abilities).toEqual([]);
    });

    it("ở SETUP, quyền năng hiện ra nhưng chưa dùng được", async () => {
      const { players } = await setup(["RED"]);
      const a = await ability(players[0], ActionType.REVEAL_SELF);
      expect(a.usable).toBe(false);
      expect(a.reason).toMatch("Chờ BTC mở 8 phút");
      await expect(use(players[0], ActionType.REVEAL_SELF)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });
  });

  describe("Bắt đầu 8 phút quyền năng", () => {
    it("người đã chọn nhưng admin chưa đánh dấu hoàn thành thử thách KHÔNG chặn", async () => {
      await setup(["RED", "BLUE", "WHITE", "CLAIM"]);
      const state = await kit.game.startPowerPhase();
      expect(state.phase).toBe(GamePhase.POWER);
    });

    it("chỉ người CHƯA chọn mới bị liệt kê là chưa sẵn sàng; force vẫn bắt đầu được", async () => {
      const { players } = await setup(["RED", "NONE"]);
      const err = await kit.game.startPowerPhase().catch((e) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect(err.getResponse()).toMatchObject({ code: "NOT_READY", notReady: [players[1].Name] });

      const overview = await kit.game.getAdminOverview();
      expect(overview.notReady.map((m) => m.Name)).toEqual([players[1].Name]);

      await expect(kit.game.startPowerPhase(true)).resolves.toMatchObject({
        phase: GamePhase.POWER,
      });
    });
  });

  describe("Luật quyền năng trong 8 phút", () => {
    it("RED mở quà của mình: có hiệu lực ngay, chỉ 1 lần", async () => {
      const { players } = await setup(["RED"]);
      await kit.setPhase(GamePhase.POWER);

      const action = await use(players[0], ActionType.REVEAL_SELF);
      expect(action.status).toBe(ActionStatus.EXECUTED);
      expect((await giftOf(players[0])).Opened).toBe(true);
      await expect(use(players[0], ActionType.REVEAL_SELF)).rejects.toThrow("Đã sử dụng");
    });

    it("RED đổi quà khi không còn ai chặn được: thực hiện ngay, hai bên đổi mã quà", async () => {
      const { players } = await setup(["RED", "CLAIM"]);
      const [red, other] = players;
      await kit.setPhase(GamePhase.POWER);

      const action = await use(red, ActionType.SWAP, { targetId: other.id });

      expect(action.status).toBe(ActionStatus.EXECUTED);
      const [r2, o2] = [await kit.reload(red.id), await kit.reload(other.id)];
      expect(r2.ResultId).toBe(other.ResultId);
      expect(o2.ResultId).toBe(red.ResultId);
      expect((await kit.resultModel.findById(r2.ResultId)).OwnerId).toBe(red.id);
      expect((await kit.resultModel.findById(o2.ResultId)).OwnerId).toBe(other.id);
    });

    it("có WHITE: tấn công chờ 30 giây; WHITE chặn được 1 lần, quà không bị mở", async () => {
      const { players } = await setup(["RED", "WHITE", "CLAIM", "CLAIM"]);
      const [red, white, victim, victim2] = players;
      await kit.setPhase(GamePhase.POWER);

      const attack = await use(red, ActionType.FORCE_OPEN, { targetId: victim.id });
      expect(attack.status).toBe(ActionStatus.PENDING);
      expect(attack.executesAt - Date.now()).toBeGreaterThan(25_000);

      const whiteState = await kit.game.getMyState(white.id);
      expect(whiteState.blockable.map((a) => a.id)).toContain(attack.id);

      const block = await use(white, ActionType.BLOCK, { targetActionId: attack.id });
      expect(block.status).toBe(ActionStatus.EXECUTED);
      expect((await kit.actionModel.findById(attack.id)).status).toBe(ActionStatus.BLOCKED);
      expect((await giftOf(victim)).Opened).toBe(false);

      // WHITE has used its block: the next attack runs at once.
      const red2 = (await setupExtraRed(victim2)) as MemberDocument;
      const next = await use(red2, ActionType.FORCE_OPEN, { targetId: victim2.id });
      expect(next.status).toBe(ActionStatus.EXECUTED);
      await expect(
        use(white, ActionType.BLOCK, { targetActionId: next.id }),
      ).rejects.toThrow("Đã sử dụng");
    });

    /** A second RED card holder, drawn before POWER starts. */
    async function setupExtraRed(exclude: MemberDocument) {
      const extra = await kit.memberModel.create({ UUID: "extra-red", Name: "Extra Red" });
      await kit.resultModel.create({ ResultNumber: "99" });
      const state = await kit.system.getGameState();
      await kit.setPhase(GamePhase.SETUP);
      setGameEnv(onlyColour("RED"));
      await kit.game.select(extra.id, SelectOption.RANDOM_CARD);
      setGameEnv();
      await kit.system.setGameState(state);
      expect(extra.id).not.toBe(exclude.id);
      return kit.reload(extra.id);
    }

    it("tấn công không bị chặn: tự thực hiện khi hết thời gian chờ", async () => {
      const { players } = await setup(["RED", "WHITE", "CLAIM"]);
      const [red, , victim] = players;
      await kit.setPhase(GamePhase.POWER);

      const attack = await use(red, ActionType.FORCE_OPEN, { targetId: victim.id });
      await kit.actionModel.updateOne({ _id: attack.id }, { executesAt: new Date(Date.now() - 1) });
      await kit.game.resolveDueActions();

      expect((await kit.actionModel.findById(attack.id)).status).toBe(ActionStatus.EXECUTED);
      expect((await giftOf(victim)).Opened).toBe(true);
    });

    it("BLUE: phải chỉ định mở quà thành công rồi mới đổi được, và chỉ với đúng người đó", async () => {
      const { players } = await setup(["BLUE", "CLAIM", "CLAIM"]);
      const [blue, spied, other] = players;
      await kit.setPhase(GamePhase.POWER);

      expect((await ability(blue, ActionType.SPY_SWAP)).reason).toMatch("Cần chỉ định");

      const spy = await use(blue, ActionType.SPY_OPEN, { targetId: spied.id });
      expect(spy.status).toBe(ActionStatus.EXECUTED);
      expect((await giftOf(spied)).Opened).toBe(true);

      const swap = await ability(blue, ActionType.SPY_SWAP);
      expect(swap.usable).toBe(true);
      expect(swap.fixedTargetId).toBe(spied.id);
      await expect(use(blue, ActionType.SPY_SWAP, { targetId: other.id })).rejects.toThrow(
        "chỉ được đổi quà với người bạn đã chỉ định",
      );

      const done = await use(blue, ActionType.SPY_SWAP, { targetId: spied.id });
      expect(done.status).toBe(ActionStatus.EXECUTED);
      expect((await kit.reload(blue.id)).ResultId).toBe(spied.ResultId);
    });

    it("BLUE bị chặn lượt chỉ định thì mất quyền đổi quà", async () => {
      const { players } = await setup(["BLUE", "WHITE", "CLAIM"]);
      const [blue, white, spied] = players;
      await kit.setPhase(GamePhase.POWER);

      const spy = await use(blue, ActionType.SPY_OPEN, { targetId: spied.id });
      await use(white, ActionType.BLOCK, { targetActionId: spy.id });

      expect((await ability(blue, ActionType.SPY_SWAP)).reason).toMatch("bị chặn");
    });

    it("không chọn chính mình, không tác động người chưa có quà", async () => {
      const { players } = await setup(["RED", "NONE"]);
      const [red, noGift] = players;
      await kit.setPhase(GamePhase.POWER);

      await expect(use(red, ActionType.SWAP, { targetId: red.id })).rejects.toThrow(
        "Không thể chọn chính mình",
      );
      await expect(use(red, ActionType.SWAP, { targetId: noGift.id })).rejects.toThrow(
        "Người này chưa có quà",
      );
    });

    it("admin huỷ tấn công đang chờ thì người dùng được hoàn lượt", async () => {
      const { players } = await setup(["RED", "WHITE", "CLAIM"]);
      const [red, , victim] = players;
      await kit.setPhase(GamePhase.POWER);

      const attack = await use(red, ActionType.FORCE_OPEN, { targetId: victim.id });
      await kit.game.cancelAction(attack.id);

      expect((await ability(red, ActionType.FORCE_OPEN)).usable).toBe(true);
    });

    it("hết 8 phút: tự sang SURPRISE, thẻ hết hiệu lực", async () => {
      const { players } = await setup(["RED"]);
      await kit.setPhase(GamePhase.POWER, {
        powerStartedAt: Date.now() - 9 * 60000,
        powerEndsAt: Date.now() - 60000,
      });

      expect((await kit.system.getGameState()).phase).toBe(GamePhase.SURPRISE);
      expect((await ability(players[0], ActionType.REVEAL_SELF)).reason).toMatch(
        "Thẻ đã hết hiệu lực",
      );
    });

    it("kết thúc chương trình: huỷ các tấn công còn đang chờ", async () => {
      const { players } = await setup(["RED", "WHITE", "CLAIM"]);
      const [red, , victim] = players;
      await kit.setPhase(GamePhase.POWER);
      const attack = await use(red, ActionType.FORCE_OPEN, { targetId: victim.id });

      await kit.game.endGame();

      expect((await kit.actionModel.findById(attack.id)).status).toBe(ActionStatus.CANCELLED);
      expect((await giftOf(victim)).Opened).toBe(false);
    });
  });

  describe("Admin đánh dấu hoàn thành thử thách (chỉ để theo dõi)", () => {
    it("RED/BLUE đang TODO → DONE; thẻ và quà không thay đổi", async () => {
      const { players } = await setup(["RED"]);
      await kit.setPhase(GamePhase.POWER);
      const before = await kit.game.getMyState(players[0].id);

      const m = await kit.members.markTaskCompleted(players[0].id);

      expect(m.Status).toBe(MemberStatus.DONE);
      const after = await kit.game.getMyState(players[0].id);
      expect(after.gift.ResultNumber).toBe(before.gift.ResultNumber);
      expect(after.abilities).toEqual(before.abilities);
      await expect(kit.members.markTaskCompleted(players[0].id)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it("WHITE và Nhận quà ngay không có thử thách nên không đánh dấu được", async () => {
      const { players } = await setup(["WHITE", "CLAIM"]);
      for (const p of players) {
        await expect(kit.members.markTaskCompleted(p.id)).rejects.toBeInstanceOf(
          BadRequestException,
        );
      }
    });

    it("thống kê admin: đếm người đang có thử thách, đã có quà, đã có thẻ", async () => {
      await setup(["RED", "BLUE", "WHITE", "CLAIM", "NONE"]);
      const { stats } = await kit.game.getPublicState();
      expect(stats).toMatchObject({
        members: 5,
        withGift: 4,
        doingChallenge: 2,
        cardsGranted: 3,
      });
    });
  });

  describe("NOEL SURPRISE EVENT", () => {
    beforeEach(async () => {
      await kit.surpriseModel.insertMany(DEFAULT_SURPRISES);
    });

    it("chỉ quay được ở giai đoạn SURPRISE, chỉ chọn người đã có quà", async () => {
      const { players } = await setup(["CLAIM", "NONE"]);
      await expect(kit.game.spinSurprise()).rejects.toThrow("chưa bắt đầu");

      await kit.setPhase(GamePhase.SURPRISE);
      const s = await kit.game.spinSurprise();
      expect(s.assigneeId).toBe(players[0].id);
      await expect(kit.game.spinSurprise()).rejects.toThrow("Hãy xác nhận hoặc bỏ qua");
    });

    it("hoàn thành thì nhận đặc quyền dùng được trong SURPRISE; mỗi người tối đa 1", async () => {
      const { players } = await setup(["CLAIM", "CLAIM"]);
      await kit.setPhase(GamePhase.SURPRISE);

      const first = await kit.game.spinSurprise();
      await kit.game.completeSurprise(first.id);
      const second = await kit.game.spinSurprise();
      expect(second.assigneeId).not.toBe(first.assigneeId);

      const winner = players.find((p) => p.id === first.assigneeId);
      const privileges = (await kit.game.getMyState(winner.id)).abilities.filter(
        (a) => a.source === ActionSource.SURPRISE,
      );
      expect(privileges).toHaveLength(1);
      expect(privileges[0].surpriseId).toBe(first.id);
      expect(
        (await kit.surpriseModel.findById(first.id)).status,
      ).toBe(SurpriseStatus.DONE);
    });

    it("bỏ qua thì thử thách quay lại được", async () => {
      await setup(["CLAIM"]);
      await kit.setPhase(GamePhase.SURPRISE);
      const s = await kit.game.spinSurprise();
      await kit.game.skipSurprise(s.id);
      expect((await kit.surpriseModel.findById(s.id)).status).toBe(SurpriseStatus.OPEN);
      await expect(kit.game.spinSurprise()).resolves.toBeDefined();
    });
  });

  it("Reset (tập dượt): đưa người chơi, thử thách, quà về ban đầu", async () => {
    await setup(["RED", "WHITE", "CLAIM"]);
    await kit.game.resetGame();

    expect(await kit.memberModel.countDocuments({ ChosenTaskType: { $exists: true } })).toBe(0);
    expect(await kit.memberModel.countDocuments({ IsAdmin: false, Status: MemberStatus.PENDING })).toBe(3);
    expect(await kit.taskModel.countDocuments({ Status: { $ne: "OPEN" } })).toBe(0);
    expect(await kit.resultModel.countDocuments({ OwnerId: { $exists: true } })).toBe(0);
    expect((await kit.system.getGameState()).phase).toBe(GamePhase.SETUP);
  });
});

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model } from "mongoose";
import { RedisService } from "../redis/redis.service";
import { SystemService } from "../system/system.service";
import { GamePhase, GameState, gameConfig } from "../system/game-state";
import { ResultsService } from "../results/results.service";
import {
  CardType,
  ChosenTaskType,
  Member,
  MemberDocument,
  MemberStatus,
} from "../members/schemas/member.schema";
import {
  Task,
  TaskDocument,
  TaskStatus,
  TaskType,
} from "../tasks/schemas/task.schema";
import {
  Result,
  ResultDocument,
  ResultStatus,
} from "../results/schemas/result.schema";
import {
  ActionSource,
  ActionStatus,
  ActionType,
  GameAction,
  GameActionDocument,
} from "./schemas/game-action.schema";
import {
  DEFAULT_SURPRISES,
  SurpriseChallenge,
  SurpriseChallengeDocument,
  SurpriseStatus,
} from "./schemas/surprise-challenge.schema";

export enum SelectOption {
  CLAIM_NOW = "CLAIM_NOW",
  RANDOM_CARD = "RANDOM_CARD",
}

export interface UseActionInput {
  source: ActionSource;
  type: ActionType;
  targetId?: string;
  targetActionId?: string;
  surpriseId?: string;
}

export interface Ability {
  source: ActionSource;
  type: ActionType;
  surpriseId?: string;
  label?: string;
  used: boolean;
  usable: boolean;
  reason?: string;
  /** SPY_SWAP can only target the person that was spied on. */
  fixedTargetId?: string;
}

const CARD_TYPES = [CardType.RED, CardType.BLUE, CardType.WHITE];

/** Cards drawn without a challenge: the card and gift are simply handed over. */
export const CARDS_WITHOUT_CHALLENGE = new Set<CardType>([CardType.WHITE]);

const CARD_ABILITIES: Record<CardType, ActionType[]> = {
  [CardType.RED]: [ActionType.REVEAL_SELF, ActionType.FORCE_OPEN, ActionType.SWAP],
  [CardType.BLUE]: [ActionType.SPY_OPEN, ActionType.SPY_SWAP],
  [CardType.WHITE]: [ActionType.BLOCK],
};

const ATTACKS = new Set([
  ActionType.FORCE_OPEN,
  ActionType.SWAP,
  ActionType.SPY_OPEN,
  ActionType.SPY_SWAP,
]);
const SWAPS = new Set([ActionType.SWAP, ActionType.SPY_SWAP]);
/** An ability counts as used unless the admin cancelled it. */
const CONSUMING = { $ne: ActionStatus.CANCELLED };

/**
 * Choosing succeeds in full inside the system: a drawn card comes with its
 * gift and challenge and counts at once. The admin checks the challenge
 * outside the system; marking it done (Status DONE) is bookkeeping only.
 */

/** Not ready for the power phase: has not chosen yet, so has no gift. */
const NOT_READY_FILTER = {
  IsAdmin: false,
  $or: [{ ResultId: { $exists: false } }, { ResultId: null }],
};

const hasConfirmedGift = (m: MemberDocument) => !!m.ResultId;

const isCardGranted = (m: MemberDocument) =>
  !!m.CardType && m.ChosenTaskType === ChosenTaskType.TAKE_CHALLENGE;

@Injectable()
export class GameService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(GameService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    @InjectModel(Member.name) private memberModel: Model<MemberDocument>,
    @InjectModel(Task.name) private taskModel: Model<TaskDocument>,
    @InjectModel(Result.name) private resultModel: Model<ResultDocument>,
    @InjectModel(GameAction.name)
    private actionModel: Model<GameActionDocument>,
    @InjectModel(SurpriseChallenge.name)
    private surpriseModel: Model<SurpriseChallengeDocument>,
    private readonly redis: RedisService,
    private readonly systemService: SystemService,
    private readonly resultsService: ResultsService,
  ) {}

  async onModuleInit() {
    if ((await this.surpriseModel.estimatedDocumentCount()) === 0) {
      await this.surpriseModel.insertMany(DEFAULT_SURPRISES);
    }
    // Attacks wait for the grace period, then run here.
    this.timer = setInterval(() => {
      this.resolveDueActions().catch((e) =>
        this.logger.error(`resolveDueActions: ${e?.message}`),
      );
    }, 2000);
    this.timer.unref?.();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  // ---------------------------------------------------------------- slots

  async getSlots() {
    const cfg = gameConfig();
    const [claimUsed, ...cardUsed] = await Promise.all([
      this.memberModel.countDocuments({
        IsAdmin: false,
        ChosenTaskType: ChosenTaskType.CLAIM_REWARD,
      }),
      ...CARD_TYPES.map((t) =>
        this.memberModel.countDocuments({ IsAdmin: false, CardType: t }),
      ),
    ]);

    const cards = {} as Record<
      CardType,
      { limit: number; used: number; remaining: number; weight: number }
    >;
    CARD_TYPES.forEach((t, i) => {
      const { limit, weight } = cfg.cards[t];
      cards[t] = {
        limit,
        used: cardUsed[i],
        remaining: Math.max(0, limit - cardUsed[i]),
        weight,
      };
    });

    return {
      claimNow: {
        limit: cfg.claimNowLimit,
        used: claimUsed,
        remaining: Math.max(0, cfg.claimNowLimit - claimUsed),
      },
      cards,
      cardsRemaining: CARD_TYPES.reduce((s, t) => s + cards[t].remaining, 0),
    };
  }

  // ------------------------------------------------------------ selection

  async select(memberId: string, option: SelectOption) {
    const state = await this.systemService.getGameState();
    if (state.phase !== GamePhase.SETUP) {
      throw new BadRequestException("Đã hết thời gian chọn chương trình.");
    }

    return this.redis.withLock("game:select", async () => {
      const member = await this.memberModel.findById(memberId).exec();
      if (!member) throw new NotFoundException("Member not found");
      if (member.IsAdmin) throw new ForbiddenException("Admin không tham gia chọn.");
      if (member.ResultId || member.CardType || member.ChosenTaskType) {
        throw new BadRequestException("Bạn đã chọn rồi, không thể chọn lại.");
      }

      const slots = await this.getSlots();

      if (option === SelectOption.CLAIM_NOW) {
        if (slots.claimNow.remaining <= 0) {
          throw new ConflictException({
            statusCode: 409,
            code: "SOLD_OUT",
            message:
              'Đã hết vé "Nhận quà ngay". Vui lòng chọn lựa chọn còn vé.',
            slots,
          });
        }
        member.ChosenTaskType = ChosenTaskType.CLAIM_REWARD;
        member.Status = MemberStatus.CHOSEN;
        await member.save();
        try {
          const result = await this.resultsService.randomResultWithLock(
            memberId,
            ChosenTaskType.CLAIM_REWARD,
          );
          return {
            option,
            result: { id: result._id, ResultNumber: result.ResultNumber },
          };
        } catch (err) {
          // Give the slot back so the member can choose again.
          await this.memberModel.updateOne(
            { _id: memberId, ResultId: { $exists: false } },
            { $unset: { ChosenTaskType: 1 }, Status: MemberStatus.PENDING },
          );
          throw err;
        }
      }

      const available = CARD_TYPES.filter(
        (t) => slots.cards[t].remaining > 0 && slots.cards[t].weight > 0,
      );
      if (available.length === 0) {
        throw new ConflictException({
          statusCode: 409,
          code: "SOLD_OUT",
          message: "Đã hết thẻ quyền năng. Vui lòng chọn lựa chọn còn vé.",
          slots,
        });
      }

      const cardType = this.weightedPick(
        available,
        available.map((t) => slots.cards[t].weight),
      );
      const needsChallenge = !CARDS_WITHOUT_CHALLENGE.has(cardType);
      const task = needsChallenge ? await this.pickTask(cardType) : null;

      member.CardType = cardType;
      member.ChosenTaskType = ChosenTaskType.TAKE_CHALLENGE;
      // TODO = has a challenge for the admin to check; WHITE has none.
      member.Status = needsChallenge ? MemberStatus.TODO : MemberStatus.CHOSEN;
      member.TaskId = task?._id.toString();
      await member.save();

      // The gift is drawn with the card; both count at once.
      let result: ResultDocument;
      try {
        result = await this.resultsService.randomResultWithLock(
          memberId,
          ChosenTaskType.TAKE_CHALLENGE,
        );
      } catch (err) {
        // Give the card slot back so the member can choose again.
        await this.memberModel.updateOne(
          { _id: memberId, ResultId: { $exists: false } },
          {
            $unset: { ChosenTaskType: 1, CardType: 1, TaskId: 1 },
            Status: MemberStatus.PENDING,
          },
        );
        // And the challenge, unless someone else already holds it.
        if (task && !(await this.memberModel.exists({ TaskId: task._id.toString() }))) {
          await this.taskModel.updateOne({ _id: task._id }, { Status: TaskStatus.OPEN });
        }
        throw err;
      }

      return {
        option,
        cardType,
        result: { id: result._id, ResultNumber: result.ResultNumber },
        task: task
          ? {
              id: task._id,
              descriptions: task.descriptions,
              TaskType: task.TaskType,
            }
          : null,
      };
    });
  }

  private weightedPick<T>(items: T[], weights: number[]): T {
    const total = weights.reduce((a, b) => a + b, 0);
    let r = Math.random() * total;
    for (let i = 0; i < items.length; i++) {
      r -= weights[i];
      if (r < 0) return items[i];
    }
    return items[items.length - 1];
  }

  /**
   * Random OPEN task of the card's colour. When every task of that colour is
   * taken, reuse one of the least-used ones so repeats are spread evenly.
   * Runs inside the "game:select" lock.
   */
  private async pickTask(cardType: CardType): Promise<TaskDocument | null> {
    const type = cardType as unknown as TaskType;
    let pool = await this.taskModel
      .find({ TaskType: type, Status: TaskStatus.OPEN })
      .exec();
    if (pool.length === 0) {
      const all = await this.taskModel.find({ TaskType: type }).exec();
      if (all.length === 0) return null;
      const counts: { _id: string; n: number }[] = await this.memberModel.aggregate([
        { $match: { TaskId: { $in: all.map((t) => t._id.toString()) } } },
        { $group: { _id: "$TaskId", n: { $sum: 1 } } },
      ]);
      const used = new Map(counts.map((c) => [String(c._id), c.n]));
      const usage = (t: TaskDocument) => used.get(t._id.toString()) ?? 0;
      const least = Math.min(...all.map(usage));
      pool = all.filter((t) => usage(t) === least);
    }
    if (pool.length === 0) return null;
    const task = pool[Math.floor(Math.random() * pool.length)];
    if (task.Status === TaskStatus.OPEN) {
      task.Status = TaskStatus.HOLD;
      await task.save();
    }
    return task;
  }

  // ---------------------------------------------------------- abilities

  async getAbilities(
    member: MemberDocument,
    state: GameState,
  ): Promise<Ability[]> {
    const memberId = member._id.toString();
    const actions = await this.actionModel
      .find({ actorId: memberId, status: CONSUMING })
      .exec();
    const abilities: Ability[] = [];

    if (member.CardType) {
      const granted = isCardGranted(member);
      let gift: ResultDocument | null = null;
      if (member.ResultId) {
        gift = await this.resultModel.findById(member.ResultId).exec();
      }

      for (const type of CARD_ABILITIES[member.CardType]) {
        const used = actions.some(
          (a) => a.source === ActionSource.CARD && a.type === type,
        );
        const ability: Ability = {
          source: ActionSource.CARD,
          type,
          used,
          usable: false,
        };

        if (!granted) ability.reason = "Thẻ chưa được BTC xác nhận.";
        else if (used) ability.reason = "Đã sử dụng.";
        else if (state.phase === GamePhase.SETUP)
          ability.reason = "Chờ BTC mở 8 phút quyền năng.";
        else if (state.phase !== GamePhase.POWER)
          ability.reason = "Thẻ đã hết hiệu lực.";
        else if (type === ActionType.REVEAL_SELF && !gift)
          ability.reason = "Bạn chưa có quà.";
        else if (type === ActionType.REVEAL_SELF && gift?.Opened)
          ability.reason = "Quà của bạn đã được mở.";
        else if (SWAPS.has(type) && !member.ResultId)
          ability.reason = "Bạn chưa có quà để đổi.";
        else if (type === ActionType.SPY_SWAP) {
          const spy = actions.find(
            (a) =>
              a.source === ActionSource.CARD && a.type === ActionType.SPY_OPEN,
          );
          if (!spy) ability.reason = "Cần chỉ định 1 người mở quà trước.";
          else if (spy.status === ActionStatus.PENDING)
            ability.reason = "Đang chờ người được chỉ định mở quà.";
          else if (spy.status !== ActionStatus.EXECUTED)
            ability.reason = "Lượt chỉ định mở quà đã bị chặn.";
          else {
            ability.fixedTargetId = spy.targetId;
            ability.usable = true;
          }
        } else ability.usable = true;

        abilities.push(ability);
      }
    }

    const privileges = await this.surpriseModel
      .find({ assigneeId: memberId, status: SurpriseStatus.DONE })
      .exec();
    for (const p of privileges) {
      const surpriseId = p._id.toString();
      const used = actions.some((a) => a.surpriseId === surpriseId);
      const ability: Ability = {
        source: ActionSource.SURPRISE,
        type: p.privilegeType,
        surpriseId,
        label: p.privilegeLabel,
        used,
        usable: false,
      };
      if (used) ability.reason = "Đã sử dụng.";
      else if (state.phase !== GamePhase.SURPRISE)
        ability.reason = "Đặc quyền đã hết hiệu lực.";
      else if (SWAPS.has(p.privilegeType) && !member.ResultId)
        ability.reason = "Bạn chưa có quà để đổi.";
      else ability.usable = true;
      abilities.push(ability);
    }

    return abilities;
  }

  /** Is there anyone who could still block an attack right now? */
  private async hasPotentialBlocker(
    state: GameState,
    attackerId: string,
  ): Promise<boolean> {
    if (state.phase === GamePhase.POWER) {
      const whites = await this.memberModel
        .find({
          IsAdmin: false,
          CardType: CardType.WHITE,
          ChosenTaskType: ChosenTaskType.TAKE_CHALLENGE,
        })
        .exec();
      const ids = whites
        .map((w) => w._id.toString())
        .filter((id) => id !== attackerId);
      if (ids.length === 0) return false;
      const usedBlocks = await this.actionModel.distinct("actorId", {
        actorId: { $in: ids },
        source: ActionSource.CARD,
        type: ActionType.BLOCK,
        status: CONSUMING,
      });
      return ids.length > usedBlocks.length;
    }
    if (state.phase === GamePhase.SURPRISE) {
      const shields = await this.surpriseModel
        .find({
          status: SurpriseStatus.DONE,
          privilegeType: ActionType.BLOCK,
          assigneeId: { $ne: attackerId },
        })
        .exec();
      for (const s of shields) {
        const used = await this.actionModel.exists({
          surpriseId: s._id.toString(),
          status: CONSUMING,
        });
        if (!used) return true;
      }
    }
    return false;
  }

  async useAbility(memberId: string, input: UseActionInput) {
    const action = await this.useAbilityLocked(memberId, input);
    return this.serializeAction(action);
  }

  private async useAbilityLocked(
    memberId: string,
    input: UseActionInput,
  ): Promise<GameActionDocument> {
    return this.redis.withLock("game:action", async () => {
      const state = await this.systemService.getGameState();
      const member = await this.memberModel.findById(memberId).exec();
      if (!member) throw new NotFoundException("Member not found");

      const abilities = await this.getAbilities(member, state);
      const ability = abilities.find(
        (a) =>
          a.source === input.source &&
          a.type === input.type &&
          (input.source !== ActionSource.SURPRISE ||
            a.surpriseId === input.surpriseId),
      );
      if (!ability) throw new BadRequestException("Bạn không có quyền năng này.");
      if (!ability.usable) {
        throw new BadRequestException(
          ability.reason || "Quyền năng này hiện không thể sử dụng.",
        );
      }

      const base = {
        actorId: memberId,
        actorName: member.Name,
        source: input.source,
        cardType:
          input.source === ActionSource.CARD ? member.CardType : undefined,
        surpriseId: input.surpriseId,
        type: input.type,
      };

      if (input.type === ActionType.REVEAL_SELF) {
        const action = await this.actionModel.create({
          ...base,
          targetId: memberId,
          targetName: member.Name,
          status: ActionStatus.PENDING,
          executesAt: new Date(),
        });
        return this.executeAction(action);
      }

      if (input.type === ActionType.BLOCK) {
        if (!input.targetActionId) {
          throw new BadRequestException("Chọn cuộc tấn công cần chặn.");
        }
        const attack = await this.actionModel.findById(input.targetActionId).exec();
        if (!attack || !ATTACKS.has(attack.type)) {
          throw new BadRequestException("Không tìm thấy cuộc tấn công.");
        }
        if (attack.actorId === memberId) {
          throw new BadRequestException("Không thể chặn hành động của chính mình.");
        }
        const blocked = await this.actionModel
          .findOneAndUpdate(
            { _id: attack._id, status: ActionStatus.PENDING },
            {
              status: ActionStatus.BLOCKED,
              blockedById: memberId,
              blockedByName: member.Name,
              resolvedAt: new Date(),
            },
            { new: true },
          )
          .exec();
        if (!blocked) {
          throw new BadRequestException(
            "Đã quá muộn: cuộc tấn công này đã được thực hiện hoặc bị chặn.",
          );
        }
        return this.actionModel.create({
          ...base,
          targetId: attack.targetId,
          targetName: attack.targetName,
          targetActionId: attack._id.toString(),
          status: ActionStatus.EXECUTED,
          resolvedAt: new Date(),
          note: `Chặn ${attack.actorName} → ${attack.targetName}`,
        });
      }

      // Attacks on another member.
      if (!input.targetId) throw new BadRequestException("Chọn người cần tác động.");
      if (input.targetId === memberId) {
        throw new BadRequestException("Không thể chọn chính mình.");
      }
      if (ability.fixedTargetId && ability.fixedTargetId !== input.targetId) {
        throw new BadRequestException(
          "Bạn chỉ được đổi quà với người bạn đã chỉ định mở quà.",
        );
      }
      const target = await this.memberModel.findById(input.targetId).exec();
      if (!target || target.IsAdmin) {
        throw new BadRequestException("Không tìm thấy người chơi.");
      }
      if (!target.ResultId) {
        throw new BadRequestException("Người này chưa có quà.");
      }

      const canBeBlocked = await this.hasPotentialBlocker(state, memberId);
      const graceMs = canBeBlocked ? gameConfig().actionGraceSeconds * 1000 : 0;
      const action = await this.actionModel.create({
        ...base,
        targetId: target._id.toString(),
        targetName: target.Name,
        status: ActionStatus.PENDING,
        executesAt: new Date(Date.now() + graceMs),
      });
      if (graceMs === 0) return this.executeAction(action);
      return action;
    });
  }

  async resolveDueActions() {
    const due = await this.actionModel
      .find({ status: ActionStatus.PENDING, executesAt: { $lte: new Date() } })
      .sort({ executesAt: 1 })
      .exec();
    for (const a of due) await this.executeAction(a);
  }

  /** Claims the action atomically, so it runs once even with several instances. */
  private async executeAction(action: GameActionDocument) {
    const claimed = await this.actionModel
      .findOneAndUpdate(
        { _id: action._id, status: ActionStatus.PENDING },
        { status: ActionStatus.EXECUTING },
        { new: true },
      )
      .exec();
    if (!claimed) return this.actionModel.findById(action._id).exec();

    let status = ActionStatus.EXECUTED;
    let note: string | undefined;
    try {
      note = await this.redis.withLock("game:gift", () =>
        this.applyEffect(claimed),
      );
    } catch (err: any) {
      status = ActionStatus.FAILED;
      note = err?.response?.message || err?.message || "Lỗi không xác định";
    }

    return this.actionModel
      .findByIdAndUpdate(
        claimed._id,
        { status, note, resolvedAt: new Date() },
        { new: true },
      )
      .exec();
  }

  private async applyEffect(a: GameActionDocument): Promise<string> {
    const target = await this.memberModel.findById(a.targetId).exec();
    if (!target?.ResultId) throw new Error(`${a.targetName} chưa có quà.`);

    if (!SWAPS.has(a.type)) {
      const gift = await this.resultModel
        .findByIdAndUpdate(target.ResultId, { Opened: true }, { new: true })
        .exec();
      return `Mở quà #${gift?.ResultNumber} của ${target.Name}`;
    }

    const actor = await this.memberModel.findById(a.actorId).exec();
    if (!actor?.ResultId) throw new Error(`${a.actorName} chưa có quà.`);

    const actorGift = actor.ResultId;
    const targetGift = target.ResultId;
    actor.ResultId = targetGift;
    target.ResultId = actorGift;
    await Promise.all([
      actor.save(),
      target.save(),
      this.resultModel.updateOne({ _id: actorGift }, { OwnerId: target._id.toString() }),
      this.resultModel.updateOne({ _id: targetGift }, { OwnerId: actor._id.toString() }),
    ]);
    const [g1, g2] = await Promise.all([
      this.resultModel.findById(actorGift).exec(),
      this.resultModel.findById(targetGift).exec(),
    ]);
    return `${actor.Name}: #${g1?.ResultNumber} → #${g2?.ResultNumber}; ${target.Name}: #${g2?.ResultNumber} → #${g1?.ResultNumber}`;
  }

  // ---------------------------------------------------------- read models

  private serializeAction(a: GameActionDocument, withNote = true) {
    return {
      id: a._id.toString(),
      actorId: a.actorId,
      actorName: a.actorName,
      source: a.source,
      cardType: a.cardType,
      type: a.type,
      targetId: a.targetId,
      targetName: a.targetName,
      targetActionId: a.targetActionId,
      status: a.status,
      executesAt: a.executesAt?.getTime(),
      resolvedAt: a.resolvedAt?.getTime(),
      createdAt: a.createdAt?.getTime(),
      blockedByName: a.blockedByName,
      note: withNote ? a.note : undefined,
    };
  }

  private serializeSurprise(s: SurpriseChallengeDocument) {
    return {
      id: s._id.toString(),
      order: s.order,
      description: s.description,
      privilegeType: s.privilegeType,
      privilegeLabel: s.privilegeLabel,
      status: s.status,
      assigneeId: s.assigneeId,
      assigneeName: s.assigneeName,
    };
  }

  private timeline(state: GameState) {
    const cfg = gameConfig();
    return {
      now: Date.now(),
      phase: state.phase,
      programStartedAt: state.programStartedAt,
      programEndsAt: state.programStartedAt
        ? state.programStartedAt + cfg.programMinutes * 60000
        : undefined,
      powerStartedAt: state.powerStartedAt,
      powerEndsAt: state.powerEndsAt,
      powerPhaseMinutes: cfg.powerPhaseMinutes,
      actionGraceSeconds: cfg.actionGraceSeconds,
    };
  }

  /** For the big screen (/home): no login needed, no gift numbers. */
  async getPublicState() {
    await this.resolveDueActions();
    const state = await this.systemService.getGameState();
    const [slots, members, actions, surprises, systemStatus] = await Promise.all([
      this.getSlots(),
      this.memberModel.find({ IsAdmin: false }).exec(),
      this.actionModel.find().sort({ createdAt: -1 }).limit(20).exec(),
      this.surpriseModel.find().sort({ order: 1 }).exec(),
      this.systemService.getSystemStatus(),
    ]);
    return {
      ...this.timeline(state),
      systemStatus,
      slots,
      stats: {
        members: members.length,
        withGift: members.filter(hasConfirmedGift).length,
        doingChallenge: members.filter((m) => m.Status === MemberStatus.TODO).length,
        cardsGranted: members.filter(isCardGranted).length,
      },
      feed: actions.map((a) => this.serializeAction(a, false)),
      surprises: surprises.map((s) => this.serializeSurprise(s)),
      /** Names only, for the name roulette on the big screen. */
      players: members.map((m) => m.Name),
    };
  }

  async getMyState(memberId: string) {
    await this.resolveDueActions();
    const state = await this.systemService.getGameState();
    const member = await this.memberModel.findById(memberId).exec();
    if (!member) throw new NotFoundException("Member not found");

    const [abilities, others, incoming, mine] = await Promise.all([
      this.getAbilities(member, state),
      this.memberModel.find({ IsAdmin: false, _id: { $ne: member._id } }).exec(),
      this.actionModel
        .find({ targetId: memberId, actorId: { $ne: memberId } })
        .sort({ createdAt: -1 })
        .exec(),
      this.actionModel.find({ actorId: memberId }).sort({ createdAt: -1 }).exec(),
    ]);

    const task = member.TaskId ? await this.taskModel.findById(member.TaskId).exec() : null;

    const giftIds = [member.ResultId, ...others.map((o) => o.ResultId)].filter(Boolean);
    const gifts = await this.resultModel.find({ _id: { $in: giftIds } }).exec();
    const giftById = new Map(gifts.map((g) => [g._id.toString(), g]));
    const myGift = member.ResultId ? giftById.get(member.ResultId) : undefined;

    const canBlock = abilities.some((a) => a.type === ActionType.BLOCK && a.usable);
    const blockable = canBlock
      ? await this.actionModel
          .find({ status: ActionStatus.PENDING, actorId: { $ne: memberId } })
          .sort({ executesAt: 1 })
          .exec()
      : [];

    return {
      ...this.timeline(state),
      member: {
        id: member._id.toString(),
        Name: member.Name,
        Status: member.Status,
        CardType: member.CardType,
        ChosenTaskType: member.ChosenTaskType,
        cardGranted: isCardGranted(member),
      },
      gift: myGift
        ? { id: myGift._id.toString(), ResultNumber: myGift.ResultNumber, Opened: myGift.Opened }
        : null,
      task: task ? { descriptions: task.descriptions, TaskType: task.TaskType } : null,
      abilities,
      targets: others
        .map((o) => ({
          id: o._id.toString(),
          Name: o.Name,
          hasGift: !!o.ResultId,
          giftOpened: !!(o.ResultId && giftById.get(o.ResultId)?.Opened),
        }))
        .sort((a, b) => a.Name.localeCompare(b.Name, "vi")),
      incoming: incoming.map((a) => this.serializeAction(a)),
      myActions: mine.map((a) => this.serializeAction(a)),
      blockable: blockable
        .filter((a) => ATTACKS.has(a.type))
        .map((a) => this.serializeAction(a, false)),
    };
  }

  // ------------------------------------------------------------- admin

  async getAdminOverview() {
    const pub = await this.getPublicState();
    const [actions, notReady] = await Promise.all([
      this.actionModel.find().sort({ createdAt: -1 }).exec(),
      this.memberModel.find(NOT_READY_FILTER).exec(),
    ]);
    return {
      ...pub,
      actions: actions.map((a) => this.serializeAction(a)),
      notReady: notReady.map((m) => ({ id: m._id.toString(), Name: m.Name, Status: m.Status })),
    };
  }

  async startPowerPhase(force = false) {
    const state = await this.systemService.getGameState();
    if (state.phase !== GamePhase.SETUP) {
      throw new BadRequestException("Chỉ bắt đầu được khi đang ở giai đoạn chuẩn bị.");
    }
    const notReady = await this.memberModel.find(NOT_READY_FILTER).exec();
    if (notReady.length > 0 && !force) {
      throw new BadRequestException({
        statusCode: 400,
        code: "NOT_READY",
        message: `Còn ${notReady.length} người chưa chọn chương trình (chưa có quà): ${notReady
          .map((m) => m.Name)
          .join(", ")}`,
        notReady: notReady.map((m) => m.Name),
      });
    }
    const now = Date.now();
    await this.systemService.setGameState({
      ...state,
      phase: GamePhase.POWER,
      programStartedAt: state.programStartedAt ?? now,
      powerStartedAt: now,
      powerEndsAt: now + gameConfig().powerPhaseMinutes * 60000,
    });
    return this.systemService.getGameState();
  }

  async startSurprisePhase() {
    const state = await this.systemService.getGameState();
    if (state.phase !== GamePhase.POWER && state.phase !== GamePhase.SURPRISE) {
      throw new BadRequestException("Cần chạy 8 phút quyền năng trước.");
    }
    if (state.phase === GamePhase.POWER) {
      const now = Date.now();
      await this.systemService.setGameState({
        ...state,
        phase: GamePhase.SURPRISE,
        powerEndsAt: now,
        surpriseStartedAt: now,
      });
    }
    return this.systemService.getGameState();
  }

  async endGame() {
    const state = await this.systemService.getGameState();
    await this.systemService.setGameState({
      ...state,
      phase: GamePhase.ENDED,
      endedAt: Date.now(),
    });
    // Cancel attacks still waiting: nothing is usable once the game is over.
    await this.actionModel.updateMany(
      { status: ActionStatus.PENDING },
      { status: ActionStatus.CANCELLED, note: "Chương trình kết thúc", resolvedAt: new Date() },
    );
    return this.systemService.getGameState();
  }

  /** Rehearsal helper: puts every player, task, gift and challenge back to the start. */
  async resetGame() {
    await Promise.all([
      this.memberModel.updateMany(
        { IsAdmin: false },
        {
          $unset: { ChosenTaskType: 1, CardType: 1, TaskId: 1, ResultId: 1, NumberItem: 1 },
          $set: { Status: MemberStatus.PENDING, CardStatus: false },
        },
      ),
      this.taskModel.updateMany({}, { Status: TaskStatus.OPEN }),
      this.resultModel.updateMany(
        {},
        { $set: { Status: ResultStatus.OPEN, Opened: false }, $unset: { OwnerId: 1 } },
      ),
      this.actionModel.deleteMany({}),
      this.surpriseModel.updateMany(
        {},
        {
          $set: { status: SurpriseStatus.OPEN },
          $unset: { assigneeId: 1, assigneeName: 1, assignedAt: 1, completedAt: 1 },
        },
      ),
    ]);
    await this.systemService.setGameState({ phase: GamePhase.SETUP });
    return this.systemService.getGameState();
  }

  async cancelAction(actionId: string) {
    const action = await this.actionModel
      .findOneAndUpdate(
        { _id: actionId, status: ActionStatus.PENDING },
        { status: ActionStatus.CANCELLED, note: "BTC huỷ", resolvedAt: new Date() },
        { new: true },
      )
      .exec();
    if (!action) {
      throw new BadRequestException("Chỉ huỷ được hành động đang chờ.");
    }
    return this.serializeAction(action);
  }

  // ---------------------------------------------------------- surprise

  async spinSurprise() {
    const state = await this.systemService.getGameState();
    if (state.phase !== GamePhase.SURPRISE) {
      throw new BadRequestException("NOEL SURPRISE EVENT chưa bắt đầu.");
    }
    return this.redis.withLock("game:surprise", async () => {
      const current = await this.surpriseModel
        .findOne({ status: SurpriseStatus.ASSIGNED })
        .exec();
      if (current) {
        throw new BadRequestException(
          "Hãy xác nhận hoặc bỏ qua thử thách đang diễn ra trước.",
        );
      }
      const open = await this.surpriseModel.find({ status: SurpriseStatus.OPEN }).exec();
      if (open.length === 0) {
        throw new BadRequestException("Đã hết thử thách bất ngờ.");
      }
      const taken = await this.surpriseModel.distinct("assigneeId", {
        status: SurpriseStatus.DONE,
      });
      const candidates = await this.memberModel
        .find({
          IsAdmin: false,
          ResultId: { $exists: true },
          _id: { $nin: taken.filter(Boolean) },
        })
        .exec();
      if (candidates.length === 0) {
        throw new BadRequestException("Không còn người chơi để chọn.");
      }
      const challenge = open[Math.floor(Math.random() * open.length)];
      const who = candidates[Math.floor(Math.random() * candidates.length)];
      challenge.status = SurpriseStatus.ASSIGNED;
      challenge.assigneeId = who._id.toString();
      challenge.assigneeName = who.Name;
      challenge.assignedAt = new Date();
      await challenge.save();
      return this.serializeSurprise(challenge);
    });
  }

  async completeSurprise(id: string) {
    const s = await this.surpriseModel
      .findOneAndUpdate(
        { _id: id, status: SurpriseStatus.ASSIGNED },
        { status: SurpriseStatus.DONE, completedAt: new Date() },
        { new: true },
      )
      .exec();
    if (!s) throw new BadRequestException("Thử thách không ở trạng thái đang diễn ra.");
    return this.serializeSurprise(s);
  }

  async skipSurprise(id: string) {
    const s = await this.surpriseModel
      .findOneAndUpdate(
        { _id: id, status: SurpriseStatus.ASSIGNED },
        {
          $set: { status: SurpriseStatus.OPEN },
          $unset: { assigneeId: 1, assigneeName: 1, assignedAt: 1 },
        },
        { new: true },
      )
      .exec();
    if (!s) throw new BadRequestException("Thử thách không ở trạng thái đang diễn ra.");
    return this.serializeSurprise(s);
  }
}

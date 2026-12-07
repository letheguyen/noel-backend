import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document } from "mongoose";

export type GameActionDocument = GameAction & Document;

export enum ActionType {
  /** RED: open your own gift. */
  REVEAL_SELF = "REVEAL_SELF",
  /** RED: require one chosen person to open their gift (max 1). */
  FORCE_OPEN = "FORCE_OPEN",
  /** RED: swap gifts with anyone. Surprise privilege: swap with anyone once. */
  SWAP = "SWAP",
  /** BLUE: choose one person to open their gift. */
  SPY_OPEN = "SPY_OPEN",
  /** BLUE: swap gifts with the person you spied on. */
  SPY_SWAP = "SPY_SWAP",
  /** WHITE: refuse one attack on yourself or on someone else. */
  BLOCK = "BLOCK",
}

export enum ActionSource {
  CARD = "CARD",
  SURPRISE = "SURPRISE",
}

export enum ActionStatus {
  /** Waiting for the grace period so a blocker can react. */
  PENDING = "PENDING",
  EXECUTING = "EXECUTING",
  EXECUTED = "EXECUTED",
  BLOCKED = "BLOCKED",
  CANCELLED = "CANCELLED",
  FAILED = "FAILED",
}

@Schema({ timestamps: true })
export class GameAction {
  @Prop({ required: true, index: true })
  actorId: string;

  @Prop({ required: true })
  actorName: string;

  @Prop({ type: String, enum: ActionSource, required: true })
  source: ActionSource;

  @Prop()
  cardType?: string;

  @Prop()
  surpriseId?: string;

  @Prop({ type: String, enum: ActionType, required: true })
  type: ActionType;

  @Prop({ index: true })
  targetId?: string;

  @Prop()
  targetName?: string;

  /** For BLOCK: the attack that was blocked. */
  @Prop()
  targetActionId?: string;

  @Prop({ type: String, enum: ActionStatus, default: ActionStatus.PENDING, index: true })
  status: ActionStatus;

  @Prop()
  executesAt?: Date;

  @Prop()
  resolvedAt?: Date;

  @Prop()
  blockedById?: string;

  @Prop()
  blockedByName?: string;

  @Prop()
  note?: string;

  createdAt?: Date;
}

export const GameActionSchema = SchemaFactory.createForClass(GameAction);

import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document } from "mongoose";
import { ActionType } from "./game-action.schema";

export type SurpriseChallengeDocument = SurpriseChallenge & Document;

export enum SurpriseStatus {
  OPEN = "OPEN",
  /** Drawn on the big screen, the member is doing it. */
  ASSIGNED = "ASSIGNED",
  /** Admin confirmed: the member holds the privilege. */
  DONE = "DONE",
}

@Schema({ timestamps: true })
export class SurpriseChallenge {
  @Prop({ default: 0 })
  order: number;

  @Prop({ required: true })
  description: string;

  @Prop({ type: String, enum: ActionType, required: true })
  privilegeType: ActionType;

  @Prop({ required: true })
  privilegeLabel: string;

  @Prop({ type: String, enum: SurpriseStatus, default: SurpriseStatus.OPEN })
  status: SurpriseStatus;

  @Prop()
  assigneeId?: string;

  @Prop()
  assigneeName?: string;

  @Prop()
  assignedAt?: Date;

  @Prop()
  completedAt?: Date;
}

export const SurpriseChallengeSchema =
  SchemaFactory.createForClass(SurpriseChallenge);

/** Seeded when the collection is empty. Replace with `npm run import:surprises`. */
export const DEFAULT_SURPRISES: Array<
  Pick<SurpriseChallenge, "order" | "description" | "privilegeType" | "privilegeLabel">
> = [
  {
    order: 1,
    description:
      "Chụp ảnh cùng 1 đồng nghiệp khác giới do BTC chỉ định và đăng vào post Noel kèm lời chúc.",
    privilegeType: ActionType.SWAP,
    privilegeLabel: "Quyền đổi quà với 1 người bất kỳ một lần.",
  },
  {
    order: 2,
    description: "Hát 1 đoạn bài hát Giáng Sinh trước toàn DIV (ít nhất 30 giây).",
    privilegeType: ActionType.FORCE_OPEN,
    privilegeLabel: "Quyền yêu cầu 1 người bất kỳ mở quà một lần.",
  },
  {
    order: 3,
    description: "Nhảy 1 điệu nhảy Noel 15 giây cùng 1 người do BTC chỉ định.",
    privilegeType: ActionType.BLOCK,
    privilegeLabel:
      "Quyền từ chối 1 cuộc tấn công (cho bản thân hoặc người khác) một lần.",
  },
];

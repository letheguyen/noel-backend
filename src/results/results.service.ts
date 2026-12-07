import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model } from "mongoose";
import { Result, ResultDocument, ResultStatus } from "./schemas/result.schema";
import { RedisService } from "../redis/redis.service";
import { MembersService } from "../members/members.service";
import { ChosenTaskType } from "../members/schemas/member.schema";

@Injectable()
export class ResultsService {
  constructor(
    @InjectModel(Result.name) private resultModel: Model<ResultDocument>,
    private redisService: RedisService,
    private membersService: MembersService,
  ) {}

  async getOpenResults(): Promise<ResultDocument[]> {
    return this.resultModel.find({ Status: ResultStatus.OPEN }).exec();
  }

  async findById(id: string): Promise<ResultDocument | null> {
    return this.resultModel.findById(id).exec();
  }

  async getRandomResult(): Promise<ResultDocument | null> {
    const results = await this.getOpenResults();
    if (results.length === 0) {
      return null;
    }

    const randomIndex = Math.floor(Math.random() * results.length);
    return results[randomIndex];
  }

  /**
   * Give the member a random gift. Every check runs inside the lock so a double
   * click cannot hand out two gifts.
   *  - chosenTaskType 1 (challenge): card challenge confirmed by admin (Status DONE).
   *  - chosenTaskType 2 (claim now): member took a "Nhận quà ngay" slot via /game/select.
   */
  async randomResultWithLock(
    memberId: string,
    chosenTaskType: number,
  ): Promise<ResultDocument> {
    return this.redisService.withLock("result:random", async () => {
      const member = await this.membersService.findById(memberId);
      if (!member) {
        throw new NotFoundException("Member not found");
      }

      if (member.ResultId) {
        throw new BadRequestException("Bạn đã nhận quà rồi. Không thể quay lại.");
      }

      if (chosenTaskType === ChosenTaskType.TAKE_CHALLENGE) {
        // The gift is drawn as soon as the card is drawn (shown on the
        // challenge screen); it only counts once the admin confirms.
        if (
          member.ChosenTaskType !== ChosenTaskType.TAKE_CHALLENGE ||
          !member.CardType
        ) {
          throw new BadRequestException(
            "Bạn chưa random thẻ quyền năng. Vui lòng chọn lại.",
          );
        }
      } else if (member.ChosenTaskType !== ChosenTaskType.CLAIM_REWARD) {
        throw new BadRequestException(
          'Bạn chưa giữ được vé "Nhận quà ngay". Vui lòng chọn lại.',
        );
      }

      const picked = await this.getRandomResult();
      if (!picked) {
        throw new NotFoundException("Đã hết quà. Vui lòng liên hệ BTC.");
      }

      const result = await this.resultModel
        .findOneAndUpdate(
          { _id: picked._id, Status: ResultStatus.OPEN },
          { Status: ResultStatus.HOLD, OwnerId: memberId },
          { new: true },
        )
        .exec();
      if (!result) {
        throw new BadRequestException("Quà vừa được người khác nhận, vui lòng thử lại.");
      }

      member.ResultId = result._id.toString();
      await member.save();
      return result;
    });
  }
}

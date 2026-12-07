import { Controller, Post, Body, UseGuards } from "@nestjs/common";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { AdminGuard } from "../auth/admin.guard";
import { MembersService } from "../members/members.service";
import { ResultsService } from "../results/results.service";
import { IsMongoId } from "class-validator";

class MarkTaskCompletedDto {
  @IsMongoId()
  memberId: string;
}

@Controller("admin")
export class AdminController {
  constructor(
    private readonly membersService: MembersService,
    private readonly resultsService: ResultsService,
  ) {}

  /**
   * Admin marks the challenge as done. Bookkeeping only: the card and the
   * gift already count from the moment they were drawn.
   */
  @Post("mark-task-completed")
  @UseGuards(JwtAuthGuard, AdminGuard)
  async markTaskCompleted(@Body() dto: MarkTaskCompletedDto) {
    const member = await this.membersService.markTaskCompleted(dto.memberId);

    // The gift is normally drawn together with the card; draw it here only if
    // that did not happen (e.g. members who chose before this change).
    let giftAssigned = !!member.ResultId;
    let giftError: string | undefined;
    if (!giftAssigned) {
      try {
        await this.resultsService.randomResultWithLock(dto.memberId, 1);
        giftAssigned = true;
      } catch (err: any) {
        giftError = err?.response?.message || err?.message;
      }
    }

    return {
      id: member._id,
      UUID: member.UUID,
      Name: member.Name,
      Status: member.Status,
      giftAssigned,
      giftError,
    };
  }
}

import { Controller, Post, Body, UseGuards } from "@nestjs/common";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { AdminGuard } from "../auth/admin.guard";
import { MembersService } from "../members/members.service";
import { ResultsService } from "../results/results.service";
import { IsString, IsNotEmpty } from "class-validator";

class MarkTaskCompletedDto {
  @IsString()
  @IsNotEmpty()
  memberId: string;
}

@Controller("admin")
export class AdminController {
  constructor(
    private readonly membersService: MembersService,
    private readonly resultsService: ResultsService,
  ) {}

  /**
   * Admin confirms the challenge: the card is granted and the gift is handed
   * out straight away (the player no longer has to press a button for it).
   */
  @Post("mark-task-completed")
  @UseGuards(JwtAuthGuard, AdminGuard)
  async markTaskCompleted(@Body() dto: MarkTaskCompletedDto) {
    const member = await this.membersService.markTaskCompleted(dto.memberId);

    let giftAssigned = false;
    let giftError: string | undefined;
    try {
      await this.resultsService.randomResultWithLock(dto.memberId, 1);
      giftAssigned = true;
    } catch (err: any) {
      giftError = err?.response?.message || err?.message;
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

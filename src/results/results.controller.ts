import {
  Controller,
  Get,
  Post,
  Body,
  UseGuards,
  Param,
  Request,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
import { ParseObjectIdPipe } from "../security/parse-object-id.pipe";
import { ResultsService } from "./results.service";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { SystemStatusGuard } from "../system/system-status.guard";
import { IsNumber, Min, Max } from "class-validator";
import { MembersService } from "../members/members.service";

class RandomResultDto {
  @IsNumber()
  @Min(1)
  @Max(2)
  ChosenTaskType: number;
}

@Controller("results")
export class ResultsController {
  constructor(
    private readonly resultsService: ResultsService,
    private readonly membersService: MembersService,
  ) {}

  @Get(":id")
  @UseGuards(JwtAuthGuard, SystemStatusGuard)
  async getResultDetails(@Param("id", ParseObjectIdPipe) id: string, @Request() req) {
    const result = await this.resultsService.findById(id);
    if (!result) {
      throw new NotFoundException("Result not found");
    }
    // A player may only look at their own gift.
    if (result.OwnerId !== req.user.memberId) {
      const me = await this.membersService.findById(req.user.memberId);
      if (!me?.IsAdmin) throw new ForbiddenException("Không có quyền xem quà này.");
    }
    return {
      id: result._id,
      ResultNumber: result.ResultNumber,
      Status: result.Status,
      OwnerId: result.OwnerId,
      Opened: result.Opened,
    };
  }

  @Post("random")
  @UseGuards(JwtAuthGuard, SystemStatusGuard)
  async randomResult(@Body() dto: RandomResultDto, @Request() req) {
    const memberId = req.user.memberId;
    // Also stores the result on the member, inside the same lock.
    const result = await this.resultsService.randomResultWithLock(
      memberId,
      dto.ChosenTaskType,
    );

    return {
      id: result._id,
      ResultNumber: result.ResultNumber,
      Status: result.Status,
    };
  }
}

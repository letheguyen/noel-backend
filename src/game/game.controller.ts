import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Request,
  UseGuards,
} from "@nestjs/common";
import {
  Equals,
  IsBoolean,
  IsEnum,
  IsMongoId,
  IsOptional,
} from "class-validator";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { AdminGuard } from "../auth/admin.guard";
import { SystemStatusGuard } from "../system/system-status.guard";
import { GameService, SelectOption } from "./game.service";
import { ParseObjectIdPipe } from "../security/parse-object-id.pipe";
import { ActionSource, ActionType } from "./schemas/game-action.schema";

class SelectDto {
  @IsEnum(SelectOption)
  option: SelectOption;
}

class UseActionDto {
  @IsEnum(ActionSource)
  source: ActionSource;

  @IsEnum(ActionType)
  type: ActionType;

  @IsOptional()
  @IsMongoId()
  targetId?: string;

  @IsOptional()
  @IsMongoId()
  targetActionId?: string;

  @IsOptional()
  @IsMongoId()
  surpriseId?: string;
}

class StartPowerDto {
  @IsOptional()
  @IsBoolean()
  force?: boolean;
}

class ResetDto {
  @Equals("RESET")
  confirm: string;
}

@Controller("game")
export class GameController {
  constructor(private readonly gameService: GameService) {}

  /** Big screen (/home). No login. */
  @Get("public")
  getPublicState() {
    return this.gameService.getPublicState();
  }

  @Get("slots")
  @UseGuards(JwtAuthGuard)
  getSlots() {
    return this.gameService.getSlots();
  }

  /** Option 1 "Nhận quà ngay" or option 2 "Random thẻ quyền năng". */
  @Post("select")
  @UseGuards(JwtAuthGuard, SystemStatusGuard)
  select(@Body() dto: SelectDto, @Request() req) {
    return this.gameService.select(req.user.memberId, dto.option);
  }

  @Get("me")
  @UseGuards(JwtAuthGuard)
  getMyState(@Request() req) {
    return this.gameService.getMyState(req.user.memberId);
  }

  @Post("actions")
  @UseGuards(JwtAuthGuard, SystemStatusGuard)
  useAbility(@Body() dto: UseActionDto, @Request() req) {
    return this.gameService.useAbility(req.user.memberId, dto);
  }

  // ----------------------------------------------------------- admin

  @Get("admin/overview")
  @UseGuards(JwtAuthGuard, AdminGuard)
  getAdminOverview() {
    return this.gameService.getAdminOverview();
  }

  @Post("admin/power/start")
  @UseGuards(JwtAuthGuard, AdminGuard)
  startPower(@Body() dto: StartPowerDto) {
    return this.gameService.startPowerPhase(!!dto.force);
  }

  @Post("admin/surprise/start")
  @UseGuards(JwtAuthGuard, AdminGuard)
  startSurprise() {
    return this.gameService.startSurprisePhase();
  }

  @Post("admin/end")
  @UseGuards(JwtAuthGuard, AdminGuard)
  endGame() {
    return this.gameService.endGame();
  }

  @Post("admin/reset")
  @UseGuards(JwtAuthGuard, AdminGuard)
  reset(@Body() _dto: ResetDto) {
    return this.gameService.resetGame();
  }

  @Post("admin/actions/:id/cancel")
  @UseGuards(JwtAuthGuard, AdminGuard)
  cancelAction(@Param("id", ParseObjectIdPipe) id: string) {
    return this.gameService.cancelAction(id);
  }

  @Post("admin/surprise/spin")
  @UseGuards(JwtAuthGuard, AdminGuard)
  spinSurprise() {
    return this.gameService.spinSurprise();
  }

  @Post("admin/surprise/:id/complete")
  @UseGuards(JwtAuthGuard, AdminGuard)
  completeSurprise(@Param("id", ParseObjectIdPipe) id: string) {
    return this.gameService.completeSurprise(id);
  }

  @Post("admin/surprise/:id/skip")
  @UseGuards(JwtAuthGuard, AdminGuard)
  skipSurprise(@Param("id", ParseObjectIdPipe) id: string) {
    return this.gameService.skipSurprise(id);
  }
}

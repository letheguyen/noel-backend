import {
  Controller,
  Post,
  Body,
  UseGuards,
  Request,
  HttpException,
  HttpStatus,
} from "@nestjs/common";
import { RedisService } from "../redis/redis.service";
import {
  clientIp,
  loginFailWindowMs,
  loginMaxFails,
} from "../security/security.config";
import { AuthService } from "./auth.service";
import { JwtAuthGuard } from "./jwt-auth.guard";
import { IsString, IsNotEmpty, MaxLength, Matches } from "class-validator";

class LoginDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  @Matches(/^[A-Za-z0-9-]+$/, { message: "UUID không hợp lệ" })
  UUID: string;
}

@Controller("auth")
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly redis: RedisService,
  ) {}

  @Post("login")
  async login(@Body() loginDto: LoginDto, @Request() req) {
    // Login codes are short: limit wrong guesses per IP to stop brute force.
    const failKey = `loginfail:${clientIp(req)}`;
    if ((await this.redis.count(failKey)) >= loginMaxFails()) {
      throw new HttpException(
        "Nhập sai quá nhiều lần, vui lòng thử lại sau ít phút.",
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    try {
      return await this.authService.login(loginDto.UUID);
    } catch (err: any) {
      if (err?.status === HttpStatus.NOT_FOUND) {
        await this.redis.hit(failKey, loginFailWindowMs());
      }
      throw err;
    }
  }

  @Post("logout")
  @UseGuards(JwtAuthGuard)
  async logout(@Request() req) {
    await this.authService.logout(req.user.uuid);
    return { message: "Logged out successfully" };
  }
}

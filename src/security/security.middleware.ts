import { HttpStatus, Injectable, NestMiddleware } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import type { NextFunction, Request, Response } from "express";
import { RedisService } from "../redis/redis.service";
import {
  allowedOrigins,
  clientIp,
  isDirectLocal,
  rateLimitPerSecond,
} from "./security.config";

/**
 * Runs before every route:
 * 1. Only the frontend origin (FRONTEND_URL) may call the API. Browsers always
 *    send Origin on these cross-site calls, so a missing or other Origin is
 *    refused.
 * 2. At most RATE_LIMIT_PER_SECOND requests per second per client: per player
 *    when the request carries a valid token (players may share one office IP),
 *    otherwise per IP.
 * Requests made directly on this machine (not through the tunnel) skip both.
 */
@Injectable()
export class SecurityMiddleware implements NestMiddleware {
  constructor(
    private readonly redis: RedisService,
    private readonly jwt: JwtService,
  ) {}

  async use(req: Request, res: Response, next: NextFunction) {
    // Scripts and checks run on this machine skip both checks.
    if (isDirectLocal(req)) return next();

    {
      const origin = (req.headers.origin || "").replace(/\/$/, "");
      if (!origin || !allowedOrigins().includes(origin)) {
        return res
          .status(HttpStatus.FORBIDDEN)
          .json({ statusCode: 403, message: "Origin not allowed" });
      }
    }

    const key = `rl:${this.clientKey(req)}:${Math.floor(Date.now() / 1000)}`;
    try {
      const count = await this.redis.hit(key, 2000);
      if (count > rateLimitPerSecond()) {
        res.setHeader("Retry-After", "1");
        return res.status(HttpStatus.TOO_MANY_REQUESTS).json({
          statusCode: 429,
          message: "Bạn thao tác quá nhanh, vui lòng thử lại sau 1 giây.",
        });
      }
    } catch {
      // Redis down: do not block the game because of the limiter.
    }
    next();
  }

  private clientKey(req: Request): string {
    const auth = req.headers.authorization;
    if (auth?.startsWith("Bearer ")) {
      try {
        const payload = this.jwt.verify(auth.slice(7));
        if (payload?.memberId) return `m:${payload.memberId}`;
      } catch {
        // invalid token: fall back to the IP
      }
    }
    return `ip:${clientIp(req)}`;
  }
}

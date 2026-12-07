import type { Request } from "express";

/** Origins allowed to call the API: FRONTEND_URL, comma separated. */
export function allowedOrigins(): string[] {
  return (process.env.FRONTEND_URL || "")
    .split(",")
    .map((o) => o.trim().replace(/\/$/, ""))
    .filter(Boolean);
}

export const rateLimitPerSecond = () =>
  parseInt(process.env.RATE_LIMIT_PER_SECOND || "8", 10);

export const loginMaxFails = () =>
  parseInt(process.env.LOGIN_MAX_FAILS || "20", 10);

export const loginFailWindowMs = () =>
  parseInt(process.env.LOGIN_FAIL_WINDOW_MINUTES || "10", 10) * 60000;

/**
 * A request made on this machine (scripts, health checks), not through the
 * tunnel: it comes from loopback and carries no forwarding header.
 */
export function isDirectLocal(req: Request): boolean {
  const remote = req.socket.remoteAddress || "";
  const loopback =
    remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
  return loopback && !req.headers["x-forwarded-for"];
}

/** Client IP; behind the tunnel this comes from X-Forwarded-For. */
export const clientIp = (req: Request) => req.ip || req.socket.remoteAddress || "unknown";

import {
  Injectable,
  OnModuleInit,
  OnModuleDestroy,
  ServiceUnavailableException,
} from "@nestjs/common";
import Redis from "ioredis";
import { randomUUID } from "crypto";

const RELEASE_SCRIPT =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private client: Redis;

  onModuleInit() {
    this.client = new Redis({
      host: process.env.REDIS_HOST || "localhost",
      port: parseInt(process.env.REDIS_PORT || "6379"),
    });
  }

  onModuleDestroy() {
    this.client.disconnect();
  }

  async acquireLock(key: string, ttl: number): Promise<boolean> {
    const result = await this.client.set(
      key,
      "locked",
      "EX",
      Math.ceil(ttl / 1000),
      "NX",
    );
    return result === "OK";
  }

  async releaseLock(key: string): Promise<void> {
    await this.client.del(key);
  }

  /**
   * Run `fn` while holding a Redis lock. Waits (with retries) up to `waitMs`
   * instead of failing immediately when many users click at the same time.
   */
  async withLock<T>(
    key: string,
    fn: () => Promise<T>,
    ttlMs = 10000,
    waitMs = 8000,
  ): Promise<T> {
    const token = randomUUID();
    const deadline = Date.now() + waitMs;
    while ((await this.client.set(key, token, "PX", ttlMs, "NX")) !== "OK") {
      if (Date.now() > deadline) {
        throw new ServiceUnavailableException(
          "Hệ thống đang bận, vui lòng thử lại sau vài giây.",
        );
      }
      await sleep(40 + Math.random() * 80);
    }
    try {
      return await fn();
    } finally {
      await this.client.eval(RELEASE_SCRIPT, 1, key, token);
    }
  }

  async set(key: string, value: string, ttl?: number): Promise<void> {
    if (ttl) {
      await this.client.set(key, value, "EX", Math.ceil(ttl / 1000));
    } else {
      await this.client.set(key, value);
    }
  }

  async get(key: string): Promise<string | null> {
    return this.client.get(key);
  }

  async del(key: string): Promise<void> {
    await this.client.del(key);
  }
}

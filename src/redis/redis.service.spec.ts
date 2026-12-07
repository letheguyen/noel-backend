import { ServiceUnavailableException } from "@nestjs/common";
import { RedisService } from "./redis.service";

/** Minimal ioredis stand-in: SET NX PX and the token-checked release script. */
class FakeClient {
  store = new Map<string, string>();

  async set(key: string, value: string, ..._args: unknown[]) {
    if (this.store.has(key)) return null;
    this.store.set(key, value);
    return "OK";
  }

  async eval(_script: string, _n: number, key: string, token: string) {
    if (this.store.get(key) === token) {
      this.store.delete(key);
      return 1;
    }
    return 0;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("RedisService.withLock", () => {
  let service: RedisService;
  let client: FakeClient;

  beforeEach(() => {
    service = new RedisService();
    client = new FakeClient();
    (service as any).client = client;
  });

  it("chạy lần lượt: không có 2 lượt cùng ở trong khoá", async () => {
    let inside = 0;
    let maxInside = 0;
    const order: number[] = [];

    await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        service.withLock("game:select", async () => {
          inside++;
          maxInside = Math.max(maxInside, inside);
          await sleep(5);
          order.push(i);
          inside--;
        }),
      ),
    );

    expect(maxInside).toBe(1);
    expect(order).toHaveLength(10);
    expect(client.store.size).toBe(0);
  });

  it("trả về kết quả của hàm và nhả khoá", async () => {
    await expect(service.withLock("k", async () => 42)).resolves.toBe(42);
    expect(client.store.has("k")).toBe(false);
  });

  it("hàm lỗi: vẫn nhả khoá và ném lại lỗi", async () => {
    await expect(
      service.withLock("k", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(client.store.has("k")).toBe(false);
  });

  it("chờ quá lâu: trả 503 'Hệ thống đang bận' và không chạy hàm", async () => {
    client.store.set("k", "someone-else");
    const fn = jest.fn();

    const err: any = await service.withLock("k", fn, 10000, 150).catch((e) => e);

    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect(err.message).toMatch("Hệ thống đang bận");
    expect(fn).not.toHaveBeenCalled();
  });

  it("chỉ nhả khoá do chính mình giữ (khoá đã hết hạn và người khác đang giữ)", async () => {
    await service.withLock("k", async () => {
      // Our lock expired and another caller took it meanwhile.
      client.store.set("k", "other-token");
    });
    expect(client.store.get("k")).toBe("other-token");
  });

  it("đợi người đang giữ khoá nhả ra rồi mới chạy", async () => {
    client.store.set("k", "holder");
    setTimeout(() => client.store.delete("k"), 100);

    await expect(service.withLock("k", async () => "ran")).resolves.toBe("ran");
  });
});

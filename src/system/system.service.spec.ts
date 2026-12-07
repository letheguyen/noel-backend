import { SystemService } from "./system.service";
import { GamePhase } from "./game-state";
import { RedisService } from "../redis/redis.service";
import { FakeRedisService } from "../testing/fake-redis.service";

describe("SystemService", () => {
  let redis: FakeRedisService;
  let system: SystemService;

  beforeEach(async () => {
    redis = new FakeRedisService();
    system = new SystemService(redis as unknown as RedisService);
    await system.onModuleInit();
  });

  it("mặc định hệ thống tắt và game ở SETUP", async () => {
    expect(await system.getSystemStatus()).toBe("off");
    expect(await system.isSystemOn()).toBe(false);
    expect((await system.getGameState()).phase).toBe(GamePhase.SETUP);
  });

  it("bật hệ thống lần đầu thì bắt đầu đồng hồ 1 giờ; bật lại không reset đồng hồ", async () => {
    await system.setSystemStatus("on");
    const first = (await system.getGameState()).programStartedAt;
    expect(first).toBeDefined();

    await system.setSystemStatus("off");
    await system.setSystemStatus("on");
    expect((await system.getGameState()).programStartedAt).toBe(first);
    expect(await system.isSystemOn()).toBe(true);
  });

  it("đang POWER mà hết giờ thì tự chuyển sang SURPRISE và lưu lại", async () => {
    const endedAt = Date.now() - 1000;
    await system.setGameState({ phase: GamePhase.POWER, powerEndsAt: endedAt });

    const state = await system.getGameState();
    expect(state.phase).toBe(GamePhase.SURPRISE);
    expect(state.surpriseStartedAt).toBe(endedAt);
    expect(JSON.parse(await redis.get("game:state")).phase).toBe(GamePhase.SURPRISE);
  });

  it("đang POWER và còn giờ thì giữ nguyên", async () => {
    await system.setGameState({ phase: GamePhase.POWER, powerEndsAt: Date.now() + 60000 });
    expect((await system.getGameState()).phase).toBe(GamePhase.POWER);
  });

  it("dữ liệu trạng thái hỏng thì quay về SETUP thay vì lỗi", async () => {
    await redis.set("game:state", "{not json");
    expect((await system.getGameState()).phase).toBe(GamePhase.SETUP);
  });
});

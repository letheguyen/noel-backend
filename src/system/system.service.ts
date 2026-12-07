import { Injectable, OnModuleInit } from "@nestjs/common";
import { RedisService } from "../redis/redis.service";
import { GamePhase, GameState } from "./game-state";

const SYSTEM_STATUS_KEY = "system:status";
const GAME_STATE_KEY = "game:state";

@Injectable()
export class SystemService implements OnModuleInit {
  constructor(private readonly redisService: RedisService) {}

  async onModuleInit() {
    // Initialize system status to "off" if not exists
    const currentStatus = await this.redisService.get(SYSTEM_STATUS_KEY);
    if (!currentStatus) {
      await this.redisService.set(SYSTEM_STATUS_KEY, "off");
    }
  }

  async getSystemStatus(): Promise<"on" | "off"> {
    const status = await this.redisService.get(SYSTEM_STATUS_KEY);
    return (status === "on" ? "on" : "off") as "on" | "off";
  }

  async setSystemStatus(status: "on" | "off"): Promise<void> {
    await this.redisService.set(SYSTEM_STATUS_KEY, status);
    if (status === "on") {
      // The 1h program timeline starts the first time the system is turned on.
      const state = await this.getGameState();
      if (!state.programStartedAt) {
        await this.setGameState({ ...state, programStartedAt: Date.now() });
      }
    }
  }

  async isSystemOn(): Promise<boolean> {
    const status = await this.getSystemStatus();
    return status === "on";
  }

  /**
   * Current game state. The POWER phase ends by itself when its countdown is
   * over: the state then moves to SURPRISE.
   */
  async getGameState(): Promise<GameState> {
    const raw = await this.redisService.get(GAME_STATE_KEY);
    let state: GameState = { phase: GamePhase.SETUP };
    if (raw) {
      try {
        state = { phase: GamePhase.SETUP, ...JSON.parse(raw) };
      } catch {
        // keep default
      }
    }
    if (
      state.phase === GamePhase.POWER &&
      state.powerEndsAt &&
      Date.now() >= state.powerEndsAt
    ) {
      state = {
        ...state,
        phase: GamePhase.SURPRISE,
        surpriseStartedAt: state.powerEndsAt,
      };
      await this.setGameState(state);
    }
    return state;
  }

  async setGameState(state: GameState): Promise<void> {
    await this.redisService.set(GAME_STATE_KEY, JSON.stringify(state));
  }
}

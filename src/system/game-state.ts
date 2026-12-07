export enum GamePhase {
  /** Login, choose option, do challenges, admin confirms. */
  SETUP = "SETUP",
  /** 8-minute window: power cards (RED/BLUE/WHITE) are usable. */
  POWER = "POWER",
  /** NOEL SURPRISE EVENT: random challenges + privileges. */
  SURPRISE = "SURPRISE",
  ENDED = "ENDED",
}

export interface GameState {
  phase: GamePhase;
  programStartedAt?: number;
  powerStartedAt?: number;
  powerEndsAt?: number;
  surpriseStartedAt?: number;
  endedAt?: number;
}

const int = (name: string, fallback: number) => {
  const v = parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(v) && v >= 0 ? v : fallback;
};

/** Read at call time so values from .env (ConfigModule) are applied. */
export const gameConfig = () => ({
  programMinutes: int("PROGRAM_MINUTES", 60),
  powerPhaseMinutes: int("POWER_PHASE_MINUTES", 8),
  /** Seconds an attack waits so a WHITE / shield holder can block it. */
  actionGraceSeconds: int("ACTION_GRACE_SECONDS", 30),
  claimNowLimit: int("SLOT_CLAIM_NOW", 10),
  cards: {
    RED: { limit: int("SLOT_RED", 10), weight: int("WEIGHT_RED", 40) },
    BLUE: { limit: int("SLOT_BLUE", 7), weight: int("WEIGHT_BLUE", 30) },
    WHITE: { limit: int("SLOT_WHITE", 6), weight: int("WEIGHT_WHITE", 30) },
  },
});

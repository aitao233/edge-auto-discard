// src/engine/safety_controller.js
// Safety controller: circuit breaker for adaptive tuning.
// Low tech-debt notes:
// - One clear rule: if EMA too high => freeze + rollback.
// - No hidden "smart" behavior -> predictable in production.

import { ENGINE_CONFIG } from "./config.js";

export function checkAndApplyCircuitBreaker(adaptiveState = {}, now = Date.now()) {
  const cfg = ENGINE_CONFIG.safety;
  const ema = typeof adaptiveState?.emaMistake === "number" ? adaptiveState.emaMistake : 0;

  if (ema <= cfg.circuitBreakMistakeEma) {
    return { adaptiveState, tripped: false };
  }

  const next = {
    ...adaptiveState,
    frozenUntil: now + cfg.circuitBreakFreezeMs,
    enterOffset: 0,
    lastTripAt: now,
  };

  return { adaptiveState: next, tripped: true };
}

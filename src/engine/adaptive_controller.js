// src/engine/adaptive_controller.js
// SAFE adaptive controller: ONLY tunes enter threshold (no policy override).
// Low tech-debt notes:
// - Pure functions + explicit state in/out -> easy to test.
// - Constant-time updates per tick (no scans).
// - Hard clamps prevent runaway + future debugging nightmares.

import { ENGINE_CONFIG } from "./config.js";

function clamp(x, lo, hi) {
  return Math.max(lo, Math.min(hi, x));
}

export function getEffectiveEnter(baseEnter, enterOffset) {
  const { enterClamp } = ENGINE_CONFIG.adaptive;
  return clamp(baseEnter + enterOffset, enterClamp[0], enterClamp[1]);
}

/**
 * Tune enterOffset based on EMA mistake.
 * @param {object} adaptiveState GlobalAdaptiveState
 * @param {object} settings settings (needs adaptiveMode + baseEnter)
 * @param {number} now timestamp
 * @returns {{adaptiveState: object, effectiveEnter: number, tuned: boolean, delta: number}}
 */
export function maybeTuneEnter(adaptiveState = {}, settings = {}, now = Date.now()) {
  const cfg = ENGINE_CONFIG.adaptive;
  const mode = settings?.adaptiveMode || "OFF";
  const baseEnter = typeof settings?.baseEnter === "number" ? settings.baseEnter : cfg.baseEnter;

  // frozen => no update
  if (adaptiveState.frozenUntil && now < adaptiveState.frozenUntil) {
    return {
      adaptiveState,
      effectiveEnter: getEffectiveEnter(baseEnter, adaptiveState.enterOffset || 0),
      tuned: false,
      delta: 0,
    };
  }

  if (mode !== "SAFE") {
    return {
      adaptiveState,
      effectiveEnter: getEffectiveEnter(baseEnter, adaptiveState.enterOffset || 0),
      tuned: false,
      delta: 0,
    };
  }

  const lastTuneAt = adaptiveState.lastTuneAt || 0;
  if (now - lastTuneAt < cfg.tuneEveryMs) {
    return {
      adaptiveState,
      effectiveEnter: getEffectiveEnter(baseEnter, adaptiveState.enterOffset || 0),
      tuned: false,
      delta: 0,
    };
  }

  const ema = typeof adaptiveState.emaMistake === "number" ? adaptiveState.emaMistake : cfg.targetMistake;
  const error = ema - cfg.targetMistake;

  let delta = cfg.k * error;
  delta = clamp(delta, -cfg.enterOffsetStepLimit, cfg.enterOffsetStepLimit);

  const prevOffset = adaptiveState.enterOffset || 0;
  const nextOffset = prevOffset + delta;

  const nextEffectiveEnter = getEffectiveEnter(baseEnter, nextOffset);
  const clampedOffset = nextEffectiveEnter - baseEnter;

  const nextState = {
    ...adaptiveState,
    enterOffset: clampedOffset,
    lastTuneAt: now,
  };

  return {
    adaptiveState: nextState,
    effectiveEnter: nextEffectiveEnter,
    tuned: true,
    delta,
  };
}

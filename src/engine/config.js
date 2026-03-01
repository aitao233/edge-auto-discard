// src/engine/config.js
// Central config for Collapse-Based Decision Engine.  
// Code defaults enable easy tuning but can be overridden via settings.

export const ENGINE_CONFIG = Object.freeze({
  // inner loop timing
  tickMs: 5000,                 // ideal tick (not guaranteed in MV3)
  decisionBudgetMs: 30000,      // 30s budget window
  cooldownMs: 120000,           // 2min cooldown after discard

  baseEnter: 0.8,
  exit: 0.35,

  gain: 0.15,
  leak: 0.02,

  // telemetry / trace (shared)
  traceKey: "trace",
  traceMax: 2000,
  traceWriteSMin: 0.65,
  traceVisibleMax: 50,

  adaptive: Object.freeze({
    // SAFE mode only
    baseEnter: 0.8,           // fallback if settings.baseEnter not set
    targetMistake: 0.02,
    mistakeWindowMs: 60000,
    mistakeMinActiveMs: 3000,

    emaAlpha: 0.05,
    tuneEveryMs: 10 * 60 * 1000,
    k: 0.02,

    enterOffsetStepLimit: 0.01,
    enterClamp: [0.70, 0.95],
  }),

  safety: Object.freeze({
    circuitBreakMistakeEma: 0.08,
    circuitBreakFreezeMs: 6 * 60 * 60 * 1000,
  }),
});

// backwards compatibility alias (some callers still use ENGINE)
export const ENGINE = ENGINE_CONFIG;

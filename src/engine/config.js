// src/engine/config.js
// Central config for Collapse-Based Decision Engine.
// Keep as code defaults first; can be moved to settings later.

export const ENGINE = Object.freeze({
  // Inner loop
  tickMs: 5000,                 // ideal tick (not guaranteed in MV3)
  decisionBudgetMs: 30000,      // 30s budget window
  cooldownMs: 120000,           // 2min cooldown after discard
  enter: 0.82,
  exit: 0.35,
  gain: 0.15,
  leak: 0.02,

  // Trace
  traceKey: "trace",
  traceMax: 2000,
  traceWriteSMin: 0.65,
  traceVisibleMax: 50,
});

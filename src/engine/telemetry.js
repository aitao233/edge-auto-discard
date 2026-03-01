// src/engine/telemetry.js
// Owns global telemetry + adaptive state persistence.
// Keep writes bounded: only write when values change meaningfully.

import { ENGINE_CONFIG } from "./config.js";
import { traceLog } from "./trace_log.js";

const TELEMETRY_KEY = "telemetry";

export function getDefaultTelemetry() {
  return {
    pendingMistakes: {},
    adaptiveState: {
      emaMistake: ENGINE_CONFIG.adaptive.targetMistake,
      enterOffset: 0,
      frozenUntil: 0,
      lastTuneAt: 0,
      lastTripAt: 0,
    },
  };
}

function clamp01(x) {
  if (x < 0) return 0;
  if (x > 1) return 1;
  return x;
}

export function updateMistakeEma(adaptiveState = {}, mistake01) {
  const a = ENGINE_CONFIG.adaptive.emaAlpha;
  const prev = typeof adaptiveState?.emaMistake === "number"
    ? adaptiveState.emaMistake
    : ENGINE_CONFIG.adaptive.targetMistake;

  const next = prev * (1 - a) + clamp01(mistake01) * a;
  return { ...adaptiveState, emaMistake: next };
}

async function loadState() {
  const data = await chrome.storage.local.get([TELEMETRY_KEY]);
  const raw = data[TELEMETRY_KEY] || {};
  const def = getDefaultTelemetry();
  return {
    ...def,
    ...raw,
    adaptiveState: { ...def.adaptiveState, ...(raw.adaptiveState || {}) },
  };
}

async function saveState(state) {
  await chrome.storage.local.set({ [TELEMETRY_KEY]: state });
}

export async function loadTelemetry() {
  return await loadState();
}

export async function saveTelemetry(telemetry) {
  await saveState(telemetry);
}

function nowMs() {
  return Date.now();
}

// Existing mis-discard helpers kept and adapted to sync adaptiveState

async function markDiscard(tabId, host) {
  const state = await loadState();
  const ts = nowMs();

  cleanupPending(state, ts);

  state.pendingMistakes[String(tabId)] = {
    discardedAt: ts,
    activatedAt: 0,
    counted: false,
    host: host || "",
  };

  await saveState(state);

  traceLog.maybe({
    ts,
    tabId,
    host,
    kind: "DISCARD_MARK",
    emaMistake: state.emaMistake,
  });
}

async function onTabActivated(tabId) {
  const state = await loadState();
  const key = String(tabId);
  const item = state.pendingMistakes[key];
  if (!item || item.counted) return;

  const ts = nowMs();
  if (ts - item.discardedAt > ENGINE_CONFIG.adaptive.mistakeWindowMs) {
    delete state.pendingMistakes[key];
    await saveState(state);
    return;
  }

  if (!item.activatedAt) {
    item.activatedAt = ts;
    await saveState(state);

    traceLog.maybe({
      ts,
      tabId,
      host: item.host,
      kind: "MISTAKE_ARM",
      emaMistake: state.emaMistake,
    });
  }
}

async function tryCountMistake(tabId) {
  const state = await loadState();
  const key = String(tabId);
  const item = state.pendingMistakes[key];
  if (!item || item.counted) return;

  const ts = nowMs();
  if (!item.activatedAt) return;

  if (ts - item.discardedAt > ENGINE_CONFIG.adaptive.mistakeWindowMs) {
    delete state.pendingMistakes[key];
    await saveState(state);
    return;
  }

  const activeDur = ts - item.activatedAt;
  if (activeDur < ENGINE_CONFIG.adaptive.mistakeMinActiveMs) return;

  item.counted = true;

  const mistake = 1;
  state.emaMistake = clamp01(
    state.emaMistake * (1 - ENGINE_CONFIG.adaptive.emaAlpha) + mistake * ENGINE_CONFIG.adaptive.emaAlpha
  );
  state.adaptiveState = updateMistakeEma(state.adaptiveState, mistake);

  delete state.pendingMistakes[key];

  await saveState(state);

  traceLog.maybe({
    ts,
    tabId,
    host: item.host,
    kind: "MISTAKE_COUNTED",
    emaMistake: state.emaMistake,
    meta: { activeDurMs: activeDur },
  });
}

function cleanupPending(state, ts) {
  const win = ENGINE_CONFIG.adaptive.mistakeWindowMs;
  const pm = state.pendingMistakes || {};
  for (const [k, v] of Object.entries(pm)) {
    const discardedAt = v?.discardedAt || 0;
    if (!discardedAt || ts - discardedAt > win) delete pm[k];
  }
}

async function getTelemetrySnapshot() {
  const state = await loadState();
  return { emaMistake: state.emaMistake, adaptiveState: state.adaptiveState };
}

async function resetTelemetry() {
  const def = getDefaultTelemetry();
  await saveState(def);
  traceLog.maybe({
    ts: nowMs(),
    kind: "TELEMETRY_RESET",
    emaMistake: def.emaMistake,
  });
}

export const telemetry = Object.freeze({
  markDiscard,
  onTabActivated,
  tryCountMistake,
  loadTelemetry,
  saveTelemetry,
  getTelemetrySnapshot,
  updateMistakeEma,
  resetTelemetry,
});

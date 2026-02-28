// src/engine/telemetry.js
// Step3: Mis-discard detection + EMA stats only (no tuning).
//
// Mis-discard ("mistake") definition:
// - Tab was discarded by us
// - Within mistakeWindowMs it becomes activated
// - And user stays on it for > 3000ms
//
// We store only global EMA in settings.telemetry (small, stable).
// Per-tab recent discard is kept in memory to avoid storage churn.

import { getSettings, setSettings } from "../background/settingsManager.js";

const SETTINGS_KEY = "settings";

// Step3 constants (match your spec)
const mistakeWindowMs = 60_000;
const stayMs = 3_000;
const emaAlpha = 0.05;

// In-memory: tabId -> discardedAt
const recentDiscards = new Map();       // tabId -> ts
const pendingActivation = new Map();    // tabId -> timerId

function now() { return Date.now(); }

export function noteDiscard(tabId, ts = now()) {
  recentDiscards.set(tabId, ts);

  // Keep map bounded (low tech debt): prune old entries opportunistically
  const cutoff = ts - mistakeWindowMs * 2;
  for (const [id, t] of recentDiscards) {
    if (t < cutoff) recentDiscards.delete(id);
  }
}

async function updateEma(mistake01, ts = now()) {
  const settings = await getSettings();
  const tel = settings.telemetry || {};

  const prev = (typeof tel.emaMistake === "number") ? tel.emaMistake : 0.02;
  const next = prev * (1 - emaAlpha) + mistake01 * emaAlpha;

  await setSettings({
    telemetry: {
      ...tel,
      emaMistake: Number(next.toFixed(5)),
      lastUpdatedAt: ts
    }
  });
}

export function onTabActivated(tabId) {
  const tDiscard = recentDiscards.get(tabId);
  if (!tDiscard) return;

  const ts = now();
  if (ts - tDiscard > mistakeWindowMs) return;

  // Start a "stay check": only count mistake if user stays > stayMs
  if (pendingActivation.has(tabId)) {
    clearTimeout(pendingActivation.get(tabId));
  }

  const timerId = setTimeout(async () => {
    pendingActivation.delete(tabId);

    // If the tab is still active after stayMs, count mistake = 1
    // We check active tab in its window via chrome.tabs.get(tabId) best-effort:
    try {
      const tab = await chrome.tabs.get(tabId);
      // If tab still exists and is active in some window => treat as user stayed
      if (tab && tab.active) {
        await updateEma(1, now());
      } else {
        await updateEma(0, now());
      }
    } catch {
      // tab gone: not a mistake
      await updateEma(0, now());
    } finally {
      // Remove discard marker to avoid double counting for same discard
      recentDiscards.delete(tabId);
    }
  }, stayMs);

  pendingActivation.set(tabId, timerId);
}

export async function resetLearning() {
  const settings = await getSettings();
  const tel = settings.telemetry || {};
  await setSettings({
    telemetry: { ...tel, emaMistake: 0.02, lastUpdatedAt: now() }
  });
}

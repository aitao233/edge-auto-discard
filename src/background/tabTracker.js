// tabTracker.js
// Tracks last-activity timestamps for tabs using browser events.
// No global mutable state: all state is persisted in storage.
// This is robust in MV3 because service workers can be suspended anytime.

const ACTIVITY_KEY = "tabActivity"; 
// shape: { [tabId: string]: { lastActiveMs: number } }

// transient in-memory caches used for synchronous reads in the engine.
// These survive only for the lifetime of the service worker and are intentionally cheap.
const lastActivatedAt = new Map(); // tabId -> ts
const lastActiveMap = new Map(); // tabId -> lastActiveMs (kept in sync with persistent storage on writes)
const lastSeenAt = new Map(); // tabId -> ts

async function loadActivityMap() {
  const data = await chrome.storage.local.get(ACTIVITY_KEY);
  return data[ACTIVITY_KEY] || {};
}

async function saveActivityMap(map) {
  await chrome.storage.local.set({ [ACTIVITY_KEY]: map });
}

export async function markActive(tabId, whenMs = Date.now()) {
  if (typeof tabId !== "number") return;

  // update in-memory cache for fast sync reads
  lastActiveMap.set(tabId, whenMs);

  const map = await loadActivityMap();
  map[String(tabId)] = { lastActiveMs: whenMs };
  await saveActivityMap(map);
}

export async function removeTab(tabId) {
  const map = await loadActivityMap();
  delete map[String(tabId)];
  await saveActivityMap(map);
  lastActiveMap.delete(tabId);
}

// Synchronous accessor used by engine buildSignalsFromTab (fast, in-memory)
export function getLastActiveMs(tabId) {
  return lastActiveMap.get(tabId) ?? null;
}

export async function pruneMissingTabs() {
  // Defensive cleanup to avoid storage growth.
  const tabs = await chrome.tabs.query({});
  const alive = new Set(tabs.map(t => String(t.id)));

  const map = await loadActivityMap();
  let changed = false;

  for (const tabId of Object.keys(map)) {
    if (!alive.has(tabId)) {
      delete map[tabId];
      changed = true;
    }
  }
  if (changed) await saveActivityMap(map);
}

// -------------------- activation tracking (for cooldown) ------------------
// keep a small map of when tabs were last activated; synchronous access is
// important for the discard sweep.
import { onTabActivated } from "../engine/telemetry.js";

chrome.tabs.onActivated.addListener(({ tabId }) => {
  lastActivatedAt.set(tabId, Date.now());
  // also update the persistent "last active" record so the two stay roughly
  // in sync; this is not strictly required for cooldown but avoids weirdness
  // where a tab is activated then immediately discarded because the storage
  // value lagged.
  markActive(tabId).catch(() => {});

  try { onTabActivated(tabId); } catch {};
});

chrome.tabs.onRemoved.addListener((tabId) => {
  lastActivatedAt.delete(tabId);
});

export function getLastActivatedMs(tabId) {
  return lastActivatedAt.get(tabId) ?? null;
}

// -------------------- engine signal builder --------------------
// Convert Chrome tab -> TabSignals expected by engine.

export function noteSeen(tabId, ts = Date.now()) {
  lastSeenAt.set(tabId, ts);
}

// Convert a chrome Tab into the canonical TabSignals used by engine.
export function buildSignalsFromTab(tab, now = Date.now(), keepAliveMs = 120000) {
  const tabId = tab?.id;
  if (typeof tabId !== "number") return null;

  noteSeen(tabId, now);

  const lastActiveAt = (typeof getLastActiveMs === "function") ? (getLastActiveMs(tabId) ?? null) : null;
  const lastActivatedAtSync = (typeof getLastActivatedMs === "function") ? (getLastActivatedMs(tabId) ?? null) : null;

  const keepAliveUntil = lastActivatedAtSync ? (lastActivatedAtSync + keepAliveMs) : 0;

  return {
    tabId,
    url: tab.url || "",
    pinned: !!tab.pinned,
    audible: !!tab.audible,
    muted: !!(tab.mutedInfo?.muted),
    discarded: !!tab.discarded,
    lastActiveAt: lastActiveAt || 0,
    lastSeenAt: lastSeenAt.get(tabId) || now,
    keepAliveUntil,
  };
}

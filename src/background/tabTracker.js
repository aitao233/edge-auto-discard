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

// --- Activity cache + throttled persist (MV3 storage write optimization) ---
let activityCache = null;
let saveTimer = null;
const SAVE_DEBOUNCE_MS = 1500;

async function ensureCacheLoaded() {
  if (activityCache) return activityCache;
  const data = await chrome.storage.local.get(ACTIVITY_KEY);
  activityCache = data[ACTIVITY_KEY] || {};
  return activityCache;
}

async function flushActivitySoon() {
  if (saveTimer) return; // already scheduled
  
  saveTimer = setTimeout(async () => {
    saveTimer = null;
    try {
      if (!activityCache) return;
      await chrome.storage.local.set({ [ACTIVITY_KEY]: activityCache });
    } catch (e) {
      // If write fails, don't crash—just let the next tick retry
      // optionally log: console.warn("tabTracker persist failed", e);
    }
  }, SAVE_DEBOUNCE_MS);
}

async function loadActivityMap() {
  return await ensureCacheLoaded();
}

async function saveActivityMap(map) {
  // Don't call saveActivityMap directly anymore; use the throttled version
  activityCache = map;
  await flushActivitySoon();
}

export async function markActive(tabId, whenMs = Date.now()) {
  if (typeof tabId !== "number") return;

  // update in-memory cache for fast sync reads
  lastActiveMap.set(tabId, whenMs);

  const map = await ensureCacheLoaded();
  map[String(tabId)] = { lastActiveMs: whenMs };
  
  // Throttled persist: doesn't write immediately, batches within SAVE_DEBOUNCE_MS
  await flushActivitySoon();
}

export async function removeTab(tabId) {
  const map = await ensureCacheLoaded();
  delete map[String(tabId)];
  await flushActivitySoon();
  lastActiveMap.delete(tabId);
}

// Accessor used by engine buildSignalsFromTab.  Returns last-active time in ms.
// Previously this was synchronous and only read the in-memory cache, which is
// lost whenever the service worker sleeps.  To make the value reliable across
// SW restarts we treat cache-miss as a signal to read from storage and repopulate.
export async function getLastActiveMs(tabId) {
  if (typeof tabId !== "number") return Date.now();

  const hit = lastActiveMap.get(tabId);
  if (typeof hit === "number") return hit;

  // cache miss -> read from persistent store
  try {
    const data = await chrome.storage.local.get(ACTIVITY_KEY);
    const map = data?.[ACTIVITY_KEY] || {};
    const v = map[String(tabId)]?.lastActiveMs;
    const ms = typeof v === "number" ? v : Date.now();
    lastActiveMap.set(tabId, ms);
    return ms;
  } catch {
    // storage failure should not crash policy; fall back to now
    const now = Date.now();
    lastActiveMap.set(tabId, now);
    return now;
  }
}

export async function pruneMissingTabs() {
  // Defensive cleanup to avoid storage growth.
  const tabs = await chrome.tabs.query({});
  const alive = new Set(tabs.map(t => String(t.id)));

  const map = await ensureCacheLoaded();
  let changed = false;

  for (const tabId of Object.keys(map)) {
    if (!alive.has(tabId)) {
      delete map[tabId];
      changed = true;
    }
  }
  if (changed) await flushActivitySoon();
}

// -------------------- activation tracking (for cooldown) ------------------
// keep a small map of when tabs were last activated; synchronous access is
// important for the discard sweep.
import { telemetry } from "../engine/telemetry.js";

chrome.tabs.onActivated.addListener(({ tabId }) => {
  lastActivatedAt.set(tabId, Date.now());
  // also update the persistent "last active" record so the two stay roughly
  // in sync; this is not strictly required for cooldown but avoids weirdness
  // where a tab is activated then immediately discarded because the storage
  // value lagged.
  markActive(tabId).catch(() => {});

  try { telemetry.onTabActivated(tabId); } catch {};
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
export async function buildSignalsFromTab(tab, now = Date.now(), keepAliveMs = 120000) {
  const tabId = tab?.id;
  if (typeof tabId !== "number") return null;

  noteSeen(tabId, now);

  const lastActiveAt = await getLastActiveMs(tabId);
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

// tabTracker.js
// Tracks last-activity timestamps for tabs using browser events.
// No global mutable state: all state is persisted in storage.
// This is robust in MV3 because service workers can be suspended anytime.

const ACTIVITY_KEY = "tabActivity"; 
// shape: { [tabId: string]: { lastActiveMs: number } }

// transient in-memory cache of the last time a tab was activated.
// Used purely for the cooldown guard in discardWorker; survives only
// for the lifetime of the service worker and is intentionally cheap.
const lastActivatedAt = new Map(); // tabId -> ts

async function loadActivityMap() {
  const data = await chrome.storage.local.get(ACTIVITY_KEY);
  return data[ACTIVITY_KEY] || {};
}

async function saveActivityMap(map) {
  await chrome.storage.local.set({ [ACTIVITY_KEY]: map });
}

export async function markActive(tabId, whenMs = Date.now()) {
  if (typeof tabId !== "number") return;

  const map = await loadActivityMap();
  map[String(tabId)] = { lastActiveMs: whenMs };
  await saveActivityMap(map);
}

export async function removeTab(tabId) {
  const map = await loadActivityMap();
  delete map[String(tabId)];
  await saveActivityMap(map);
}

export async function getLastActiveMs(tabId) {
  const map = await loadActivityMap();
  const entry = map[String(tabId)];
  return entry?.lastActiveMs ?? null;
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
chrome.tabs.onActivated.addListener(({ tabId }) => {
  lastActivatedAt.set(tabId, Date.now());
  // also update the persistent "last active" record so the two stay roughly
  // in sync; this is not strictly required for cooldown but avoids weirdness
  // where a tab is activated then immediately discarded because the storage
  // value lagged.
  markActive(tabId).catch(() => {});
});

chrome.tabs.onRemoved.addListener((tabId) => {
  lastActivatedAt.delete(tabId);
});

export function getLastActivatedMs(tabId) {
  return lastActivatedAt.get(tabId) ?? null;
}

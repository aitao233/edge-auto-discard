// tabTracker.js
// Tracks last-activity timestamps for tabs using browser events.
// No global mutable state: all state is persisted in storage.
// This is robust in MV3 because service workers can be suspended anytime.

const ACTIVITY_KEY = "tabActivity"; 
// shape: { [tabId: string]: { lastActiveMs: number } }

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

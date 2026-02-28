// discardManager.js
// Decides which tabs are eligible to discard and performs discard or queues them
// when "confirmBeforeDiscard" is enabled.

import { getSettings } from "./settingsManager.js";
import { getLastActiveMs, getLastActivatedMs } from "./tabTracker.js";
import { logger } from "./logger.js";

const PENDING_KEY = "pendingDiscards";
// shape: { [tabId: string]: { reason: string, queuedAtMs: number } }

// audible tabs and recently-activated tabs are exempted from automatic
// discarding. cooldown is configurable below.
const COOLDOWN_MINUTES = 5;
const COOLDOWN_MS = COOLDOWN_MINUTES * 60_000;

async function loadPending() {
  const data = await chrome.storage.local.get(PENDING_KEY);
  return data[PENDING_KEY] || {};
}

async function savePending(pending) {
  await chrome.storage.local.set({ [PENDING_KEY]: pending });
}

function normalizeHost(urlString) {
  try {
    const u = new URL(urlString);
    return u.hostname;
  } catch {
    return null;
  }
}

function isWhitelisted(tab, whitelist) {
  // Simple matching rules:
  // - {type:"url"} matches exact URL string
  // - {type:"host"} matches hostname equality
  if (!tab?.url) return false;

  const host = normalizeHost(tab.url);

  return whitelist.some(entry => {
    if (!entry?.type || !entry?.value) return false;
    if (entry.type === "url") return tab.url === entry.value;
    if (entry.type === "host") return host && host === entry.value;
    return false;
  });
}

function isDiscardableTab(tab) {
  // Avoid discarding special / internal tabs.
  // Edge/Chrome internal pages generally can't/shouldn't be discarded.
  if (!tab || typeof tab.id !== "number") return false;
  if (!tab.url) return false;

  const url = tab.url;
  const blockedSchemes = ["chrome:", "edge:", "about:", "chrome-extension:"];
  if (blockedSchemes.some(s => url.startsWith(s))) return false;

  // Pinned tabs are often "important" by user intent — treat as implicitly protected.
  if (tab.pinned) return false;

  // Active tab should never be discarded.
  if (tab.active) return false;

  return true;
}

async function updateBadgeCount() {
  const pending = await loadPending();
  const count = Object.keys(pending).length;

  await chrome.action.setBadgeText({ text: count > 0 ? String(count) : "" });
  // No colors specified to keep it minimal/default.
}

export async function getPendingDiscards() {
  return await loadPending();
}

export async function clearPending(tabId) {
  const pending = await loadPending();
  delete pending[String(tabId)];
  await savePending(pending);
  await updateBadgeCount();
}

export async function discardNow(tabId) {
  // Clears pending and discards immediately
  await clearPending(tabId);
  try {
    await chrome.tabs.discard(tabId);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
}

export async function runDiscardSweep() {
  const settings = await getSettings();
  if (!settings.enabled) return;

  const thresholdMs = Math.max(1, settings.inactivityMinutes) * 60_000;

  const tabs = await chrome.tabs.query({});
  const now = Date.now();

  logger.info("POLICY_RUN", "Sweep started", {
    thresholdMin: settings.inactivityMinutes,
    confirm: !!settings.confirmBeforeDiscard
  });

  const pending = await loadPending();
  let pendingChanged = false;

  for (const tab of tabs) {
    if (!isDiscardableTab(tab)) continue;

    // 1) Audible guard: do not discard tabs that are currently producing sound.
    if (tab.audible) {
      // the warn level is sufficient; the UI will show it if the option pane
      // is open.
      logger.warn("SKIP_AUDIBLE", "Skipped audible tab", { tabId: tab.id });
      continue;
    }

    // 2) Cooldown guard: avoid thrashing recently activated tabs.
    const lastAct = getLastActivatedMs(tab.id);
    if (lastAct && (Date.now() - lastAct) < COOLDOWN_MS) {
      logger.warn("SKIP_COOLDOWN", "Skipped due to cooldown", {
        tabId: tab.id,
        sinceSec: Math.floor((Date.now() - lastAct) / 1000)
      });
      continue;
    }

    if (tab.discarded) continue; // already discarded
    if (isWhitelisted(tab, settings.whitelist)) {
      logger.warn("SKIP_WHITELIST", "Skipped whitelisted tab", {
        tabId: tab.id,
        host: normalizeHost(tab.url) || ""
      });
      continue;
    }

    const lastActiveMs = await getLastActiveMs(tab.id);
    // If we have no record, be conservative: treat "now" as last active.
    const effectiveLastActive = lastActiveMs ?? now;

    const inactiveFor = now - effectiveLastActive;
    if (inactiveFor < thresholdMs) continue;

    logger.info("DISCARD_ATTEMPT", "Attempt discard", {
      tabId: tab.id,
      host: normalizeHost(tab.url) || "",
      inactiveMin: Math.floor(inactiveFor / 60_000)
    });

    if (settings.confirmBeforeDiscard) {
      // Semi-confirmation mode: queue for user approval in popup.
      const key = String(tab.id);
      if (!pending[key]) {
        pending[key] = {
          reason: `Inactive for ~${Math.round(inactiveFor / 60_000)} min`,
          queuedAtMs: now
        };
        pendingChanged = true;
      }
    } else {
      // Auto discard
      try {
        await chrome.tabs.discard(tab.id);
        logger.info("DISCARD_OK", "Discarded tab", { tabId: tab.id });
      } catch (e) {
        logger.error("DISCARD_FAIL", "Discard failed", {
          tabId: tab.id,
          err: String(e?.message || e)
        });
      }
    }
  }

  if (pendingChanged) {
    await savePending(pending);
  }

  await updateBadgeCount();

  logger.info("POLICY_RUN", "Sweep finished");
  await logger.flush(); // ✅ 每分钟最多一次，成本很低，但可靠性极高
}

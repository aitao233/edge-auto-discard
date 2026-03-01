// discardManager.js
// Decides which tabs are eligible to discard and performs discard or queues them
// when "confirmBeforeDiscard" is enabled.

import { getSettings } from "./settingsManager.js";
import { getLastActivatedMs } from "./tabTracker.js";
import { logger } from "./logger.js";
import { ENGINE } from "../engine/config.js";
import { upsertSignals, engineParamsFromSettings, loadDecision, saveDecision } from "../engine/store.js";
import { maybeTuneEnter } from "../engine/adaptive_controller.js";
import { checkAndApplyCircuitBreaker } from "../engine/safety_controller.js";
import { loadTelemetry, saveTelemetry } from "../engine/telemetry.js";
import { evaluateTab } from "../engine/decision_controller.js";
import { discardTab } from "../engine/action.js";
import { pushTrace, flush as flushTrace, shouldWriteTrace } from "../engine/trace_log.js";
import { buildSignalsFromTab } from "./tabTracker.js";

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

export async function runDiscardSweep(options = {}) {
  const reason = options.reason || "UNKNOWN";
  
  // --- Heartbeat: record when sweep ran (for Options page status) ---
  await chrome.storage.local.set({ lastPolicyRunAt: Date.now() });

  const settings = await getSettings();
  if (!settings.enabled) return;

  const now = Date.now();
  const params = engineParamsFromSettings(settings);

  // derive baseEnter (settings override possible)
  const baseEnter = typeof settings.baseEnter === "number" ? settings.baseEnter : ENGINE.baseEnter;

  // ---------- adaptive tuning support (via telemetry) ----------
  const telemetryData = await loadTelemetry();
  let adaptiveState = telemetryData.adaptiveState || {};

  // 1) safety first
  const safetyRes = checkAndApplyCircuitBreaker(adaptiveState, now);
  adaptiveState = safetyRes.adaptiveState;

  if (safetyRes.tripped) {
    pushTrace({
      ts: now,
      level: "warn",
      type: "CIRCUIT_BREAK",
      msg: "Adaptive frozen + rollback enterOffset=0",
      meta: { emaMistake: adaptiveState.emaMistake, frozenUntil: adaptiveState.frozenUntil }
    });
  }

  // 2) maybe tune
  const adaptiveMode = settings.adaptiveMode || "OFF";
  const tuneRes = maybeTuneEnter(adaptiveState, { ...settings, adaptiveMode, baseEnter }, now);
  adaptiveState = tuneRes.adaptiveState;

  if (tuneRes.tuned) {
    pushTrace({
      ts: now,
      level: "info",
      type: "TUNE_ENTER",
      msg: "SAFE tune enterOffset",
      meta: {
        delta: tuneRes.delta,
        emaMistake: adaptiveState.emaMistake,
        enterOffset: adaptiveState.enterOffset,
        effectiveEnter: tuneRes.effectiveEnter
      }
    });
  }

  if (safetyRes.tripped || tuneRes.tuned) {
    // persist telemetry
    await saveTelemetry({ ...telemetryData, adaptiveState });
  }

  const effectiveEnter = tuneRes.effectiveEnter;
  params.enter = effectiveEnter;
  // -------------------------------------------------------------

  const tabs = await chrome.tabs.query({});

  // DEBUG: force discard one candidate during ALARM runs to verify API
  if (reason === "ALARM") {
    const victim = tabs.find(t => t?.id && !t.active && !t.pinned && !t.audible && typeof t.url === "string" && t.url.startsWith("http"));
    if (victim) {
      logger.warn("DEBUG_FORCE", "force discarding for sanity check", { tabId: victim.id, url: victim.url });
      try {
        await chrome.tabs.discard(victim.id);
        logger.info("DEBUG_FORCE", "success force discard", { tabId: victim.id });
      } catch (e) {
        logger.error("DEBUG_FORCE", "force discard failed", { tabId: victim.id, error: String(e) });
      }
    }
  }

  // 分片处理：每次最多处理 30 个（符合你 Step9.2）
  const chunk = tabs.slice(0, 30);

  let attempts = 0, oks = 0, fails = 0;
  let skipWhitelist = 0, skipAudible = 0, skipCooldown = 0;
  let hardBlocked = 0, traceWrites = 0;

  for (const tab of chunk) {
    if (!tab || typeof tab.id !== "number") continue;

    // whitelist still applies (hard guard outside engine, low debt)
    if (isWhitelisted(tab, settings.whitelist)) {
      skipWhitelist++;
      logger.warn("SKIP_WHITELIST", "Skipped whitelisted tab", { tabId: tab.id, host: (()=>{try{return new URL(tab.url).host}catch{return ""}})() });
      continue;
    }

    const sig = await buildSignalsFromTab(tab, now, ENGINE.cooldownMs);
    if (!sig) continue;
    upsertSignals(sig);

    // ensure persistent decision state is loaded before evaluation
    await loadDecision(tab.id);
    const { decision, trace } = evaluateTab(sig, now, params);

    // persist updated decision so SW restarts don't reset S
    await saveDecision(tab.id, decision);

    // attach adaptive metadata to trace for debugging/visibility
    trace.adaptive = {
      effectiveEnter,
      enterOffset: adaptiveState.enterOffset,
      tuned: tuneRes.tuned,
      frozenUntil: adaptiveState.frozenUntil,
      tripped: safetyRes.tripped
    };

    // Trace: only write when high S / action / hard block (bounded, low IO)
    // For DISCARD actions, we'll re-trace after execution with actionResult
    const shouldTraceBeforeAction = shouldWriteTrace(trace, params) && trace.action !== "DISCARD";
    if (shouldTraceBeforeAction) {
      pushTrace(trace);
      traceWrites++;
    }

    // Hard blocks (pinned, audible, keepAlive, systemUrl) are reported here.
    if (trace.hardBlocked) {
      hardBlocked++;
      const names = new Set((trace.evidenceItems || []).map(x => x?.name));
      if (names.has("audible")) {
        skipAudible++;
        logger.warn("SKIP_AUDIBLE", "Skipped audible tab", { tabId: tab.id, host: trace.host });
      }
      // Don't attempt action on hard-blocked tabs.
      continue;
    }

    // Cooldown guard: avoid thrashing recently-acted tabs.
    if (trace.cooldownRemaining > 0) {
      skipCooldown++;
      logger.warn("SKIP_COOLDOWN", "Skipped due to cooldown", { tabId: tab.id, cooldownRemaining: trace.cooldownRemaining });
      continue;
    }

    if (trace.action === "DISCARD") {
      attempts++;
      logger.info("DISCARD_ATTEMPT", "Attempt discard", { tabId: tab.id, host: trace.host, S: trace.S });

      const res = await discardTab(tab);
      
      if (res.ok) {
        oks++;
        trace.actionResult = "OK";
        logger.info("DISCARD_OK", "Discarded tab", { tabId: tab.id, host: trace.host });
      } else {
        fails++;
        trace.actionResult = `FAIL:${res.error}`;
        logger.error("DISCARD_FAIL", "Discard failed", { tabId: tab.id, error: res.error });
      }
      
      // Record trace with actionResult
      if (shouldWriteTrace(trace, params)) {
        pushTrace(trace);
        traceWrites++;
      }
    }
  }

  // Only write POLICY_RUN when something interesting happened.
  // This keeps logs focused (skips/errors/actions) and avoids log spam.
  const hasInteresting =
    attempts > 0 ||
    oks > 0 ||
    fails > 0 ||
    skipWhitelist > 0 ||
    (typeof skipAudible === "number" && skipAudible > 0) ||
    (typeof skipCooldown === "number" && skipCooldown > 0) ||
    (typeof hardBlocked === "number" && hardBlocked > 0);

  if (hasInteresting) {
    logger.info("POLICY_RUN", "Sweep summary", {
      attempts,
      ok: oks,
      fail: fails,
      skipWhitelist,
      skipAudible: skipAudible ?? 0,
      skipCooldown: skipCooldown ?? 0,
      hardBlocked: hardBlocked ?? 0,
      // optional: how many traces were written this sweep
      traceWrites: traceWrites ?? 0,
    });
  }

  // Important for MV3: force flush trace + logs so they persist before SW sleeps.
  await flushTrace();
  await logger.flush().catch(() => {});
}

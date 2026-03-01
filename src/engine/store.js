// src/engine/store.js
// In-memory state store for tab signals + decisions.
// Low tech-debt: minimal maps, no heavy persistence. Global adaptation can be persisted later.

import { ENGINE } from "./config.js";

const signalsMap = new Map();   // tabId -> TabSignals
const decisionMap = new Map();  // tabId -> TabDecision

// --- global adaptive tuning state persisted separately ---
const ADAPTIVE_KEY = "engine_adaptive_state";

export const DEFAULT_ADAPTIVE_STATE = Object.freeze({
  emaMistake: 0.02,
  enterOffset: 0.0,
  frozenUntil: 0,
  lastTuneAt: 0
});

export async function getAdaptiveState() {
  const data = await chrome.storage.local.get([ADAPTIVE_KEY]);
  return { ...DEFAULT_ADAPTIVE_STATE, ...(data[ADAPTIVE_KEY] || {}) };
}

export async function setAdaptiveState(next) {
  await chrome.storage.local.set({ [ADAPTIVE_KEY]: next });
  return next;
}

export async function resetAdaptiveState() {
  const next = { ...DEFAULT_ADAPTIVE_STATE };
  await chrome.storage.local.set({ [ADAPTIVE_KEY]: next });
  return next;
}

export { ADAPTIVE_KEY };

export function upsertSignals(sig) {
  if (!sig || typeof sig.tabId !== "number") return;
  signalsMap.set(sig.tabId, sig);
}

export function getSignals(tabId) {
  return signalsMap.get(tabId) || null;
}

export async function deleteTab(tabId) {
  signalsMap.delete(tabId);
  decisionMap.delete(tabId);
  try {
    await chrome.storage.local.remove(`decision_${tabId}`);
  } catch {
    // ignore
  }
}

export function getOrInitDecision(tabId) {
  let d = decisionMap.get(tabId);
  if (!d) {
    d = {
      S: 0.5,
      mode: "ACTIVE",        // "ACTIVE" | "DISCARDED"
      lastEvalAt: 0,
      lastActionAt: 0,
      pendingUntil: 0,
    };
    decisionMap.set(tabId, d);
  }
  return d;
}

// write-through setter; callers should await this so data ends up on disk.
export async function saveDecision(tabId, d) {
  if (typeof tabId !== "number" || !d) return;
  decisionMap.set(tabId, d);
  try {
    await chrome.storage.local.set({ [`decision_${tabId}`]: d });
  } catch {
    // ignore write errors
  }
}

// load a single decision from storage and put it into memory
export async function loadDecision(tabId) {
  if (typeof tabId !== "number") return null;
  try {
    const data = await chrome.storage.local.get(`decision_${tabId}`);
    const stored = data[`decision_${tabId}`];
    if (stored) {
      decisionMap.set(tabId, stored);
      return stored;
    }
  } catch {
    // ignore
  }
  return null;
}

export function getAllTabIds() {
  return Array.from(signalsMap.keys());
}

export function engineParamsFromSettings(settings) {
  // Step1: Use existing "inactivityMinutes" as the idle scale (soft evidence).
  // Other engine params remain code defaults for now (low complexity).
  const inactivityMin = Math.max(1, Number(settings?.inactivityMinutes ?? 30));
  const idleScaleMs = inactivityMin * 60_000;

  return {
    ...ENGINE,
    idleScaleMs,
  };
}

// src/engine/store.js
// In-memory state store for tab signals + decisions.
// Low tech-debt: minimal maps, no heavy persistence. Global adaptation can be persisted later.

import { ENGINE } from "./config.js";

const signalsMap = new Map();   // tabId -> TabSignals
const decisionMap = new Map();  // tabId -> TabDecision

export function upsertSignals(sig) {
  if (!sig || typeof sig.tabId !== "number") return;
  signalsMap.set(sig.tabId, sig);
}

export function getSignals(tabId) {
  return signalsMap.get(tabId) || null;
}

export function deleteTab(tabId) {
  signalsMap.delete(tabId);
  decisionMap.delete(tabId);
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

export function setDecision(tabId, d) {
  decisionMap.set(tabId, d);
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

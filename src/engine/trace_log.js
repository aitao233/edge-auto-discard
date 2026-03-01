// src/engine/trace_log.js
// Trace ring buffer: bounded (2000), debounced flush, explicit flush supported.
// Separate from general logs to avoid schema mixing.

import { ENGINE } from "./config.js";

const TRACE_KEY = ENGINE.traceKey;
const MAX = ENGINE.traceMax;

let pending = [];
let flushTimer = null;
const FLUSH_DEBOUNCE_MS = 300; // UI debounce is 300ms; match it to reduce churn.

function clampMeta(obj) {
  // Prevent huge payloads: trace is structured but can still balloon.
  // Keep evidenceItems already bounded; this is defensive.
  try {
    const s = JSON.stringify(obj);
    if (s.length > 8000) return { truncated: true };
    return obj;
  } catch {
    return { meta: "[unserializable]" };
  }
}

export function shouldWriteTrace(trace, params = ENGINE) {
  if (!trace) return false;

  // Noise guard: system/internal pages are never discardable, so tracing them is not useful.
  // This reduces trace spam significantly.
  if (trace.hardBlocked && trace.evidenceItems?.some?.(x => x?.name === "systemUrl")) {
    return false;
  }

  if (trace.action && trace.action !== "NONE") return true;

  // Only keep user-relevant hard blocks to reduce noise.
  if (trace.hardBlocked) {
    const names = new Set((trace.evidenceItems || []).map(x => x?.name));
    if (names.has("pinned") || names.has("audible") || names.has("keepAlive")) return true;
    return false;
  }

  if (trace.S >= params.traceWriteSMin) return true;
  return false;
}

export function pushTrace(trace) {
  if (!trace) return;
  pending.push(clampMeta(trace));
  scheduleFlush();
}

function scheduleFlush() {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flush().catch(() => {});
  }, FLUSH_DEBOUNCE_MS);
}

export async function flush() {
  if (pending.length === 0) return;

  const { [TRACE_KEY]: existing = [] } = await chrome.storage.local.get([TRACE_KEY]);
  const merged = existing.concat(pending);
  pending = [];

  const trimmed = merged.length > MAX ? merged.slice(-MAX) : merged;
  await chrome.storage.local.set({ [TRACE_KEY]: trimmed });
}

export async function clearTrace() {
  pending = [];
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  await chrome.storage.local.set({ [TRACE_KEY]: [] });
}

// helper object with a gentle API for callers that want to conditionally log
export const traceLog = Object.freeze({
  maybe(trace, params = ENGINE) {
    if (shouldWriteTrace(trace, params)) pushTrace(trace);
  },
  push: pushTrace,
  flush,
  clear: clearTrace,
});

// src/background/logger.js
// Lightweight, production-safe logging for MV3 service worker.
//
// Tech-debt prevention:
// - Ring buffer (max 2000) avoids unbounded storage growth.
// - Debounced flush batches writes to reduce storage I/O and SW wakeups.
// - Structured schema makes it easy to consume and evolve.
// - logLevel filtering at write time keeps noise low.
// - meta is sanitized to prevent huge/cyclic objects from being persisted.

export const LOG_KEY = "logs";
export const SETTINGS_KEY = "settings";

const MAX_LOGS = 2000;
const FLUSH_DEBOUNCE_MS = 800;

const LEVEL_ORDER = Object.freeze({ info: 0, warn: 1, error: 2 });

let pending = [];
let flushTimer = null;
let flushing = false;

// Cache logLevel to avoid reading storage on every log call.
let cachedLogLevel = "info";

async function loadLogLevel() {
  const data = await chrome.storage.local.get([SETTINGS_KEY]);
  const lv = data?.[SETTINGS_KEY]?.logLevel;
  cachedLogLevel = (lv === "info" || lv === "warn" || lv === "error") ? lv : "info";
}

chrome.runtime.onInstalled.addListener(() => {
  loadLogLevel().catch(() => {});
});
chrome.runtime.onStartup?.addListener(() => {
  loadLogLevel().catch(() => {});
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  const c = changes[SETTINGS_KEY];
  if (!c) return;
  const lv = c.newValue?.logLevel;
  if (lv === "info" || lv === "warn" || lv === "error") cachedLogLevel = lv;
});

function shouldLog(level) {
  const want = LEVEL_ORDER[cachedLogLevel] ?? 0;
  const got = LEVEL_ORDER[level] ?? 0;
  return got >= want;
}

function sanitizeMeta(meta) {
  if (!meta || typeof meta !== "object") return undefined;

  const MAX_KEYS = 20;
  const MAX_STRING = 500;
  const MAX_ARRAY = 20;
  const seen = new WeakSet();

  function copy(v, depth = 0) {
    if (v == null) return v;
    const t = typeof v;

    if (t === "string") return v.length > MAX_STRING ? v.slice(0, MAX_STRING) + "…" : v;
    if (t === "number" || t === "boolean") return v;
    if (t !== "object") return String(v);

    if (seen.has(v)) return "[Circular]";
    seen.add(v);

    if (depth > 2) return "[Truncated]";

    if (Array.isArray(v)) return v.slice(0, MAX_ARRAY).map(x => copy(x, depth + 1));

    const out = {};
    let n = 0;
    for (const [k, val] of Object.entries(v)) {
      out[k] = copy(val, depth + 1);
      n++;
      if (n >= MAX_KEYS) {
        out.__truncated__ = true;
        break;
      }
    }
    return out;
  }

  try {
    return copy(meta, 0);
  } catch {
    return { __meta_error__: true };
  }
}

function scheduleFlush() {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => flush().catch(() => {}), FLUSH_DEBOUNCE_MS);
}

async function flush() {
  if (flushing) return;
  if (pending.length === 0) return;

  flushing = true;
  let batch = pending;
  pending = [];

  try {
    const data = await chrome.storage.local.get([LOG_KEY]);
    const existing = data[LOG_KEY] || [];

    const merged = existing.concat(batch);
    const trimmed = merged.length > MAX_LOGS ? merged.slice(-MAX_LOGS) : merged;

    await chrome.storage.local.set({ [LOG_KEY]: trimmed });
  } catch (e) {
    // If write fails, restore batch to pending to avoid losing logs
    pending = batch.concat(pending);
  } finally {
    flushing = false;
  }
}

function write(level, type, msg, meta) {
  if (!shouldLog(level)) return;

  const entry = {
    ts: Date.now(),
    level,
    type: String(type || ""),
    msg: String(msg || "")
  };

  const m = sanitizeMeta(meta);
  if (m !== undefined) entry.meta = m;

  pending.push(entry);
  scheduleFlush();
}

export const logger = Object.freeze({
  info(type, msg, meta) { write("info", type, msg, meta); },
  warn(type, msg, meta) { write("warn", type, msg, meta); },
  error(type, msg, meta) { write("error", type, msg, meta); },
  flush
});

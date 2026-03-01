// src/engine/decision_controller.js
// Collapse-based continuous decision: each tab maintains S∈[0,1] with elastic enter/exit.
// Hard constraints always win. No restore implemented (discard only).

import { getOrInitDecision } from "./store.js";

function clamp(x, lo, hi) {
  return Math.max(lo, Math.min(hi, x));
}

function hostFromUrl(url) {
  try { return new URL(url).host || ""; } catch { return ""; }
}

function isSystemUrl(url) {
  if (!url) return true;
  return (
    url.startsWith("chrome:") ||
    url.startsWith("edge:") ||
    url.startsWith("about:") ||
    url.startsWith("chrome-extension:")
  );
}

/**
 * Compute evidence in [-1, +1], plus items for trace.
 * Hard constraints are represented by returning total = -1 with hard=true.
 */
export function computeEvidence(sig, now, params) {
  const items = [];

  // Hard constraints
  if (sig.pinned) return { total: -1, items: [{ name: "pinned", value: -1 }], hard: true };
  if (sig.audible && !sig.muted) return { total: -1, items: [{ name: "audible", value: -1 }], hard: true };
  if (sig.keepAliveUntil && sig.keepAliveUntil > now) {
    return { total: -1, items: [{ name: "keepAlive", value: -1 }], hard: true };
  }
  if (!sig.url || isSystemUrl(sig.url)) {
    return { total: -1, items: [{ name: "systemUrl", value: -1 }], hard: true };
  }

  // Soft signal: idle time mapped 0..1 => evidence [-1..+1]
  const lastActive = sig.lastActiveAt || sig.lastSeenAt || now;
  const idleMs = Math.max(0, now - lastActive);
  const x = clamp(idleMs / params.idleScaleMs, 0, 1);      // 0..1
  const eIdle = (x - 0.5) * 2;                             // -1..+1
  items.push({ name: "idle", value: Number(eIdle.toFixed(3)) });

  // total evidence (single soft channel now; extensible later)
  return { total: eIdle, items, hard: false };
}

/**
 * Update S and decide action.
 * Return DecisionTrace-like summary for trace logging.
 */
export function evaluateTab(sig, now, params) {
  const d = getOrInitDecision(sig.tabId);

  // Mode sync (no restore; this affects only trace + stability)
  d.mode = sig.discarded ? "DISCARDED" : "ACTIVE";

  const evidence = computeEvidence(sig, now, params);

  // Budget window: only matters inside elastic band (exit..enter)
  if (!d.pendingUntil || d.pendingUntil < now) {
    d.pendingUntil = now + params.decisionBudgetMs;
  }

  // S update
  const S_old = d.S;
  const S_new = clamp(
    S_old * (1 - params.leak) + evidence.total * params.gain,
    0,
    1
  );
  d.S = S_new;
  d.lastEvalAt = now;

  // If S falls below exit, clear budget window early (reduces “sticky indecision”)
  if (S_new < params.exit) d.pendingUntil = 0;

  // Cooldown after action (avoid thrash)
  const cooldownRemaining = Math.max(0, (d.lastActionAt + params.cooldownMs) - now);

  // Default: no action
  let action = "NONE";
  let actionReason = "";

  // Only discard if:
  // - not already discarded
  // - no hard constraint
  // - cooldown ended
  // - S crosses enter
  if (!sig.discarded && !evidence.hard && cooldownRemaining === 0 && S_new >= params.enter) {
    action = "DISCARD";
    actionReason = "S>=enter";
  }

  const trace = {
    ts: now,
    tabId: sig.tabId,
    host: hostFromUrl(sig.url),
    S: Number(S_new.toFixed(4)),
    enter: params.enter,
    exit: params.exit,
    evidenceTotal: Number(evidence.total.toFixed(4)),
    evidenceItems: evidence.items,
    // include activity for debugging
    lastActiveAt: sig.lastActiveAt || 0,
    inactiveMinutes: sig.lastActiveAt ? Number(((now - sig.lastActiveAt) / 60000).toFixed(1)) : null,
    budgetRemaining: Math.max(0, d.pendingUntil - now),
    cooldownRemaining,
    action,
    actionReason,
    hardBlocked: !!evidence.hard,
  };

  return { decision: d, trace };
}

// src/engine/action.js
// Action executor. Keep it tiny and testable.

import { telemetry } from "./telemetry.js";

function getHost(url) {
  try { return new URL(url).host || ""; } catch { return ""; }
}

export async function discardTab(tab) {
  const tabId = tab?.id;
  if (typeof tabId !== "number") return { ok: false, error: "no_tabId" };

  try {
    await chrome.tabs.discard(tabId);

    // Record discard for mistake detection (Step 3 mis-discard tracking)
    if (telemetry.markDiscard) {
      await telemetry.markDiscard(tabId, getHost(tab.url));
    }

    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
}

// src/engine/action.js
// Action executor. Keep it tiny and testable.

import { noteDiscard } from "./telemetry.js";

export async function discardTab(tabId) {
  await chrome.tabs.discard(tabId);
  // Only after success, mark discard time (prevents false mistakes)
  noteDiscard(tabId, Date.now());
  return true;
}

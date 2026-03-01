// background.js (service worker)
// Event-driven architecture:
// - Tab events update activity timestamps
// - An alarm runs a sweep periodically (MV3-friendly "event-based" timer)
// - User actions also trigger lightweight sweep (responsive feedback)

import { markActive, removeTab, pruneMissingTabs } from "./tabTracker.js";
import { runDiscardSweep, clearPending } from "./discardManager.js";
import { logger } from "./logger.js";
import { telemetry } from "../engine/telemetry.js";

const ALARM_NAME = "discardSweep";
const SWEEP_PERIOD_MINUTES = 1; 
// Intentionally 1 minute for stability. Event-driven responses handle interactive needs.

async function ensureAlarm() {
  const existing = await chrome.alarms.get(ALARM_NAME);
  if (existing) return;

  // Use a periodic alarm. In MV3, this is the most reliable way to run maintenance
  // without keeping the worker alive.
  await chrome.alarms.create(ALARM_NAME, { periodInMinutes: SWEEP_PERIOD_MINUTES });
}

// ✅ Unified bootstrap entry (NO top-level await)
async function bootstrap() {
  try {
    await ensureAlarm();
    await pruneMissingTabs();
    logger.info("BOOT", "Service worker bootstrap");
    await logger.flush();
  } catch (e) {
    // ✅ Critical: log bootstrap failure (otherwise system silently fails)
    console.error("[SW bootstrap failed]", e);
  }
}

// ✅ Call bootstrap without waiting (fire-and-forget)
bootstrap();

chrome.runtime.onInstalled.addListener(async () => {
  await ensureAlarm();
  await pruneMissingTabs();

  logger.info("BOOT", "Extension installed/updated");
  await logger.flush(); // ✅ 强制落盘，避免 SW 休眠丢失
});

chrome.runtime.onStartup.addListener(async () => {
  await ensureAlarm();

  logger.info("BOOT", "Browser startup");
  await logger.flush(); // ✅ 强制落盘，避免 SW 休眠丢失
});

// --- Activity tracking (heuristics) ---

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  await markActive(tabId);
  // also notify telemetry (discard -> activation detection)
  telemetry.onTabActivated(tabId).catch(() => {});
  
  // Event-driven sweep: user activated tab, check policy
  try {
    await runDiscardSweep({ reason: "TAB_ACTIVATED" }).catch(() => {});
  } finally {
    await logger.flush().catch(() => {});
  }
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  // Mark active on navigation completion or user-visible load.
  // We avoid marking active on every tiny update to reduce writes.
  if (changeInfo.status === "complete") {
    await markActive(tabId);
    // mis-discard evaluation point
    telemetry.tryCountMistake(tabId).catch(() => {});
    
    // Event-driven sweep: navigation completed
    try {
      await runDiscardSweep({ reason: "TAB_UPDATED" }).catch(() => {});
    } finally {
      await logger.flush().catch(() => {});
    }
  }

  // Some updates don't include status; URL change is meaningful activity.
  if (typeof changeInfo.url === "string" && changeInfo.url.length > 0) {
    await markActive(tabId);
  }
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  await removeTab(tabId);
  await clearPending(tabId); // ✅ 同时清理待丢弃列表中的该标签页
  
  // Event-driven sweep: tab removed
  try {
    await runDiscardSweep({ reason: "TAB_REMOVED" }).catch(() => {});
  } finally {
    await logger.flush().catch(() => {});
  }
});

// Optional: treat focusing a window as activity on its active tab.
chrome.windows.onFocusChanged.addListener(async (windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) return;
  const [activeTab] = await chrome.tabs.query({ windowId, active: true });
  if (activeTab?.id != null) {
    await markActive(activeTab.id);
    
    // Event-driven sweep: window focused
    try {
      await runDiscardSweep({ reason: "WIN_FOCUS" }).catch(() => {});
    } finally {
      await logger.flush().catch(() => {});
    }
  }
});

// --- Alarm triggers sweep ---

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== ALARM_NAME) return;
  
  try {
    await runDiscardSweep({ reason: "ALARM" }).catch(() => {});
  } finally {
    // Ensure logs are flushed after sweep completes (critical for MV3)
    await logger.flush().catch(() => {});
  }
});

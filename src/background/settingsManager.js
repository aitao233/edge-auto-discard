// settingsManager.js
// Centralizes all settings defaults + storage access.
// Keeps the rest of the codebase free of storage schema details.

const STORAGE_KEY = "settings";

export const DEFAULT_SETTINGS = Object.freeze({
  enabled: true,
  inactivityMinutes: 30,
  confirmBeforeDiscard: false, // "semi-confirmation" mode
  logLevel: "info", // ✅ 新增：日志级别（schema 固化，防止"丢失"）
  whitelist: [], // entries: { type: "host"|"url", value: string }
  adaptiveMode: "OFF", // "OFF" | "SAFE" (Step4 adaptive tuning)
  baseEnter: 0.8, // can be overridden by user if needed (falls back to config)

  // Telemetry learning state (EMA of recent mistakes)
  telemetry: {
    emaMistake: 0.02,
    lastUpdatedAt: 0
  }
});

export async function getSettings() {
  const data = await chrome.storage.local.get(STORAGE_KEY);
  return { ...DEFAULT_SETTINGS, ...(data[STORAGE_KEY] || {}) };
}

export async function setSettings(partial) {
  const current = await getSettings();
  const next = { ...current, ...partial };
  await chrome.storage.local.set({ [STORAGE_KEY]: next });
  return next;
}

export async function resetSettings() {
  await chrome.storage.local.set({ [STORAGE_KEY]: { ...DEFAULT_SETTINGS } });
  return { ...DEFAULT_SETTINGS };
}

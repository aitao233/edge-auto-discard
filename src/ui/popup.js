const enabledEl = document.getElementById("enabled");
const confirmEl = document.getElementById("confirmBeforeDiscard");
const pendingListEl = document.getElementById("pendingList");
const pendingEmptyEl = document.getElementById("pendingEmpty");
const openOptionsEl = document.getElementById("openOptions");
const addWhitelistHostEl = document.getElementById("addWhitelistHost");

const SETTINGS_KEY = "settings";
const DEFAULT_SETTINGS = {
  enabled: true,
  inactivityMinutes: 30,
  confirmBeforeDiscard: false,
  whitelist: []
};

async function getSettings() {
  const data = await chrome.storage.local.get(SETTINGS_KEY);
  return { ...DEFAULT_SETTINGS, ...(data[SETTINGS_KEY] || {}) };
}

async function setSettings(partial) {
  const current = await getSettings();
  const next = { ...current, ...partial };
  await chrome.storage.local.set({ [SETTINGS_KEY]: next });
  return next;
}

async function getPending() {
  const data = await chrome.storage.local.get("pendingDiscards");
  return data["pendingDiscards"] || {};
}

async function renderPending() {
  const pending = await getPending();
  const entries = Object.entries(pending);

  pendingListEl.innerHTML = "";

  if (entries.length === 0) {
    pendingEmptyEl.style.display = "block";
    return;
  }

  pendingEmptyEl.style.display = "none";

  for (const [tabIdStr, info] of entries) {
    const tabId = Number(tabIdStr);
    let tab;
    try {
      tab = await chrome.tabs.get(tabId);
    } catch {
      // Tab no longer exists; cleanup.
      await clearPending(tabId);
      continue;
    }

    const li = document.createElement("li");
    li.innerHTML = `
      <div class="itemTitle">${escapeHtml(tab.title || tab.url || "Tab")}</div>
      <div class="itemMeta">${escapeHtml(info.reason || "Inactive")}</div>
      <div class="itemActions">
        <button data-act="discard" data-id="${tabId}">Discard</button>
        <button data-act="keep" data-id="${tabId}">Keep</button>
      </div>
    `;
    pendingListEl.appendChild(li);
  }
}

async function clearPending(tabId) {
  const pending = await getPending();
  delete pending[String(tabId)];
  await chrome.storage.local.set({ pendingDiscards: pending });
}

async function discardNow(tabId) {
  await clearPending(tabId);
  try {
    await chrome.tabs.discard(tabId);
  } catch {
    // ignore
  }
}

function escapeHtml(s) {
  return String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

async function init() {
  const settings = await getSettings();
  enabledEl.checked = !!settings.enabled;
  confirmEl.checked = !!settings.confirmBeforeDiscard;

  enabledEl.addEventListener("change", async () => {
    await setSettings({ enabled: enabledEl.checked });
  });

  confirmEl.addEventListener("change", async () => {
    await setSettings({ confirmBeforeDiscard: confirmEl.checked });
  });

  openOptionsEl.addEventListener("click", async () => {
    await chrome.runtime.openOptionsPage();
  });

  pendingListEl.addEventListener("click", async (e) => {
    const btn = e.target.closest("button");
    if (!btn) return;

    const tabId = Number(btn.dataset.id);
    if (!Number.isFinite(tabId)) return;

    if (btn.dataset.act === "discard") {
      await discardNow(tabId);
    } else if (btn.dataset.act === "keep") {
      await clearPending(tabId);
    }
    await renderPending();
  });

  addWhitelistHostEl.addEventListener("click", async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.url) return;

    let host;
    try { host = new URL(tab.url).hostname; } catch { return; }

    const s = await getSettings();
    const exists = s.whitelist.some(w => w.type === "host" && w.value === host);
    if (!exists) {
      s.whitelist.push({ type: "host", value: host });
      await setSettings({ whitelist: s.whitelist });
    }
  });

  await renderPending();
}

init();

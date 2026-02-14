const SETTINGS_KEY = "settings";
const DEFAULT_SETTINGS = {
  enabled: true,
  inactivityMinutes: 30,
  confirmBeforeDiscard: false,
  whitelist: []
};

const enabledEl = document.getElementById("enabled");
const inactivityEl = document.getElementById("inactivityMinutes");
const confirmEl = document.getElementById("confirmBeforeDiscard");
const wlTypeEl = document.getElementById("wlType");
const wlValueEl = document.getElementById("wlValue");
const wlAddBtnEl = document.getElementById("wlAddBtn");
const wlListEl = document.getElementById("whitelistList");
const resetBtnEl = document.getElementById("resetBtn");
const statusEl = document.getElementById("status");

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

function setStatus(msg) {
  statusEl.textContent = msg;
  setTimeout(() => (statusEl.textContent = ""), 1200);
}

function escapeHtml(s) {
  return String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

async function renderWhitelist(settings) {
  wlListEl.innerHTML = "";

  for (let i = 0; i < settings.whitelist.length; i++) {
    const entry = settings.whitelist[i];
    const li = document.createElement("li");
    li.innerHTML = `
      <span>${escapeHtml(entry.type)}: ${escapeHtml(entry.value)}</span>
      <button data-index="${i}">Remove</button>
    `;
    wlListEl.appendChild(li);
  }
}

async function init() {
  let settings = await getSettings();

  enabledEl.checked = !!settings.enabled;
  inactivityEl.value = String(settings.inactivityMinutes);
  confirmEl.checked = !!settings.confirmBeforeDiscard;

  await renderWhitelist(settings);

  enabledEl.addEventListener("change", async () => {
    settings = await setSettings({ enabled: enabledEl.checked });
    setStatus("Saved");
  });

  inactivityEl.addEventListener("change", async () => {
    const v = Math.max(1, Math.min(1440, Number(inactivityEl.value || 30)));
    inactivityEl.value = String(v);
    settings = await setSettings({ inactivityMinutes: v });
    setStatus("Saved");
  });

  confirmEl.addEventListener("change", async () => {
    settings = await setSettings({ confirmBeforeDiscard: confirmEl.checked });
    setStatus("Saved");
  });

  wlAddBtnEl.addEventListener("click", async () => {
    const type = wlTypeEl.value;
    const value = wlValueEl.value.trim();
    if (!value) return;

    const exists = settings.whitelist.some(w => w.type === type && w.value === value);
    if (!exists) {
      settings.whitelist.push({ type, value });
      settings = await setSettings({ whitelist: settings.whitelist });
      await renderWhitelist(settings);
      wlValueEl.value = "";
      setStatus("Added");
    }
  });

  wlListEl.addEventListener("click", async (e) => {
    const btn = e.target.closest("button");
    if (!btn) return;
    const index = Number(btn.dataset.index);
    if (!Number.isFinite(index)) return;

    settings.whitelist.splice(index, 1);
    settings = await setSettings({ whitelist: settings.whitelist });
    await renderWhitelist(settings);
    setStatus("Removed");
  });

  resetBtnEl.addEventListener("click", async () => {
    await chrome.storage.local.set({ [SETTINGS_KEY]: { ...DEFAULT_SETTINGS } });
    settings = await getSettings();
    enabledEl.checked = !!settings.enabled;
    inactivityEl.value = String(settings.inactivityMinutes);
    confirmEl.checked = !!settings.confirmBeforeDiscard;
    await renderWhitelist(settings);
    setStatus("Reset");
  });
}

init();

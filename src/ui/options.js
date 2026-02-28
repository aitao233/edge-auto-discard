const SETTINGS_KEY = "settings";
const DEFAULT_SETTINGS = {
  enabled: true,
  inactivityMinutes: 30,
  confirmBeforeDiscard: false,
  logLevel: "info",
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

// ===== Logs + Trace viewer (drop-in, minimal coupling) =====
const LOG_KEY = "logs";
const TRACE_KEY = "trace";

const MAX_VISIBLE_LOGS = 200;
const TRACE_VISIBLE = 50;
const UI_DEBOUNCE_MS = 300;

const SUMMARY_TYPES = [
  "POLICY_RUN",
  "DISCARD_ATTEMPT",
  "DISCARD_OK",
  "DISCARD_FAIL",
  "SKIP_WHITELIST",
  "SKIP_AUDIBLE",
  "SKIP_COOLDOWN",
  "BOOT"
];

const summaryEl = document.getElementById("summary");
const logsEl = document.getElementById("logs");
const refreshBtn = document.getElementById("refreshBtn");
const exportBtn = document.getElementById("exportBtn");
const clearBtn = document.getElementById("clearBtn");
const logLevelEl = document.getElementById("logLevel");
const emaEl = document.getElementById("emaMistake");
const resetLearningBtn = document.getElementById("resetLearningBtn");

let renderedCount = 0;
let lastRenderedTs = 0;
let refreshTimer = null;
let traceRefreshTimer = null;

function debounce(fn, ms) {
  return (...args) => {
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => fn(...args), ms);
  };
}

function aggregateSummaryLast24h(logs) {
  const now = Date.now();
  const dayAgo = now - 24 * 60 * 60 * 1000;

  const counts = Object.fromEntries(SUMMARY_TYPES.map(t => [t, 0]));

  // single-pass over full log array; predictable cost (<=2000 due to ring buffer)
  for (let i = 0; i < logs.length; i++) {
    const l = logs[i];
    const ts = l?.ts || 0;
    if (ts < dayAgo) continue;
    const type = l?.type;
    if (type && (type in counts)) counts[type]++;
  }

  return counts;
}

function renderSummary(logs) {
  if (!summaryEl) return;
  const counts = aggregateSummaryLast24h(logs);

  summaryEl.textContent = "";
  const frag = document.createDocumentFragment();

  for (const k of SUMMARY_TYPES) {
    const kpi = document.createElement("div");
    kpi.className = "kpi";

    const v = document.createElement("div");
    v.className = "v";
    v.textContent = String(counts[k]);

    const kk = document.createElement("div");
    kk.className = "k";
    kk.textContent = k;

    kpi.appendChild(v);
    kpi.appendChild(kk);
    frag.appendChild(kpi);
  }

  summaryEl.appendChild(frag);
}

function formatTs(ts) {
  // Only called for visible rows (<=200)
  return new Date(ts || Date.now()).toLocaleString();
}

function renderLogRow(l) {
  const row = document.createElement("div");
  row.className = "log";

  const header = document.createElement("div");
  header.className = "t";

  const time = document.createElement("span");
  time.textContent = formatTs(l.ts);

  const badge = document.createElement("span");
  const level = l.level || "info";
  badge.className = level === "error" ? "bad" : (level === "warn" ? "warn" : "good");
  badge.textContent = `${level}:${l.type || ""}`;

  header.appendChild(time);
  header.appendChild(document.createTextNode(" "));
  header.appendChild(badge);

  const msg = document.createElement("div");
  msg.className = "m";

  const msgText = document.createElement("span");
  msgText.textContent = l.msg || "";
  msg.appendChild(msgText);

  if (l.meta && typeof l.meta === "object") {
    const metaSpan = document.createElement("span");
    metaSpan.className = "meta";
    let metaStr = "";
    try {
      metaStr = JSON.stringify(l.meta);
      if (metaStr.length > 400) metaStr = metaStr.slice(0, 400) + "…";
    } catch {
      metaStr = "[meta]";
    }
    metaSpan.textContent = metaStr;
    msg.appendChild(metaSpan);
  }

  row.appendChild(header);
  row.appendChild(msg);
  return row;
}

function clearRenderedList() {
  if (!logsEl) return;
  logsEl.textContent = "";
  renderedCount = 0;
  lastRenderedTs = 0;
}

function appendVisibleRows(visibleLogs) {
  if (!logsEl) return;
  const frag = document.createDocumentFragment();
  for (const l of visibleLogs) frag.appendChild(renderLogRow(l));
  logsEl.appendChild(frag);

  while (logsEl.childNodes.length > MAX_VISIBLE_LOGS) {
    logsEl.removeChild(logsEl.firstChild);
  }
}

function applyLogs(nextLogs) {
  const logs = Array.isArray(nextLogs) ? nextLogs : [];

  renderSummary(logs);

  const visible = logs.slice(-MAX_VISIBLE_LOGS);

  // Incremental: if only new tail entries, append them.
  if (renderedCount > 0 && visible.length >= renderedCount) {
    const prevTailTs = lastRenderedTs;
    let start = 0;
    for (; start < visible.length; start++) {
      const ts = visible[start]?.ts || 0;
      if (ts > prevTailTs) break;
    }

    if (start < visible.length) {
      appendVisibleRows(visible.slice(start));
      renderedCount = Math.min(MAX_VISIBLE_LOGS, logsEl.childNodes.length);
      lastRenderedTs = (visible[visible.length - 1]?.ts || lastRenderedTs);
      return;
    }

    // No new entries.
    return;
  }

  // Bounded full render (<=200 rows)
  clearRenderedList();
  appendVisibleRows(visible);
  renderedCount = Math.min(MAX_VISIBLE_LOGS, visible.length);
  lastRenderedTs = (visible[visible.length - 1]?.ts || 0);
}

async function refreshLogsFromStorage() {
  const data = await chrome.storage.local.get([LOG_KEY, TRACE_KEY, SETTINGS_KEY]);
  applyLogs(data[LOG_KEY] || []);
  renderTrace(data[TRACE_KEY] || []);

  if (logLevelEl) {
    const lv = data?.[SETTINGS_KEY]?.logLevel || "info";
    logLevelEl.value = (lv === "info" || lv === "warn" || lv === "error") ? lv : "info";
  }

  if (emaEl) {
    const ema = data?.[SETTINGS_KEY]?.telemetry?.emaMistake;
    emaEl.textContent = (typeof ema === "number") ? String(ema) : "-";
  }
}

// Render trace list (bounded recent)
const traceEl = document.getElementById("trace");

function renderTrace(traces) {
  if (!traceEl) return;
  const recent = Array.isArray(traces) ? traces.slice(-TRACE_VISIBLE).reverse() : [];
  traceEl.textContent = "";

  const frag = document.createDocumentFragment();
  for (const t of recent) {
    const row = document.createElement("div");
    row.className = "log"; // 复用你现有 log 样式

    const header = document.createElement("div");
    header.className = "t";
    header.textContent = `${new Date(t.ts || Date.now()).toLocaleString()}  tabId=${t.tabId}  ${t.host || ""}`;

    const body = document.createElement("div");
    body.className = "m";
    body.textContent =
      `S=${t.S} enter=${t.enter} ev=${t.evidenceTotal} ` +
      `budget=${Math.floor((t.budgetRemaining || 0)/1000)}s ` +
      `cooldown=${Math.floor((t.cooldownRemaining || 0)/1000)}s ` +
      `action=${t.action}${t.actionReason ? `(${t.actionReason})` : ""}`;

    row.appendChild(header);
    row.appendChild(body);
    frag.appendChild(row);
  }
  traceEl.appendChild(frag);
}

async function exportLogs() {
  const data = await chrome.storage.local.get([LOG_KEY]);
  const logs = data[LOG_KEY] || [];
  const payload = logs.slice(-200);
  await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
  alert("Copied last 200 logs to clipboard.");
}

async function clearLogs() {
  await chrome.storage.local.set({ [LOG_KEY]: [] });
  applyLogs([]);
}

async function onLogLevelChange() {
  if (!logLevelEl) return;
  const lv = logLevelEl.value;
  if (lv !== "info" && lv !== "warn" && lv !== "error") return;

  const data = await chrome.storage.local.get([SETTINGS_KEY]);
  const current = data[SETTINGS_KEY] || {};
  // Merge write: prevents clobbering enabled/inactivity/whitelist fields.
  await chrome.storage.local.set({ [SETTINGS_KEY]: { ...current, logLevel: lv } });
}

// Debounced UI update on logs changes.
const debouncedApply = debounce((logs) => applyLogs(logs), UI_DEBOUNCE_MS);

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;

  if (changes[LOG_KEY]) {
    debouncedApply(changes[LOG_KEY].newValue || []);
  }

  if (changes[TRACE_KEY]) {
    const next = changes[TRACE_KEY].newValue || [];
    if (traceRefreshTimer) clearTimeout(traceRefreshTimer);
    traceRefreshTimer = setTimeout(() => renderTrace(next), UI_DEBOUNCE_MS);
  }
});

// Wire up (if these elements exist)
refreshBtn?.addEventListener("click", refreshLogsFromStorage);
exportBtn?.addEventListener("click", exportLogs);
clearBtn?.addEventListener("click", clearLogs);
logLevelEl?.addEventListener("change", onLogLevelChange);

resetLearningBtn?.addEventListener("click", async () => {
  const data = await chrome.storage.local.get([SETTINGS_KEY]);
  const s = data[SETTINGS_KEY] || {};
  await chrome.storage.local.set({
    [SETTINGS_KEY]: {
      ...s,
      telemetry: { ...(s.telemetry || {}), emaMistake: 0.02, lastUpdatedAt: Date.now() }
    }
  });
  await refreshLogsFromStorage();
});

// Initial load
refreshLogsFromStorage().catch(() => {});
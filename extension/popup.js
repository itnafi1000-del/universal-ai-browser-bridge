const api = typeof globalThis.browser !== "undefined" ? globalThis.browser : globalThis.chrome;

const statusBadge = document.getElementById("statusBadge");
const statusText = document.getElementById("statusText");
const agentsList = document.getElementById("agentsList");

const powerCard = document.getElementById("powerCard");
const powerTag = document.getElementById("powerTag");
const powerSub = document.getElementById("powerSub");

const fullAccessCard = document.getElementById("fullAccessCard");
const accessCount = document.getElementById("accessCount");
const accessSub = document.getElementById("accessSub");

const bankGuardCard = document.getElementById("bankGuardCard");
const bankTag = document.getElementById("bankTag");
const bankSub = document.getElementById("bankSub");

const blockBankingToggle = document.getElementById("blockBankingToggle");
const maskSensitiveToggle = document.getElementById("maskSensitiveToggle");
const highlightActionsToggle = document.getElementById("highlightActionsToggle");
const allowMessagingToggle = document.getElementById("allowMessagingToggle");
const domainModeSelect = document.getElementById("domainModeSelect");
const domainsLabel = document.getElementById("domainsLabel");
const domainsTextarea = document.getElementById("domainsTextarea");
const portInput = document.getElementById("portInput");
const tokenInput = document.getElementById("tokenInput");
const savePrivacyBtn = document.getElementById("savePrivacyBtn");
const reconnectBtn = document.getElementById("reconnectBtn");
const clearLogBtn = document.getElementById("clearLogBtn");
const logList = document.getElementById("logList");
const cmdCount = document.getElementById("cmdCount");
const portDisplay = document.getElementById("portDisplay");

const PERM_KEYS = ["read", "screenshot", "mouse", "keyboard", "files", "navigate", "debug", "script"];
const permButtons = new Map();
document.querySelectorAll(".citem[data-perm]").forEach((btn) => {
  permButtons.set(btn.dataset.perm, btn);
});

let isEditingText = false;
let latestConfig = null;
let lastRenderSignature = "";

// Segmented Tab Switching
document.querySelectorAll(".seg-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".seg-btn").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    document.getElementById(`tab-${btn.dataset.tab}`).classList.add("active");
  });
});

[domainsTextarea, portInput, tokenInput].forEach((el) => {
  el.addEventListener("focus", () => (isEditingText = true));
  el.addEventListener("blur", () => (isEditingText = false));
});

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function sendMsg(payload, cb) {
  try {
    const maybePromise = api.runtime.sendMessage(payload);
    if (maybePromise && typeof maybePromise.then === "function") {
      maybePromise.then((resp) => cb && cb(resp)).catch(() => {});
      return;
    }
  } catch {}
  api.runtime.sendMessage(payload, (resp) => cb && cb(resp));
}

function updateDomainFieldUI(mode, cfg) {
  if (mode === "allowlist") {
    domainsLabel.textContent = "ALLOWED DOMAINS (ONLY THESE SITES)";
    domainsTextarea.placeholder = "localhost\ngithub.com\nnotion.so";
    if (!isEditingText && cfg) domainsTextarea.value = (cfg.allowedDomains || []).join("\n");
  } else {
    domainsLabel.textContent = "BLOCKED DOMAINS (ONE PER LINE)";
    domainsTextarea.placeholder = "mybank.com\nmail.google.com";
    if (!isEditingText && cfg) domainsTextarea.value = (cfg.blockedDomains || []).join("\n");
  }
}

function renderState(data) {
  // Skip redundant DOM rebuilds when nothing changed (prevents flickering & scroll jumps)
  const sig = JSON.stringify({
    s: data.state,
    w: data.isWorking,
    ca: data.currentAction,
    a: data.connectedAgents,
    c: data.config,
    l: data.activityLog,
  });
  if (sig === lastRenderSignature) return;
  lastRenderSignature = sig;

  const state = data.isWorking ? "working" : data.state || "disconnected";
  statusBadge.className = `status-pill ${state}`;
  statusText.textContent =
    state === "working"
      ? `WORKING`
      : state === "connected"
        ? "READY"
        : state === "paused"
          ? "PAUSED"
          : state === "connecting"
            ? "SYNCING"
            : "OFFLINE";
  statusBadge.title =
    state === "working" && data.currentAction
      ? `AI is running: ${data.currentAction}`
      : "Click to reconnect";

  const agents = data.connectedAgents || [];
  agentsList.innerHTML =
    agents.length === 0
      ? '<span class="agent-pill empty">No agent connected</span>'
      : agents.map((a) => `<span class="agent-pill">${escapeHtml(a)}</span>`).join("");

  const cfg = data.config || {};
  latestConfig = cfg;
  const perms = cfg.permissions || {};
  const priv = cfg.privacy || {};

  // Power card
  const isEnabled = Boolean(cfg.enabled);
  powerCard.classList.toggle("active", isEnabled);
  powerTag.textContent = isEnabled ? "ON" : "OFF";
  powerSub.textContent = isEnabled ? "Active" : "Paused";

  // Capabilities 4x2 grid + Full Access card
  let enabledCount = 0;
  for (const key of PERM_KEYS) {
    const on = Boolean(perms[key]);
    if (on) enabledCount++;
    const btn = permButtons.get(key);
    if (btn) {
      btn.classList.toggle("active", on);
      const stateEl = btn.querySelector(".cstate");
      if (stateEl) stateEl.textContent = on ? "Active" : "Off";
    }
  }

  const allOn = enabledCount === PERM_KEYS.length;
  fullAccessCard.classList.toggle("active", allOn);
  accessCount.textContent = `${enabledCount}/${PERM_KEYS.length}`;
  accessSub.textContent = allOn ? "Full Access" : enabledCount === 0 ? "Locked" : "Custom";

  // Bank Guard quick card
  const bankOn = Boolean(priv.blockBankingSites);
  bankGuardCard.classList.toggle("active", bankOn);
  bankTag.textContent = bankOn ? "ON" : "OFF";
  bankSub.textContent = bankOn ? "Protected" : "Unrestricted";

  // Privacy switches
  blockBankingToggle.checked = bankOn;
  maskSensitiveToggle.checked = Boolean(priv.maskSensitiveData);
  highlightActionsToggle.checked = Boolean(priv.highlightActions);
  allowMessagingToggle.checked = priv.allowMessagingApps !== false;

  const mode = priv.domainMode === "allowlist" ? "allowlist" : "blocklist";
  const port = cfg.port || 18923;
  portDisplay.textContent = `:${port}`;
  if (!isEditingText) {
    domainModeSelect.value = mode;
    portInput.value = port;
    tokenInput.value = cfg.token || "";
  }
  updateDomainFieldUI(domainModeSelect.value, cfg);

  // Activity log
  const logs = data.activityLog || [];
  cmdCount.textContent = String(logs.length);
  logList.innerHTML = "";
  if (logs.length === 0) {
    logList.innerHTML = '<li class="empty">No commands executed yet.</li>';
  } else {
    for (const item of logs) {
      const li = document.createElement("li");
      if (!item.ok) li.classList.add("err");
      li.innerHTML = `
        <div class="log-top">
          <span class="log-agent">${escapeHtml(item.agent || "Agent")}</span>
          <span class="log-time">${escapeHtml(item.ts)}</span>
        </div>
        <div><strong>${escapeHtml(item.action)}</strong>${item.detail ? ` — ${escapeHtml(item.detail)}` : ""}</div>
      `;
      logList.appendChild(li);
    }
  }
}

function load() {
  sendMsg({ type: "get_state" }, (resp) => {
    if (resp) renderState(resp);
  });
}

function updateConfig(patch) {
  sendMsg({ type: "update_config", ...patch }, () => setTimeout(load, 180));
}

// Quick Cards interactions
powerCard.addEventListener("click", () => {
  if (!latestConfig) return;
  updateConfig({ enabled: !latestConfig.enabled });
});

fullAccessCard.addEventListener("click", () => {
  if (!latestConfig) return;
  const perms = latestConfig.permissions || {};
  const allOn = PERM_KEYS.every((k) => Boolean(perms[k]));
  const nextPerms = {};
  for (const k of PERM_KEYS) nextPerms[k] = !allOn;
  updateConfig({ permissions: nextPerms });
});

bankGuardCard.addEventListener("click", () => {
  if (!latestConfig) return;
  const next = !latestConfig.privacy?.blockBankingSites;
  updateConfig({ privacy: { blockBankingSites: next } });
});

// 8 Circular Capability Buttons
permButtons.forEach((btn, key) => {
  btn.addEventListener("click", () => {
    if (!latestConfig) return;
    const cur = Boolean(latestConfig.permissions?.[key]);
    updateConfig({ permissions: { [key]: !cur } });
  });
});

// Status pill acts as quick reconnect
statusBadge.addEventListener("click", () => {
  sendMsg({ type: "reconnect" }, () => setTimeout(load, 400));
});

// Privacy switches
blockBankingToggle.addEventListener("change", () => {
  updateConfig({ privacy: { blockBankingSites: blockBankingToggle.checked } });
});
maskSensitiveToggle.addEventListener("change", () => {
  updateConfig({ privacy: { maskSensitiveData: maskSensitiveToggle.checked } });
});
highlightActionsToggle.addEventListener("change", () => {
  updateConfig({ privacy: { highlightActions: highlightActionsToggle.checked } });
});
allowMessagingToggle.addEventListener("change", () => {
  updateConfig({ privacy: { allowMessagingApps: allowMessagingToggle.checked } });
});
domainModeSelect.addEventListener("change", () => {
  isEditingText = false;
  updateDomainFieldUI(domainModeSelect.value, latestConfig);
  updateConfig({ privacy: { domainMode: domainModeSelect.value } });
});

savePrivacyBtn.addEventListener("click", () => {
  isEditingText = false;
  const mode = domainModeSelect.value === "allowlist" ? "allowlist" : "blocklist";
  const domains = domainsTextarea.value
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const patch = {
    port: Number(portInput.value) || 18923,
    token: tokenInput.value.trim(),
    privacy: { domainMode: mode },
  };
  if (mode === "allowlist") patch.allowedDomains = domains;
  else patch.blockedDomains = domains;

  updateConfig(patch);
  savePrivacyBtn.textContent = "Saved";
  setTimeout(() => (savePrivacyBtn.textContent = "Save Settings"), 1200);
});

reconnectBtn.addEventListener("click", () => {
  sendMsg({ type: "reconnect" }, () => setTimeout(load, 400));
});

clearLogBtn.addEventListener("click", () => {
  sendMsg({ type: "clear_log" }, load);
});

load();
setInterval(load, 2000);

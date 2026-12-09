const api = typeof globalThis.browser !== "undefined" ? globalThis.browser : globalThis.chrome;

const statusBadge = document.getElementById("statusBadge");
const agentsList = document.getElementById("agentsList");
const enabledToggle = document.getElementById("enabledToggle");
const fullAccessToggle = document.getElementById("fullAccessToggle");

const permRead = document.getElementById("permRead");
const permScreenshot = document.getElementById("permScreenshot");
const permMouse = document.getElementById("permMouse");
const permKeyboard = document.getElementById("permKeyboard");
const permFiles = document.getElementById("permFiles");
const permNavigate = document.getElementById("permNavigate");
const permDebug = document.getElementById("permDebug");
const permScript = document.getElementById("permScript");

const blockBankingToggle = document.getElementById("blockBankingToggle");
const maskSensitiveToggle = document.getElementById("maskSensitiveToggle");
const highlightActionsToggle = document.getElementById("highlightActionsToggle");
const domainModeSelect = document.getElementById("domainModeSelect");
const domainsLabel = document.getElementById("domainsLabel");
const domainsTextarea = document.getElementById("domainsTextarea");
const portInput = document.getElementById("portInput");
const tokenInput = document.getElementById("tokenInput");
const savePrivacyBtn = document.getElementById("savePrivacyBtn");
const reconnectBtn = document.getElementById("reconnectBtn");
const clearLogBtn = document.getElementById("clearLogBtn");
const logList = document.getElementById("logList");

let isEditingText = false;
let latestConfig = null;

document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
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
    domainsLabel.innerHTML = 'Allowed Domains <span class="hint-inline">(ONLY these sites allowed)</span>';
    domainsTextarea.placeholder = "localhost\ngithub.com\nnotion.so";
    if (!isEditingText && cfg) domainsTextarea.value = (cfg.allowedDomains || []).join("\n");
  } else {
    domainsLabel.innerHTML = 'Blocked Domains <span class="hint-inline">(one per line)</span>';
    domainsTextarea.placeholder = "mybank.com\nmail.google.com";
    if (!isEditingText && cfg) domainsTextarea.value = (cfg.blockedDomains || []).join("\n");
  }
}

function renderState(data) {
  const state = data.state || "disconnected";
  statusBadge.className = `badge ${state}`;
  statusBadge.textContent =
    state === "connected" ? "Connected" : state === "paused" ? "Paused" : state === "connecting" ? "Connecting" : "Offline";

  const agents = data.connectedAgents || [];
  agentsList.innerHTML =
    agents.length === 0
      ? '<span class="chip muted">None</span>'
      : agents.map((a) => `<span class="chip">${escapeHtml(a)}</span>`).join("");

  const cfg = data.config || {};
  latestConfig = cfg;
  const perms = cfg.permissions || {};
  const priv = cfg.privacy || {};

  enabledToggle.checked = Boolean(cfg.enabled);
  permRead.checked = Boolean(perms.read);
  permScreenshot.checked = Boolean(perms.screenshot);
  permMouse.checked = Boolean(perms.mouse);
  permKeyboard.checked = Boolean(perms.keyboard);
  permFiles.checked = Boolean(perms.files);
  permNavigate.checked = Boolean(perms.navigate);
  permDebug.checked = Boolean(perms.debug);
  permScript.checked = Boolean(perms.script);

  fullAccessToggle.checked =
    Boolean(perms.read) &&
    Boolean(perms.screenshot) &&
    Boolean(perms.mouse) &&
    Boolean(perms.keyboard) &&
    Boolean(perms.files) &&
    Boolean(perms.navigate) &&
    Boolean(perms.debug) &&
    Boolean(perms.script);

  blockBankingToggle.checked = Boolean(priv.blockBankingSites);
  maskSensitiveToggle.checked = Boolean(priv.maskSensitiveData);
  highlightActionsToggle.checked = Boolean(priv.highlightActions);

  const mode = priv.domainMode === "allowlist" ? "allowlist" : "blocklist";
  if (!isEditingText) {
    domainModeSelect.value = mode;
    portInput.value = cfg.port || 18923;
    tokenInput.value = cfg.token || "";
  }
  updateDomainFieldUI(domainModeSelect.value, cfg);

  const logs = data.activityLog || [];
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

function pushConfig(includeTextFields = false) {
  const mode = domainModeSelect.value === "allowlist" ? "allowlist" : "blocklist";
  const payload = {
    type: "update_config",
    enabled: enabledToggle.checked,
    permissions: {
      read: permRead.checked,
      screenshot: permScreenshot.checked,
      mouse: permMouse.checked,
      keyboard: permKeyboard.checked,
      files: permFiles.checked,
      navigate: permNavigate.checked,
      debug: permDebug.checked,
      script: permScript.checked,
    },
    privacy: {
      blockBankingSites: blockBankingToggle.checked,
      maskSensitiveData: maskSensitiveToggle.checked,
      highlightActions: highlightActionsToggle.checked,
      domainMode: mode,
    },
  };

  if (includeTextFields) {
    const domains = domainsTextarea.value
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    payload.port = Number(portInput.value) || 18923;
    payload.token = tokenInput.value.trim();
    if (mode === "allowlist") payload.allowedDomains = domains;
    else payload.blockedDomains = domains;
  }

  sendMsg(payload, () => setTimeout(load, 250));
}

enabledToggle.addEventListener("change", () => pushConfig(false));

fullAccessToggle.addEventListener("change", () => {
  const on = fullAccessToggle.checked;
  [permRead, permScreenshot, permMouse, permKeyboard, permFiles, permNavigate, permDebug, permScript].forEach(
    (el) => (el.checked = on)
  );
  pushConfig(false);
});

[
  permRead,
  permScreenshot,
  permMouse,
  permKeyboard,
  permFiles,
  permNavigate,
  permDebug,
  permScript,
  blockBankingToggle,
  maskSensitiveToggle,
  highlightActionsToggle,
].forEach((el) => el.addEventListener("change", () => pushConfig(false)));

domainModeSelect.addEventListener("change", () => {
  isEditingText = false;
  updateDomainFieldUI(domainModeSelect.value, latestConfig);
  pushConfig(false);
});

savePrivacyBtn.addEventListener("click", () => {
  isEditingText = false;
  pushConfig(true);
  savePrivacyBtn.textContent = "Saved!";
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

const api = typeof globalThis.browser !== "undefined" ? globalThis.browser : globalThis.chrome;
const statusBadge = document.getElementById("statusBadge");
const agentsList = document.getElementById("agentsList");
const enabledToggle = document.getElementById("enabledToggle");
const fullAccessToggle = document.getElementById("fullAccessToggle");

const permRead = document.getElementById("permRead");
const permScreenshot = document.getElementById("permScreenshot");
const permInteract = document.getElementById("permInteract");
const permNavigate = document.getElementById("permNavigate");
const permScript = document.getElementById("permScript");

const blockBankingToggle = document.getElementById("blockBankingToggle");
const maskSensitiveToggle = document.getElementById("maskSensitiveToggle");
const blockedDomainsEl = document.getElementById("blockedDomains");
const portInput = document.getElementById("portInput");
const savePrivacyBtn = document.getElementById("savePrivacyBtn");
const reconnectBtn = document.getElementById("reconnectBtn");
const clearLogBtn = document.getElementById("clearLogBtn");
const logList = document.getElementById("logList");

let isEditingText = false;

// Tab switching
document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    document.getElementById(`tab-${btn.dataset.tab}`).classList.add("active");
  });
});

blockedDomainsEl.addEventListener("focus", () => (isEditingText = true));
blockedDomainsEl.addEventListener("blur", () => (isEditingText = false));
portInput.addEventListener("focus", () => (isEditingText = true));
portInput.addEventListener("blur", () => (isEditingText = false));

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function renderState(data) {
  const state = data.state || "disconnected";
  statusBadge.className = `badge ${state}`;
  statusBadge.textContent =
    state === "connected" ? "Connected" : state === "paused" ? "Paused" : state === "connecting" ? "Connecting" : "Offline";

  const agents = data.connectedAgents || [];
  if (agents.length === 0) {
    agentsList.innerHTML = '<span class="chip muted">None</span>';
  } else {
    agentsList.innerHTML = agents
      .map((a) => `<span class="chip">${escapeHtml(a)}</span>`)
      .join("");
  }

  const cfg = data.config || {};
  const perms = cfg.permissions || {};
  const priv = cfg.privacy || {};

  enabledToggle.checked = Boolean(cfg.enabled);
  permRead.checked = Boolean(perms.read);
  permScreenshot.checked = Boolean(perms.screenshot);
  permInteract.checked = Boolean(perms.interact);
  permNavigate.checked = Boolean(perms.navigate);
  permScript.checked = Boolean(perms.script);

  fullAccessToggle.checked =
    Boolean(perms.read) &&
    Boolean(perms.screenshot) &&
    Boolean(perms.interact) &&
    Boolean(perms.navigate) &&
    Boolean(perms.script);

  blockBankingToggle.checked = Boolean(priv.blockBankingSites);
  maskSensitiveToggle.checked = Boolean(priv.maskSensitiveData);

  if (!isEditingText) {
    portInput.value = cfg.port || 18923;
    blockedDomainsEl.value = (cfg.blockedDomains || []).join("\n");
  }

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

function load() {
  sendMsg({ type: "get_state" }, (resp) => {
    if (resp) renderState(resp);
  });
}

function pushConfig(partial = {}) {
  const domains = blockedDomainsEl.value
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  const payload = {
    type: "update_config",
    enabled: enabledToggle.checked,
    port: Number(portInput.value) || 18923,
    permissions: {
      read: permRead.checked,
      screenshot: permScreenshot.checked,
      interact: permInteract.checked,
      navigate: permNavigate.checked,
      script: permScript.checked,
    },
    privacy: {
      blockBankingSites: blockBankingToggle.checked,
      maskSensitiveData: maskSensitiveToggle.checked,
    },
    blockedDomains: domains,
    ...partial,
  };

  sendMsg(payload, () => {
    setTimeout(load, 250);
  });
}

enabledToggle.addEventListener("change", () => pushConfig());

fullAccessToggle.addEventListener("change", () => {
  const on = fullAccessToggle.checked;
  permRead.checked = on;
  permScreenshot.checked = on;
  permInteract.checked = on;
  permNavigate.checked = on;
  permScript.checked = on;
  pushConfig();
});

[permRead, permScreenshot, permInteract, permNavigate, permScript].forEach((el) => {
  el.addEventListener("change", () => pushConfig());
});

[blockBankingToggle, maskSensitiveToggle].forEach((el) => {
  el.addEventListener("change", () => pushConfig());
});

savePrivacyBtn.addEventListener("click", () => {
  isEditingText = false;
  pushConfig();
  savePrivacyBtn.textContent = "Saved!";
  setTimeout(() => (savePrivacyBtn.textContent = "Save"), 1200);
});

reconnectBtn.addEventListener("click", () => {
  sendMsg({ type: "reconnect" }, () => setTimeout(load, 400));
});

clearLogBtn.addEventListener("click", () => {
  sendMsg({ type: "clear_log" }, load);
});

load();
setInterval(load, 2000);

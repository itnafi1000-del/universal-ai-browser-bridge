// Cross-browser WebExtension API (Chrome, Edge, Brave, Opera, Vivaldi, Arc, Firefox, Zen, LibreWolf, Safari)
const api = typeof globalThis.browser !== "undefined" ? globalThis.browser : globalThis.chrome;

const DEFAULT_CONFIG = {
  enabled: true,
  port: 18923,
  token: "",
  permissions: {
    read: true,       // list_tabs, get_page_content, query_elements
    screenshot: true, // take_screenshot
    mouse: true,      // click, dblclick, right-click, hover, drag, wheel, scroll, select
    keyboard: true,   // type_text, press_key & shortcuts
    files: true,      // upload_file (input[type=file] & HTML5 drag-and-drop)
    navigate: true,   // open_tab, switch_tab, close_tab, navigate
    debug: true,      // get_console_logs, get_network_requests
    script: true,     // execute_script
  },
  privacy: {
    blockBankingSites: true,  // Block banking, payment & financial sites
    maskSensitiveData: true,  // Redact bank/card numbers & password values from page reads
    domainMode: "blocklist",  // "blocklist" | "allowlist"
    highlightActions: true,   // Flash a subtle blue indicator on elements before AI interacts
    allowMessagingApps: true, // Allow WhatsApp Web, Messenger, and Telegram Web automation
  },
  blockedDomains: [],
  allowedDomains: [],
};

const BANKING_DOMAIN_PATTERNS = [
  "paypal.com",
  "stripe.com",
  "wise.com",
  "payoneer.com",
  "bkash.com",
  "nagad.com.bd",
  "dutchbanglabank.com",
  "bracbank.com",
  "citybankplc.com",
  "ebl.com.bd",
  "islamibankbd.com",
  "chase.com",
  "bankofamerica.com",
  "wellsfargo.com",
  "citibank.com",
  "hsbc.com",
  "revolut.com",
  "coinbase.com",
  "binance.com",
];

const ACTION_PERMISSION_MAP = {
  status: null,
  list_tabs: "read",
  page_snapshot: "read",
  copy_content: "read",
  get_page_content: "read",
  query_elements: "read",
  take_screenshot: "screenshot",
  click_element: "mouse",
  hover_element: "mouse",
  mouse_action: "mouse",
  drag_and_drop: "mouse",
  select_option: "mouse",
  scroll_page: "mouse",
  wait_for_selector: "mouse",
  type_text: "keyboard",
  press_key: "keyboard",
  batch_actions: "mouse",
  upload_file_direct: "files",
  upload_file_init: "files",
  upload_file_chunk: "files",
  upload_file_commit: "files",
  manage_downloads: "files",
  chat_app: "keyboard",
  browser_utility: "navigate",
  open_tab: "navigate",
  switch_tab: "navigate",
  close_tab: "navigate",
  navigate: "navigate",
  get_console_logs: "debug",
  get_network_requests: "debug",
  execute_script: "script",
};

const ALARM_NAME = "universal-bridge-keepalive";
const PING_INTERVAL_MS = 15000;
const PONG_TIMEOUT_MS = 5000;
const BASE_RECONNECT_MS = 3000;
const MAX_RECONNECT_MS = 20000;
const SCRIPT_TIMEOUT_MS = 12000;
const OVERLAY_TIMEOUT_MS = 1500;
const DEBUGGER_TIMEOUT_MS = 10000;
const ACTION_TIMEOUT_MS = 18000;

let ws = null;
let pingTimer = null;
let pongTimer = null;
let reconnectTimer = null;
let reconnectDelay = BASE_RECONNECT_MS;
let connectionState = "disconnected";
let connectedAgents = [];
let activeVisualActions = 0;
let isWorking = false;
let currentAction = "";

function withTimeout(promise, ms, label = "operation") {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Extension timed out after ${ms}ms during ${label}`));
    }, ms);
    Promise.resolve(promise).then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function execScript(opts, timeoutMs = SCRIPT_TIMEOUT_MS, label = "executeScript") {
  return withTimeout(api.scripting.executeScript(opts), timeoutMs, label);
}

async function getConfig() {
  const stored = await api.storage.local.get([
    "enabled",
    "port",
    "token",
    "permissions",
    "privacy",
    "blockedDomains",
    "allowedDomains",
  ]);
  return {
    enabled: stored.enabled !== undefined ? stored.enabled : DEFAULT_CONFIG.enabled,
    port: Number(stored.port) || DEFAULT_CONFIG.port,
    token: typeof stored.token === "string" ? stored.token : DEFAULT_CONFIG.token,
    permissions: {
      ...DEFAULT_CONFIG.permissions,
      ...(stored.permissions || {}),
    },
    privacy: {
      ...DEFAULT_CONFIG.privacy,
      ...(stored.privacy || {}),
    },
    blockedDomains: Array.isArray(stored.blockedDomains)
      ? stored.blockedDomains
      : DEFAULT_CONFIG.blockedDomains,
    allowedDomains: Array.isArray(stored.allowedDomains)
      ? stored.allowedDomains
      : DEFAULT_CONFIG.allowedDomains,
  };
}

async function addLog(agentName, action, detail, ok = true) {
  const { activityLog = [] } = await api.storage.local.get("activityLog");
  activityLog.unshift({
    ts: new Date().toLocaleTimeString(),
    agent: agentName || "Agent",
    action,
    detail: detail ? String(detail).slice(0, 120) : "",
    ok,
  });
  await api.storage.local.set({ activityLog: activityLog.slice(0, 40) });
}

function updateBadge(state) {
  connectionState = state;
  if (state === "working") {
    api.action.setBadgeText({ text: "RUN" });
    api.action.setBadgeBackgroundColor({ color: "#dc2626" });
  } else if (state === "connected") {
    api.action.setBadgeText({ text: "ON" });
    api.action.setBadgeBackgroundColor({ color: "#2563eb" });
  } else if (state === "paused") {
    api.action.setBadgeText({ text: "OFF" });
    api.action.setBadgeBackgroundColor({ color: "#64748b" });
  } else if (state === "connecting") {
    api.action.setBadgeText({ text: "..." });
    api.action.setBadgeBackgroundColor({ color: "#d97706" });
  } else {
    api.action.setBadgeText({ text: "!" });
    api.action.setBadgeBackgroundColor({ color: "#dc2626" });
  }
}

function stopTimers() {
  if (pingTimer) {
    clearInterval(pingTimer);
    pingTimer = null;
  }
  if (pongTimer) {
    clearTimeout(pongTimer);
    pongTimer = null;
  }
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function disconnect(newState = "disconnected") {
  stopTimers();
  connectedAgents = [];
  if (ws) {
    try {
      ws.onclose = null;
      ws.onerror = null;
      ws.onmessage = null;
      ws.close(1000, "Client disconnect");
    } catch {}
    ws = null;
  }
  updateBadge(newState);
}

async function connect(showConnectingBadge = false) {
  const config = await getConfig();
  if (!config.enabled) {
    disconnect("paused");
    return;
  }

  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }

  stopTimers();
  if (showConnectingBadge) updateBadge("connecting");

  const url = `ws://127.0.0.1:${config.port}`;
  try {
    ws = new WebSocket(url);
  } catch {
    if (connectionState !== "disconnected") updateBadge("disconnected");
    scheduleReconnect();
    return;
  }

  ws.onopen = async () => {
    reconnectDelay = BASE_RECONNECT_MS;
    const cfg = await getConfig();
    updateBadge("connected");
    try {
      ws.send(
        JSON.stringify({
          type: "hello",
          role: "extension",
          version: api.runtime.getManifest().version,
          userAgent: navigator.userAgent,
          token: cfg.token || undefined,
        })
      );
    } catch {}

    pingTimer = setInterval(() => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: "ping", ts: Date.now() }));
          if (!pongTimer) {
            pongTimer = setTimeout(() => {
              pongTimer = null;
              // Hub stopped answering pongs — recycle zombie socket
              disconnect("disconnected");
              scheduleReconnect();
            }, PONG_TIMEOUT_MS);
          }
        } catch {
          disconnect("disconnected");
          scheduleReconnect();
        }
      }
    }, PING_INTERVAL_MS);
  };

  ws.onmessage = async (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }

    if (msg.type === "pong") {
      if (pongTimer) {
        clearTimeout(pongTimer);
        pongTimer = null;
      }
      return;
    }

    if (msg.type === "hub_ping") {
      if (ws && ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: "hub_pong", ts: msg.ts || Date.now() }));
        } catch {}
      }
      return;
    }

    if (msg.type === "agents_update" && Array.isArray(msg.agents)) {
      connectedAgents = msg.agents;
      return;
    }

    if (msg.type === "request" && msg.id != null) {
      const cfg = await getConfig();
      const agentName = msg.agentName || "MCP Agent";

      if (!cfg.enabled) {
        const errMsg = "Bridge is paused by user in Browser Dashboard.";
        sendResponse(msg.id, null, errMsg);
        await addLog(agentName, msg.action, errMsg, false);
        return;
      }

      const requiredPerm = ACTION_PERMISSION_MAP[msg.action];
      if (requiredPerm && !cfg.permissions[requiredPerm]) {
        const errMsg = `Permission '${requiredPerm}' is disabled in Browser Bridge Dashboard.`;
        sendResponse(msg.id, null, errMsg);
        await addLog(agentName, msg.action, errMsg, false);
        return;
      }

      const isVisualAction =
        msg.action !== "status" &&
        msg.action !== "list_tabs" &&
        msg.action !== "manage_downloads" &&
        msg.action !== "browser_utility" &&
        msg.action !== "upload_file_init" &&
        msg.action !== "upload_file_chunk";
      let overlayTabId = null;

      try {
        if (isVisualAction) {
          activeVisualActions++;
          isWorking = true;
          currentAction = msg.action;
          updateBadge("working");
          if (cfg.privacy?.highlightActions) {
            try {
              const t = await withTimeout(resolveTab(msg.params?.tabId, cfg), 2000, "resolveTab");
              if (t && !/^(chrome|chrome-extension|edge|brave|opera|vivaldi|arc|moz-extension|about|devtools):/i.test(t.url || "")) {
                overlayTabId = t.id;
                await setPageOverlay(t.id, "working", `${agentName}: ${msg.action}`);
              }
            } catch {}
          }
        }

        const perActionTimeout =
          msg.action === "wait_for_selector" || msg.action === "manage_downloads" || msg.action === "batch_actions"
            ? Math.max(ACTION_TIMEOUT_MS, Number(msg.params?.timeoutMs || 0) + 5000)
            : ACTION_TIMEOUT_MS;

        const result = await withTimeout(
          handleAction(msg.action, msg.params || {}, cfg),
          perActionTimeout,
          `action '${msg.action}'`
        );
        sendResponse(msg.id, result, null);
        if (msg.action !== "upload_file_init" && msg.action !== "upload_file_chunk") {
          await addLog(agentName, msg.action, summarizeParams(msg.params), true);
        }
        if (isVisualAction && cfg.privacy?.highlightActions && (result?.tabId || result?.id)) {
          overlayTabId = result.tabId || result.id;
        }
      } catch (err) {
        const errMsg = err?.message || String(err);
        sendResponse(msg.id, null, errMsg);
        await addLog(agentName, msg.action, errMsg, false);
      } finally {
        if (isVisualAction) {
          activeVisualActions = Math.max(0, activeVisualActions - 1);
          if (activeVisualActions === 0) {
            isWorking = false;
            currentAction = "";
            if (ws && ws.readyState === WebSocket.OPEN) updateBadge("connected");
          }
          if (overlayTabId && cfg.privacy?.highlightActions) {
            setPageOverlay(overlayTabId, "idle", "AI Ready — Safe to click").catch(() => {});
          }
        }
      }
    }
  };

  ws.onerror = () => {};

  ws.onclose = async () => {
    stopTimers();
    ws = null;
    connectedAgents = [];
    const cfg = await getConfig();
    if (!cfg.enabled) {
      updateBadge("paused");
    } else {
      updateBadge("disconnected");
      scheduleReconnect();
    }
  };
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  const delay = reconnectDelay;
  reconnectDelay = Math.min(reconnectDelay * 2, MAX_RECONNECT_MS);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect(false);
  }, delay);
}

function sendResponse(id, result, error) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  try {
    ws.send(JSON.stringify({ type: "response", id, result, error }));
  } catch {}
}

function summarizeParams(params) {
  if (!params) return "";
  if (Array.isArray(params.steps)) return `${params.steps.length} steps`;
  if (params.ref) return `ref=${params.ref}`;
  if (Array.isArray(params.filePaths) && params.filePaths.length) return params.filePaths.join(", ");
  if (params.fileName) return params.fileName;
  if (params.url) return params.url;
  if (params.key) {
    const mods = [
      params.ctrl && "Ctrl",
      params.shift && "Shift",
      params.alt && "Alt",
      params.meta && "Meta",
    ].filter(Boolean);
    return mods.length ? `${mods.join("+")}+${params.key}` : params.key;
  }
  if (params.selector) return params.selector;
  if (params.fromSelector && params.toSelector) return `${params.fromSelector} -> ${params.toSelector}`;
  if (params.text) return params.text;
  if (params.x != null && params.y != null) return `(${params.x}, ${params.y})`;
  if (params.tabId) return `tab #${params.tabId}`;
  return "";
}

function isBankingUrl(urlStr) {
  if (!urlStr) return false;
  try {
    const u = new URL(urlStr);
    const host = u.hostname.toLowerCase();
    const path = u.pathname.toLowerCase();
    if (BANKING_DOMAIN_PATTERNS.some((d) => host === d || host.endsWith("." + d))) {
      return true;
    }
    if (/\bbank\b|ibanking|netbanking|onlinebanking|internetbanking/.test(host)) {
      return true;
    }
    if (/\/(checkout|billing|payment|wire-transfer|bank-account)/.test(path)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function hostMatchesList(hostname, list) {
  if (!list || list.length === 0) return false;
  return list.some((d) => {
    const clean = d.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/:\d+$/, "");
    if (!clean) return false;
    return hostname === clean || hostname.endsWith("." + clean);
  });
}

function isDomainBlocked(urlStr, config) {
  if (!urlStr) return false;
  let hostname = "";
  try {
    hostname = new URL(urlStr).hostname.toLowerCase();
  } catch {
    return false;
  }

  // Allowlist mode: ONLY explicitly listed domains are accessible
  if (config.privacy?.domainMode === "allowlist") {
    if (!hostMatchesList(hostname, config.allowedDomains)) {
      return `Blocked by Allowlist Mode ('${hostname}' is not in Allowed Domains)`;
    }
  }

  if (config.privacy?.blockBankingSites && isBankingUrl(urlStr)) {
    return "Blocked by Banking & Financial Sites Guard (disable in Dashboard to allow)";
  }

  if (hostMatchesList(hostname, config.blockedDomains)) {
    return `Blocked by custom domain blocklist (${hostname})`;
  }
  return false;
}

function maskSensitiveText(text) {
  if (!text || typeof text !== "string") return text;
  let out = text.replace(/\b(?:\d[ -]*?){13,19}\b/g, "[REDACTED-FINANCIAL-NUMBER]");
  out = out.replace(/\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/g, "[REDACTED-IBAN]");
  return out;
}

async function resolveTab(tabId, config) {
  let tab;
  if (tabId != null) {
    tab = await api.tabs.get(tabId);
  } else {
    const tabs = await api.tabs.query({ active: true, lastFocusedWindow: true });
    tab = tabs[0];
    if (!tab) {
      const allActive = await api.tabs.query({ active: true });
      tab = allActive[0];
    }
  }
  if (!tab) throw new Error("No active browser tab found.");
  const blockReason = isDomainBlocked(tab.url, config);
  if (blockReason) throw new Error(`${blockReason}: ${tab.url}`);
  return tab;
}

function ensureScriptableUrl(url) {
  if (
    !url ||
    /^(chrome|chrome-extension|edge|brave|opera|vivaldi|arc|moz-extension|about|devtools|view-source|safari-web-extension):/i.test(
      url
    )
  ) {
    throw new Error(`Cannot inject script into restricted browser page: ${url || "unknown"}`);
  }
}

function waitForTabLoad(tabId, timeoutMs = 15000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      api.tabs.onUpdated.removeListener(listener);
      resolve();
    }, timeoutMs);

    function listener(updatedId, info) {
      if (updatedId === tabId && info.status === "complete") {
        clearTimeout(timer);
        api.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    }
    api.tabs.onUpdated.addListener(listener);
  });
}

async function setPageOverlay(tabId, mode, label = "", coords = null) {
  try {
    await execScript(
      {
        target: { tabId },
        args: [mode, label, coords],
        func: (overlayMode, text, pt) => {
        const ID = "__uab_live_overlay__";
        let host = document.getElementById(ID);
        if (overlayMode === "off") {
          if (host) host.remove();
          return;
        }
        if (!host) {
          host = document.createElement("div");
          host.id = ID;
          Object.assign(host.style, {
            position: "fixed",
            inset: "0",
            pointerEvents: "none",
            zIndex: "2147483647",
          });
          const shadow = host.attachShadow({ mode: "open" });
          shadow.innerHTML = `
            <style>
              .frame {
                position: fixed;
                inset: 0;
                pointer-events: none;
                box-sizing: border-box;
                transition: border-color 0.2s ease, box-shadow 0.2s ease;
              }
              .frame.working {
                border: 4px solid #ef4444;
                box-shadow: inset 0 0 26px rgba(239, 68, 68, 0.34);
              }
              .frame.idle {
                border: 3px solid #2563eb;
                box-shadow: inset 0 0 16px rgba(37, 99, 235, 0.2);
              }
              .pill {
                position: fixed;
                top: 10px;
                right: 12px;
                display: inline-flex;
                align-items: center;
                gap: 6px;
                font: 600 11px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
                padding: 6px 11px;
                border-radius: 999px;
                color: #ffffff;
                box-shadow: 0 4px 14px rgba(0, 0, 0, 0.22);
                letter-spacing: 0.2px;
                transition: background 0.2s ease;
              }
              .pill.working { background: #dc2626; }
              .pill.idle { background: #2563eb; }
              .dot {
                width: 7px;
                height: 7px;
                border-radius: 50%;
                background: #ffffff;
              }
              .pill.working .dot {
                animation: uabPulse 0.9s infinite;
              }
              @keyframes uabPulse {
                0%, 100% { opacity: 1; transform: scale(1); }
                50% { opacity: 0.35; transform: scale(0.75); }
              }
              .cursor {
                position: fixed;
                top: 0;
                left: 0;
                pointer-events: none;
                transition: transform 0.22s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.2s ease;
                opacity: 0;
                will-change: transform;
              }
              .cursor.visible { opacity: 1; }
              .cursor-tag {
                position: absolute;
                left: 16px;
                top: 14px;
                background: #dc2626;
                color: #fff;
                font: 700 9.5px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
                padding: 2px 5px;
                border-radius: 4px;
                white-space: nowrap;
                box-shadow: 0 2px 6px rgba(0,0,0,0.25);
              }
              .ripple {
                position: fixed;
                width: 28px;
                height: 28px;
                margin-left: -14px;
                margin-top: -14px;
                border-radius: 50%;
                border: 2.5px solid #ef4444;
                pointer-events: none;
                animation: uabRipple 0.55s ease-out forwards;
              }
              @keyframes uabRipple {
                0% { transform: scale(0.35); opacity: 0.95; }
                100% { transform: scale(1.9); opacity: 0; }
              }
            </style>
            <div class="frame idle" id="uabFrame"></div>
            <div class="pill idle" id="uabPill"><span class="dot"></span><span id="uabText">AI Ready</span></div>
            <div class="cursor" id="uabCursor">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="#dc2626" stroke="#ffffff" stroke-width="1.8">
                <path d="M4 3l7.2 18 2.4-6.4L20 12.2 4 3z"></path>
              </svg>
              <span class="cursor-tag" id="uabCursorTag">AI</span>
            </div>
          `;
          document.documentElement.appendChild(host);
        }

        const shadow = host.shadowRoot;
        const frame = shadow.getElementById("uabFrame");
        const pill = shadow.getElementById("uabPill");
        const txt = shadow.getElementById("uabText");
        const cursor = shadow.getElementById("uabCursor");
        const cursorTag = shadow.getElementById("uabCursorTag");

        const cls = overlayMode === "working" ? "working" : "idle";
        frame.className = `frame ${cls}`;
        pill.className = `pill ${cls}`;
        if (text) txt.textContent = text;

        if (pt && typeof pt.x === "number" && typeof pt.y === "number") {
          cursor.classList.add("visible");
          cursor.style.transform = `translate(${Math.round(pt.x)}px, ${Math.round(pt.y)}px)`;
          if (pt.label) cursorTag.textContent = pt.label;
          if (pt.click) {
            const rip = document.createElement("div");
            rip.className = "ripple";
            rip.style.left = `${Math.round(pt.x)}px`;
            rip.style.top = `${Math.round(pt.y)}px`;
            shadow.appendChild(rip);
            setTimeout(() => rip.remove(), 600);
          }
        }
      },
    },
    OVERLAY_TIMEOUT_MS,
    "setPageOverlay"
    );
  } catch {}
}

async function runInMainWorld(tabId, func, args = []) {
  try {
    return await execScript(
      {
        target: { tabId },
        world: "MAIN",
        args,
        func,
      },
      SCRIPT_TIMEOUT_MS,
      "runInMainWorld"
    );
  } catch {
    return await execScript(
      {
        target: { tabId },
        args,
        func,
      },
      SCRIPT_TIMEOUT_MS,
      "runInMainWorld(fallback)"
    );
  }
}

async function ensureDebugHook(tabId) {
  await runInMainWorld(tabId, () => {
    if (window.__UNIVERSAL_AI_BRIDGE_DEBUG__) return;
    const store = {
      console: [],
      network: [],
      attachedAt: new Date().toISOString(),
    };
    const MAX = 200;
    const pushCapped = (arr, item) => {
      arr.push(item);
      if (arr.length > MAX) arr.shift();
    };
    const stringifyArg = (a) => {
      try {
        if (a instanceof Error) return `${a.name}: ${a.message}`;
        if (typeof a === "object" && a !== null) return JSON.stringify(a).slice(0, 400);
        return String(a).slice(0, 400);
      } catch {
        return "[Unserializable]";
      }
    };

    for (const level of ["log", "info", "warn", "error"]) {
      const orig = console[level];
      console[level] = function (...args) {
        pushCapped(store.console, {
          ts: new Date().toISOString(),
          level,
          message: args.map(stringifyArg).join(" "),
        });
        return orig.apply(this, args);
      };
    }

    window.addEventListener("error", (e) => {
      pushCapped(store.console, {
        ts: new Date().toISOString(),
        level: "error",
        message: `Uncaught ${e.message} (${e.filename || ""}:${e.lineno || 0})`,
      });
    });

    window.addEventListener("unhandledrejection", (e) => {
      pushCapped(store.console, {
        ts: new Date().toISOString(),
        level: "error",
        message: `UnhandledRejection: ${stringifyArg(e.reason)}`,
      });
    });

    // Hook fetch
    const origFetch = window.fetch;
    if (typeof origFetch === "function") {
      window.fetch = async function (input, init) {
        const start = performance.now();
        const url = typeof input === "string" ? input : input?.url || String(input);
        const method = (init?.method || input?.method || "GET").toUpperCase();
        try {
          const resp = await origFetch.apply(this, arguments);
          pushCapped(store.network, {
            ts: new Date().toISOString(),
            type: "fetch",
            method,
            url,
            status: resp.status,
            ok: resp.ok,
            durationMs: Math.round(performance.now() - start),
          });
          return resp;
        } catch (err) {
          pushCapped(store.network, {
            ts: new Date().toISOString(),
            type: "fetch",
            method,
            url,
            status: 0,
            ok: false,
            error: err?.message || String(err),
            durationMs: Math.round(performance.now() - start),
          });
          throw err;
        }
      };
    }

    // Hook XMLHttpRequest
    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url) {
      this.__uab_meta = { method: String(method || "GET").toUpperCase(), url: String(url || "") };
      return origOpen.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function () {
      const start = performance.now();
      const meta = this.__uab_meta || { method: "GET", url: "" };
      this.addEventListener("loadend", () => {
        pushCapped(store.network, {
          ts: new Date().toISOString(),
          type: "xhr",
          method: meta.method,
          url: meta.url,
          status: this.status,
          ok: this.status >= 200 && this.status < 400,
          durationMs: Math.round(performance.now() - start),
        });
      });
      return origSend.apply(this, arguments);
    };

    window.__UNIVERSAL_AI_BRIDGE_DEBUG__ = store;
  });
}

async function handleAction(action, params, config) {
  const highlight = Boolean(config.privacy?.highlightActions);

  switch (action) {
    case "status": {
      const tabs = await api.tabs.query({});
      const activeTabs = await api.tabs.query({ active: true, lastFocusedWindow: true });
      const active = activeTabs[0];
      const activeBlocked = active ? Boolean(isDomainBlocked(active.url, config)) : false;
      return {
        totalTabs: tabs.length,
        activeTab: active
          ? {
              id: active.id,
              title: activeBlocked ? "[PROTECTED SITE]" : active.title,
              url: activeBlocked ? "[PROTECTED SITE]" : active.url,
              windowId: active.windowId,
            }
          : null,
        permissions: config.permissions,
        privacy: config.privacy,
        blockedDomainsCount: config.blockedDomains.length,
        allowedDomainsCount: config.allowedDomains.length,
      };
    }

    case "list_tabs": {
      const tabs = await api.tabs.query({});
      return tabs.map((t) => {
        const blocked = Boolean(isDomainBlocked(t.url, config));
        return {
          id: t.id,
          windowId: t.windowId,
          index: t.index,
          title: blocked ? "[PROTECTED SITE]" : t.title,
          url: blocked ? "[PROTECTED SITE]" : t.url,
          active: t.active,
          pinned: t.pinned,
          status: t.status,
        };
      });
    }

    case "open_tab": {
      const blockReason = isDomainBlocked(params.url, config);
      if (blockReason) throw new Error(`${blockReason}: ${params.url}`);
      const tab = await api.tabs.create({ url: params.url, active: params.active !== false });
      await waitForTabLoad(tab.id, 12000);
      const updated = await api.tabs.get(tab.id);
      let snapshot = null;
      if (params.autoSnapshot !== false && config.permissions?.read) {
        try {
          snapshot = await handleAction("page_snapshot", { tabId: updated.id, viewportOnly: true, maxElements: 60 }, config);
        } catch {}
      }
      return { id: updated.id, windowId: updated.windowId, title: updated.title, url: updated.url, snapshot };
    }

    case "switch_tab": {
      const tab = await resolveTab(params.tabId, config);
      await api.windows.update(tab.windowId, { focused: true });
      await api.tabs.update(tab.id, { active: true });
      return { switched: true, id: tab.id, title: tab.title, url: tab.url };
    }

    case "close_tab": {
      await api.tabs.remove(params.tabId);
      return { closed: true, tabId: params.tabId };
    }

    case "navigate": {
      const tab = await resolveTab(params.tabId, config);
      const navAction = params.action || "goto";
      if (navAction === "goto") {
        if (!params.url) throw new Error("'url' is required for goto navigation.");
        const blockReason = isDomainBlocked(params.url, config);
        if (blockReason) throw new Error(`${blockReason}: ${params.url}`);
        const loadPromise = params.waitForLoad !== false ? waitForTabLoad(tab.id) : Promise.resolve();
        await api.tabs.update(tab.id, { url: params.url });
        await loadPromise;
      } else if (navAction === "back") {
        await api.tabs.goBack(tab.id);
      } else if (navAction === "forward") {
        await api.tabs.goForward(tab.id);
      } else if (navAction === "reload") {
        const loadPromise = params.waitForLoad !== false ? waitForTabLoad(tab.id) : Promise.resolve();
        await api.tabs.reload(tab.id);
        await loadPromise;
      }
      const updated = await api.tabs.get(tab.id);
      let snapshot = null;
      if (params.autoSnapshot !== false && config.permissions?.read) {
        try {
          snapshot = await handleAction("page_snapshot", { tabId: updated.id, viewportOnly: true, maxElements: 60 }, config);
        } catch {}
      }
      return { id: updated.id, title: updated.title, url: updated.url, status: updated.status, snapshot };
    }

    case "page_snapshot": {
      const tab = await resolveTab(params.tabId, config);
      ensureScriptableUrl(tab.url);
      const viewportOnly = params.viewportOnly !== false;
      const maxElements = Math.min(Number(params.maxElements) || 80, 200);
      const includeText = params.includeText === true;
      const maxTextLength = Number(params.maxTextLength) || 1500;
      const diffOnly = Boolean(params.diffOnly);
      const maskSensitive = Boolean(config.privacy?.maskSensitiveData);

      const [{ result }] = await execScript({
        target: { tabId: tab.id },
        args: [viewportOnly, maxElements, includeText, maxTextLength, diffOnly, maskSensitive],
        func: (vpOnly, maxEls, withText, maxTxt, onlyDiff, shouldMask) => {
          // Stable element -> ref mapping so refs never shift across diffs
          if (!window.__UAB_EL_TO_REF__) window.__UAB_EL_TO_REF__ = new WeakMap();
          if (!window.__UAB_REFS__) window.__UAB_REFS__ = {};
          if (!window.__UAB_REF_SEQ__) window.__UAB_REF_SEQ__ = 0;

          const prevUrl = window.__UAB_LAST_URL__ || "";
          const prevMap = prevUrl === location.href && window.__UAB_LAST_SNAP__ ? window.__UAB_LAST_SNAP__ : null;
          const nextMap = {};

          const INTERACTIVE =
            'a[href], button, input:not([type="hidden"]), textarea, select, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="checkbox"], [role="radio"], [role="switch"], [role="textbox"], [role="combobox"], [contenteditable="true"]';

          const vh = window.innerHeight;
          const vw = window.innerWidth;

          function isVisible(el) {
            const st = window.getComputedStyle(el);
            if (st.display === "none" || st.visibility === "hidden" || st.opacity === "0") return false;
            const r = el.getBoundingClientRect();
            if (r.width <= 0 || r.height <= 0) return false;
            if (vpOnly && (r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw)) return false;
            return true;
          }

          function collectNodes(root, out) {
            const matched = root.querySelectorAll(INTERACTIVE);
            for (const el of matched) out.push(el);
            const all = root.querySelectorAll("*");
            for (const el of all) {
              if (el.shadowRoot) collectNodes(el.shadowRoot, out);
            }
          }

          const rawNodes = [];
          collectNodes(document, rawNodes);
          const seen = new Set();
          const allLines = [];
          const diffLines = [];
          let unchanged = 0;

          for (const el of rawNodes) {
            if (seen.has(el) || !isVisible(el)) continue;
            seen.add(el);

            const tag = el.tagName.toLowerCase();
            const role =
              el.getAttribute("role") ||
              (tag === "a"
                ? "link"
                : tag === "button"
                  ? "button"
                  : tag === "textarea"
                    ? "textbox"
                    : tag === "select"
                      ? "select"
                      : tag === "input"
                        ? el.type === "checkbox"
                          ? "checkbox"
                          : el.type === "radio"
                            ? "radio"
                            : el.type === "submit" || el.type === "button"
                              ? "button"
                              : el.type === "file"
                                ? "file"
                                : "textbox"
                        : el.isContentEditable
                          ? "textbox"
                          : tag);

            const type = (el.getAttribute("type") || "").toLowerCase();
            const isSensitive =
              shouldMask &&
              (type === "password" ||
                /card|cvv|cvc|iban|account|routing|ssn|pin|otp/i.test(
                  `${el.name || ""} ${el.id || ""} ${el.getAttribute("autocomplete") || ""} ${el.getAttribute("placeholder") || ""}`
                ));

            const rawLabel =
              el.getAttribute("aria-label") ||
              el.innerText ||
              el.getAttribute("placeholder") ||
              el.getAttribute("title") ||
              el.getAttribute("name") ||
              "";
            const label = rawLabel.trim().replace(/\s+/g, " ").slice(0, 65);

            let valStr = "";
            if ("value" in el && el.value && tag !== "button") {
              const v = isSensitive ? "[REDACTED]" : String(el.value).trim().replace(/\s+/g, " ").slice(0, 40);
              if (v && v !== label) valStr = ` val="${v}"`;
            }
            if ((role === "checkbox" || role === "radio") && el.checked) valStr += " [checked]";
            if (el.disabled) valStr += " [disabled]";

            if (!label && !valStr && role !== "file" && role !== "textbox") continue;

            let ref = window.__UAB_EL_TO_REF__.get(el);
            if (!ref) {
              ref = `e${++window.__UAB_REF_SEQ__}`;
              window.__UAB_EL_TO_REF__.set(el, ref);
            }
            window.__UAB_REFS__[ref] = el;

            const desc = `${role}${label ? ` "${label}"` : ""}${valStr}`;
            const line = `[${ref}] ${desc}`;
            nextMap[ref] = desc;
            allLines.push(line);

            if (prevMap) {
              if (prevMap[ref] === desc) unchanged++;
              else diffLines.push(`+ ${line}`);
            }

            if (allLines.length >= maxEls) break;
          }

          window.__UAB_LAST_SNAP__ = nextMap;
          window.__UAB_LAST_URL__ = location.href;

          let textSummary = "";
          if (withText) {
            const rawText = (document.body?.innerText || "").replace(/\n{2,}/g, "\n").trim();
            textSummary = rawText.length > maxTxt ? rawText.slice(0, maxTxt) + "..." : rawText;
          }

          const isDiff = onlyDiff && prevMap !== null;
          return {
            title: document.title,
            url: location.href,
            count: allLines.length,
            isDiff,
            unchanged: isDiff ? unchanged : 0,
            addedCount: isDiff ? diffLines.length : allLines.length,
            snapshot: isDiff ? diffLines.join("\n") : allLines.join("\n"),
            text: textSummary || undefined,
          };
        },
      });

      if (maskSensitive && result.text) result.text = maskSensitiveText(result.text);
      if (maskSensitive && result.snapshot) result.snapshot = maskSensitiveText(result.snapshot);
      return { tabId: tab.id, ...result };
    }

    case "copy_content": {
      const tab = await resolveTab(params.tabId, config);
      const target = params.target || "page";
      const toClipboard = params.toClipboard !== false;
      const asHtml = Boolean(params.asHtml);
      const maxLength = Math.min(Number(params.maxLength) || 15000, 100000);
      const maskSensitive = Boolean(config.privacy?.maskSensitiveData);

      if (target === "url") {
        const text = params.markdown ? `[${tab.title || tab.url}](${tab.url})` : tab.url;
        if (toClipboard && !/^(chrome|edge|about|moz-extension):/i.test(tab.url || "")) {
          try {
            await execScript({
              target: { tabId: tab.id },
              args: [text],
              func: async (val) => {
                try {
                  await navigator.clipboard.writeText(val);
                } catch {
                  const ta = document.createElement("textarea");
                  ta.value = val;
                  ta.style.position = "fixed";
                  ta.style.opacity = "0";
                  document.body.appendChild(ta);
                  ta.select();
                  document.execCommand("copy");
                  ta.remove();
                }
              },
            });
          } catch {}
        }
        return { ok: true, tabId: tab.id, target: "url", copiedToClipboard: toClipboard, length: text.length, text };
      }

      ensureScriptableUrl(tab.url);
      const [{ result }] = await execScript({
        target: { tabId: tab.id },
        args: [target, params.ref || null, params.selector || null, asHtml, toClipboard, maxLength],
        func: async (mode, ref, selector, wantHtml, copyClip, maxLen) => {
          function deepQuery(root, sel) {
            const d = root.querySelector(sel);
            if (d) return d;
            for (const el of root.querySelectorAll("*")) {
              if (el.shadowRoot) {
                const hit = deepQuery(el.shadowRoot, sel);
                if (hit) return hit;
              }
            }
            return null;
          }

          let content = "";
          if (mode === "selection") {
            content = (window.getSelection()?.toString() || "").trim();
            if (!content) return { ok: false, error: "No text is currently selected on the page." };
          } else if (mode === "element") {
            const el =
              ref && window.__UAB_REFS__?.[ref]
                ? window.__UAB_REFS__[ref]
                : selector
                  ? deepQuery(document, selector)
                  : null;
            if (!el) return { ok: false, error: `Element not found (${ref || selector || "none"})` };
            content = wantHtml ? el.outerHTML : (el.innerText || el.value || el.textContent || "").trim();
          } else if (mode === "code") {
            const blocks = Array.from(document.querySelectorAll("pre, code"))
              .filter((el) => el.tagName === "PRE" || !el.closest("pre"))
              .map((el) => (el.innerText || el.textContent || "").trim())
              .filter((t) => t.length > 0);
            if (blocks.length === 0) return { ok: false, error: "No code blocks found on this page." };
            content = blocks.join("\n\n---\n\n");
          } else {
            const root = document.querySelector("article, main, [role='main']") || document.body;
            content = wantHtml ? root.innerHTML : (root?.innerText || "").replace(/\n{3,}/g, "\n\n").trim();
          }

          if (content.length > maxLen) {
            content = content.slice(0, maxLen) + `\n...[truncated ${content.length - maxLen} chars]`;
          }

          let clipboardOk = false;
          if (copyClip && content) {
            try {
              await navigator.clipboard.writeText(content);
              clipboardOk = true;
            } catch {
              try {
                const ta = document.createElement("textarea");
                ta.value = content;
                ta.style.position = "fixed";
                ta.style.opacity = "0";
                document.body.appendChild(ta);
                ta.focus();
                ta.select();
                clipboardOk = document.execCommand("copy");
                ta.remove();
              } catch {}
            }
          }

          return { ok: true, target: mode, copiedToClipboard: clipboardOk, length: content.length, text: content };
        },
      });

      if (!result.ok) throw new Error(result.error);
      if (maskSensitive) result.text = maskSensitiveText(result.text);
      return { tabId: tab.id, ...result };
    }

    case "get_page_content": {
      const tab = await resolveTab(params.tabId, config);
      ensureScriptableUrl(tab.url);
      const maxLen = params.maxTextLength || 12000;
      const includeElements = params.includeElements !== false;
      const maskSensitive = Boolean(config.privacy?.maskSensitiveData);

      const [{ result }] = await execScript({
        target: { tabId: tab.id },
        args: [maxLen, includeElements, maskSensitive],
        func: (maxTextLength, includeInteractive, shouldMask) => {
          function buildSelector(el) {
            if (el.id) return `#${CSS.escape(el.id)}`;
            if (el.getAttribute("data-testid")) {
              return `[data-testid="${CSS.escape(el.getAttribute("data-testid"))}"]`;
            }
            const name = el.getAttribute("name");
            if (name) {
              const sel = `${el.tagName.toLowerCase()}[name="${CSS.escape(name)}"]`;
              if (document.querySelectorAll(sel).length === 1) return sel;
            }
            const aria = el.getAttribute("aria-label");
            if (aria) {
              const sel = `${el.tagName.toLowerCase()}[aria-label="${CSS.escape(aria)}"]`;
              if (document.querySelectorAll(sel).length === 1) return sel;
            }
            const parts = [];
            let cur = el;
            while (cur && cur.nodeType === 1 && parts.length < 4) {
              let part = cur.tagName.toLowerCase();
              if (cur.id) {
                parts.unshift(`#${CSS.escape(cur.id)}`);
                break;
              }
              const parent = cur.parentElement;
              if (parent) {
                const siblings = Array.from(parent.children).filter((c) => c.tagName === cur.tagName);
                if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(cur) + 1})`;
              }
              parts.unshift(part);
              cur = parent;
            }
            return parts.join(" > ");
          }

          function isVisible(el) {
            const style = window.getComputedStyle(el);
            if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          }

          const rawText = (document.body?.innerText || "").replace(/\n{3,}/g, "\n\n").trim();
          const text =
            rawText.length > maxTextLength
              ? rawText.slice(0, maxTextLength) + `\n...[truncated ${rawText.length - maxTextLength} chars]`
              : rawText;

          let elements = [];
          if (includeInteractive) {
            const nodes = document.querySelectorAll(
              'a[href], button, input, textarea, select, [role="button"], [role="link"], [contenteditable="true"]'
            );
            for (const el of nodes) {
              if (!isVisible(el)) continue;
              const tag = el.tagName.toLowerCase();
              const type = (el.getAttribute("type") || "").toLowerCase();
              const isSensitiveInput =
                shouldMask &&
                (type === "password" ||
                  /card|cvv|cvc|iban|account|routing|ssn|pin|otp/i.test(
                    `${el.name || ""} ${el.id || ""} ${el.getAttribute("autocomplete") || ""} ${el.getAttribute("placeholder") || ""}`
                  ));
              const rawVal = isSensitiveInput ? "[REDACTED]" : el.value;
              const label = (
                el.innerText ||
                rawVal ||
                el.getAttribute("aria-label") ||
                el.getAttribute("placeholder") ||
                ""
              )
                .trim()
                .replace(/\s+/g, " ")
                .slice(0, 80);

              elements.push({
                tag,
                type: type || undefined,
                text: label || undefined,
                href: tag === "a" ? el.href : undefined,
                selector: buildSelector(el),
              });
              if (elements.length >= 120) break;
            }
          }

          return { title: document.title, url: location.href, text, interactiveElements: elements };
        },
      });

      if (maskSensitive) result.text = maskSensitiveText(result.text);
      return { tabId: tab.id, ...result };
    }

    case "query_elements": {
      const tab = await resolveTab(params.tabId, config);
      ensureScriptableUrl(tab.url);
      const maskSensitive = Boolean(config.privacy?.maskSensitiveData);

      const [{ result }] = await execScript({
        target: { tabId: tab.id },
        args: [params.selector, params.limit || 25, maskSensitive],
        func: (selector, limit, shouldMask) => {
          const nodes = Array.from(document.querySelectorAll(selector)).slice(0, limit);
          return nodes.map((el, idx) => {
            const rect = el.getBoundingClientRect();
            const type = (el.getAttribute("type") || "").toLowerCase();
            const isSensitive =
              shouldMask &&
              (type === "password" ||
                /card|cvv|cvc|iban|account|routing|ssn|pin/i.test(
                  `${el.name || ""} ${el.id || ""} ${el.getAttribute("autocomplete") || ""}`
                ));
            return {
              index: idx,
              tag: el.tagName.toLowerCase(),
              id: el.id || undefined,
              className: typeof el.className === "string" ? el.className : undefined,
              text: (el.innerText || el.textContent || "").trim().slice(0, 200),
              value: "value" in el ? (isSensitive ? "[REDACTED]" : el.value) : undefined,
              href: el.href || undefined,
              visible: rect.width > 0 && rect.height > 0,
              rect: {
                x: Math.round(rect.x),
                y: Math.round(rect.y),
                width: Math.round(rect.width),
                height: Math.round(rect.height),
              },
            };
          });
        },
      });

      if (maskSensitive) {
        for (const el of result) {
          el.text = maskSensitiveText(el.text);
          if (typeof el.value === "string") el.value = maskSensitiveText(el.value);
        }
      }
      return { tabId: tab.id, count: result.length, elements: result };
    }

    case "click_element": {
      const tab = await resolveTab(params.tabId, config);
      ensureScriptableUrl(tab.url);
      const [{ result }] = await execScript({
        target: { tabId: tab.id },
        args: [
          params.ref || null,
          params.selector || null,
          params.text || null,
          params.x ?? null,
          params.y ?? null,
          params.button || "left",
          params.clickCount || 1,
          params.index || 0,
          highlight,
        ],
        func: (ref, selector, text, x, y, button, clickCount, index, doHighlight) => {
          function flash(el, cx, cy, label) {
            if (!doHighlight) return;
            // Move live AI cursor + fire ripple if overlay exists
            const ov = document.getElementById("__uab_live_overlay__")?.shadowRoot;
            if (ov) {
              const cur = ov.getElementById("uabCursor");
              const ctag = ov.getElementById("uabCursorTag");
              if (cur) {
                cur.classList.add("visible");
                cur.style.transform = `translate(${Math.round(cx)}px, ${Math.round(cy)}px)`;
              }
              if (ctag) ctag.textContent = label;
              const rip = document.createElement("div");
              rip.className = "ripple";
              rip.style.left = `${Math.round(cx)}px`;
              rip.style.top = `${Math.round(cy)}px`;
              ov.appendChild(rip);
              setTimeout(() => rip.remove(), 600);
            }
            const box = document.createElement("div");
            const rect = el ? el.getBoundingClientRect() : { left: cx - 12, top: cy - 12, width: 24, height: 24 };
            Object.assign(box.style, {
              position: "fixed",
              left: `${rect.left - 2}px`,
              top: `${rect.top - 2}px`,
              width: `${Math.max(rect.width + 4, 18)}px`,
              height: `${Math.max(rect.height + 4, 18)}px`,
              border: "2px solid #ef4444",
              borderRadius: "6px",
              boxShadow: "0 0 12px rgba(239,68,68,0.45)",
              pointerEvents: "none",
              zIndex: "2147483647",
              transition: "opacity 0.25s",
            });
            const tag = document.createElement("span");
            tag.textContent = label;
            Object.assign(tag.style, {
              position: "absolute",
              top: "-18px",
              left: "0",
              background: "#dc2626",
              color: "#fff",
              fontSize: "10px",
              fontFamily: "sans-serif",
              padding: "1px 5px",
              borderRadius: "4px",
              whiteSpace: "nowrap",
            });
            box.appendChild(tag);
            document.documentElement.appendChild(box);
            setTimeout(() => (box.style.opacity = "0"), 320);
            setTimeout(() => box.remove(), 580);
          }

          function deepQueryAll(root, sel, out = []) {
            try {
              for (const n of root.querySelectorAll(sel)) out.push(n);
            } catch {}
            for (const n of root.querySelectorAll("*")) {
              if (n.shadowRoot) deepQueryAll(n.shadowRoot, sel, out);
            }
            return out;
          }

          let el = null;
          if (ref && window.__UAB_REFS__?.[ref]) {
            el = window.__UAB_REFS__[ref];
            if (!el.isConnected) return { ok: false, error: `Ref '${ref}' is stale; call page_snapshot again.` };
          } else if (selector) {
            el = deepQueryAll(document, selector)[index] || null;
          } else if (text) {
            const target = text.trim().toLowerCase();
            const candidates = deepQueryAll(
              document,
              'a, button, input[type="submit"], input[type="button"], [role="button"], [role="link"], ytcp-icon-button, tp-yt-paper-icon-button, label, span, div'
            ).filter((node) => {
              const t = (node.innerText || node.value || node.getAttribute("aria-label") || "")
                .trim()
                .toLowerCase();
              if (!t) return false;
              const r = node.getBoundingClientRect();
              return r.width > 0 && r.height > 0 && (t === target || t.includes(target));
            });
            candidates.sort((a, b) => {
              const ta = (a.innerText || a.value || "").trim().toLowerCase();
              const tb = (b.innerText || b.value || "").trim().toLowerCase();
              if (ta === target && tb !== target) return -1;
              if (tb === target && ta !== target) return 1;
              return ta.length - tb.length;
            });
            el = candidates[index] || null;
          } else if (x != null && y != null) {
            el = document.elementFromPoint(x, y);
          }

          if (!el) return { ok: false, error: `Element not found (${ref || selector || text || `${x},${y}`})` };

          if (x == null || y == null) {
            try {
              el.scrollIntoView({ behavior: "instant", block: "center" });
            } catch {}
          }
          const rect = el.getBoundingClientRect();
          const cx = x != null ? x : Math.round(rect.left + rect.width / 2);
          const cy = y != null ? y : Math.round(rect.top + rect.height / 2);
          const btnCode = button === "right" ? 2 : button === "middle" ? 1 : 0;

          flash(el, cx, cy, button === "right" ? "AI: right-click" : clickCount === 2 ? "AI: dblclick" : "AI: click");
          try {
            el.focus?.();
          } catch {}

          // Safely dispatch click events (composed: true pierces Shadow DOM boundaries like YouTube Studio's <ytcp-icon-button>)
          const base = {
            bubbles: true,
            cancelable: true,
            composed: true,
            clientX: cx,
            clientY: cy,
            button: btnCode,
            detail: clickCount,
          };
          const tagName = el.tagName.toLowerCase();
          const labelText = (el.innerText || el.value || el.getAttribute("aria-label") || "").trim().slice(0, 100);
          try {
            for (let i = 1; i <= clickCount; i++) {
              const opts = { ...base, detail: i };
              el.dispatchEvent(new PointerEvent("pointerdown", opts));
              el.dispatchEvent(new MouseEvent("mousedown", opts));
              el.dispatchEvent(new PointerEvent("pointerup", opts));
              el.dispatchEvent(new MouseEvent("mouseup", opts));
              if (button === "left") {
                if (i === 1 && clickCount === 1) {
                  // For Shadow DOM custom elements (e.g. ytcp-icon-button), invoke click inside a microtask-safe try block
                  el.click();
                } else {
                  el.dispatchEvent(new MouseEvent("click", opts));
                }
              } else if (button === "right") {
                el.dispatchEvent(new MouseEvent("contextmenu", opts));
              } else {
                el.dispatchEvent(new MouseEvent("auxclick", opts));
              }
            }
            if (clickCount === 2 && button === "left") {
              el.dispatchEvent(new MouseEvent("dblclick", base));
            }
          } catch {}

          return {
            ok: true,
            tag: tagName,
            text: labelText,
            x: cx,
            y: cy,
            button,
            clickCount,
          };
        },
      });
      if (!result.ok) throw new Error(result.error);
      let diff = null;
      if (params.autoDiff !== false && !params._inBatch && config.permissions?.read) {
        await new Promise((r) => setTimeout(r, 120));
        try {
          diff = await withTimeout(
            handleAction("page_snapshot", { tabId: tab.id, diffOnly: true, viewportOnly: true }, config),
            2500,
            "click autoDiff"
          );
        } catch {}
      }
      return { tabId: tab.id, ...result, diff };
    }

    case "hover_element": {
      const tab = await resolveTab(params.tabId, config);
      ensureScriptableUrl(tab.url);
      const [{ result }] = await execScript({
        target: { tabId: tab.id },
        args: [params.ref || null, params.selector || null, params.text || null, params.x ?? null, params.y ?? null, params.index || 0, highlight],
        func: (ref, selector, text, x, y, index, doHighlight) => {
          let el = null;
          if (ref && window.__UAB_REFS__?.[ref]) el = window.__UAB_REFS__[ref];
          else if (selector) el = document.querySelectorAll(selector)[index] || null;
          else if (text) {
            const target = text.trim().toLowerCase();
            el =
              Array.from(document.querySelectorAll("a, button, li, span, div, [role='menuitem'], [role='button']")).find(
                (n) => {
                  const r = n.getBoundingClientRect();
                  const t = (n.innerText || n.getAttribute("aria-label") || "").trim().toLowerCase();
                  return r.width > 0 && r.height > 0 && (t === target || t.includes(target));
                }
              ) || null;
          } else if (x != null && y != null) {
            el = document.elementFromPoint(x, y);
          }

          if (!el) return { ok: false, error: "Target element for hover not found" };
          if (x == null || y == null) el.scrollIntoView({ behavior: "instant", block: "center" });
          const rect = el.getBoundingClientRect();
          const cx = x != null ? x : Math.round(rect.left + rect.width / 2);
          const cy = y != null ? y : Math.round(rect.top + rect.height / 2);

          if (doHighlight) {
            const box = document.createElement("div");
            Object.assign(box.style, {
              position: "fixed",
              left: `${rect.left - 2}px`,
              top: `${rect.top - 2}px`,
              width: `${rect.width + 4}px`,
              height: `${rect.height + 4}px`,
              border: "2px dashed #38bdf8",
              borderRadius: "6px",
              pointerEvents: "none",
              zIndex: "2147483647",
            });
            document.documentElement.appendChild(box);
            setTimeout(() => box.remove(), 450);
          }

          const opts = { bubbles: true, cancelable: true, clientX: cx, clientY: cy };
          el.dispatchEvent(new PointerEvent("pointerover", opts));
          el.dispatchEvent(new PointerEvent("pointerenter", { ...opts, bubbles: false }));
          el.dispatchEvent(new MouseEvent("mouseover", opts));
          el.dispatchEvent(new MouseEvent("mouseenter", { ...opts, bubbles: false }));
          el.dispatchEvent(new PointerEvent("pointermove", opts));
          el.dispatchEvent(new MouseEvent("mousemove", opts));

          return { ok: true, tag: el.tagName.toLowerCase(), x: cx, y: cy };
        },
      });
      if (!result.ok) throw new Error(result.error);
      return { tabId: tab.id, ...result };
    }

    case "mouse_action": {
      const tab = await resolveTab(params.tabId, config);
      ensureScriptableUrl(tab.url);
      const [{ result }] = await execScript({
        target: { tabId: tab.id },
        args: [
          params.action,
          params.x ?? null,
          params.y ?? null,
          params.selector || null,
          params.button || "left",
          params.deltaX || 0,
          params.deltaY || 300,
        ],
        func: (action, x, y, selector, button, deltaX, deltaY) => {
          let el = selector ? document.querySelector(selector) : null;
          let cx = x;
          let cy = y;
          if (el) {
            const r = el.getBoundingClientRect();
            if (cx == null) cx = Math.round(r.left + r.width / 2);
            if (cy == null) cy = Math.round(r.top + r.height / 2);
          } else {
            if (cx == null) cx = Math.round(window.innerWidth / 2);
            if (cy == null) cy = Math.round(window.innerHeight / 2);
            el = document.elementFromPoint(cx, cy) || document.body;
          }

          const btnCode = button === "right" ? 2 : button === "middle" ? 1 : 0;
          const opts = { bubbles: true, cancelable: true, clientX: cx, clientY: cy, button: btnCode };

          if (action === "move") {
            el.dispatchEvent(new PointerEvent("pointermove", opts));
            el.dispatchEvent(new MouseEvent("mousemove", opts));
          } else if (action === "down") {
            el.dispatchEvent(new PointerEvent("pointerdown", opts));
            el.dispatchEvent(new MouseEvent("mousedown", opts));
          } else if (action === "up") {
            el.dispatchEvent(new PointerEvent("pointerup", opts));
            el.dispatchEvent(new MouseEvent("mouseup", opts));
          } else if (action === "click") {
            el.dispatchEvent(new MouseEvent("mousedown", opts));
            el.dispatchEvent(new MouseEvent("mouseup", opts));
            el.dispatchEvent(new MouseEvent("click", opts));
          } else if (action === "dblclick") {
            el.dispatchEvent(new MouseEvent("dblclick", { ...opts, detail: 2 }));
          } else if (action === "contextmenu") {
            el.dispatchEvent(new MouseEvent("contextmenu", { ...opts, button: 2 }));
          } else if (action === "wheel") {
            el.dispatchEvent(new WheelEvent("wheel", { ...opts, deltaX, deltaY }));
            window.scrollBy({ left: deltaX, top: deltaY, behavior: "smooth" });
          }

          return { ok: true, action, tag: el.tagName.toLowerCase(), x: cx, y: cy };
        },
      });
      if (!result.ok) throw new Error(result.error);
      return { tabId: tab.id, ...result };
    }

    case "drag_and_drop": {
      const tab = await resolveTab(params.tabId, config);
      ensureScriptableUrl(tab.url);
      const [{ result }] = await execScript({
        target: { tabId: tab.id },
        args: [
          params.fromSelector || null,
          params.toSelector || null,
          params.fromX ?? null,
          params.fromY ?? null,
          params.toX ?? null,
          params.toY ?? null,
        ],
        func: (fromSelector, toSelector, fromX, fromY, toX, toY) => {
          const src = fromSelector ? document.querySelector(fromSelector) : document.elementFromPoint(fromX, fromY);
          const dst = toSelector ? document.querySelector(toSelector) : document.elementFromPoint(toX, toY);
          if (!src) return { ok: false, error: "Drag source element not found" };
          if (!dst) return { ok: false, error: "Drop target element not found" };

          const sr = src.getBoundingClientRect();
          const dr = dst.getBoundingClientRect();
          const sx = fromX != null ? fromX : Math.round(sr.left + sr.width / 2);
          const sy = fromY != null ? fromY : Math.round(sr.top + sr.height / 2);
          const dx = toX != null ? toX : Math.round(dr.left + dr.width / 2);
          const dy = toY != null ? toY : Math.round(dr.top + dr.height / 2);

          const dt = typeof DataTransfer !== "undefined" ? new DataTransfer() : undefined;
          src.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: sx, clientY: sy }));
          src.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: sx, clientY: sy }));
          src.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, clientX: sx, clientY: sy, dataTransfer: dt }));

          dst.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: dx, clientY: dy }));
          dst.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: dx, clientY: dy }));
          dst.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, clientX: dx, clientY: dy, dataTransfer: dt }));
          dst.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, clientX: dx, clientY: dy, dataTransfer: dt }));
          dst.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, clientX: dx, clientY: dy, dataTransfer: dt }));

          dst.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientX: dx, clientY: dy }));
          dst.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: dx, clientY: dy }));
          src.dispatchEvent(new DragEvent("dragend", { bubbles: true, clientX: dx, clientY: dy, dataTransfer: dt }));

          return { ok: true, from: { x: sx, y: sy }, to: { x: dx, y: dy } };
        },
      });
      if (!result.ok) throw new Error(result.error);
      return { tabId: tab.id, ...result };
    }

    case "select_option": {
      const tab = await resolveTab(params.tabId, config);
      ensureScriptableUrl(tab.url);
      const [{ result }] = await execScript({
        target: { tabId: tab.id },
        args: [params.ref || null, params.selector || null, params.value ?? null, params.label ?? null, params.index ?? null],
        func: (ref, selector, value, label, index) => {
          const sel = ref && window.__UAB_REFS__?.[ref] ? window.__UAB_REFS__[ref] : selector ? document.querySelector(selector) : null;
          if (!sel || sel.tagName.toLowerCase() !== "select") {
            return { ok: false, error: `<select> element not found: ${ref || selector}` };
          }
          let targetIdx = -1;
          const opts = Array.from(sel.options);
          if (value != null) targetIdx = opts.findIndex((o) => o.value === value);
          else if (label != null) targetIdx = opts.findIndex((o) => o.text.trim().toLowerCase() === label.trim().toLowerCase());
          else if (index != null) targetIdx = index;

          if (targetIdx < 0 || targetIdx >= opts.length) {
            return { ok: false, error: "Matching option not found in <select>" };
          }
          sel.selectedIndex = targetIdx;
          sel.dispatchEvent(new Event("input", { bubbles: true }));
          sel.dispatchEvent(new Event("change", { bubbles: true }));
          return { ok: true, selectedIndex: targetIdx, value: opts[targetIdx].value, label: opts[targetIdx].text };
        },
      });
      if (!result.ok) throw new Error(result.error);
      return { tabId: tab.id, ...result };
    }

    case "type_text": {
      const tab = await resolveTab(params.tabId, config);
      ensureScriptableUrl(tab.url);
      const [{ result }] = await execScript({
        target: { tabId: tab.id },
        args: [params.ref || null, params.selector || null, params.text, params.clear !== false, Boolean(params.pressEnter), highlight],
        func: (ref, selector, text, clear, pressEnter, doHighlight) => {
          let el = null;
          if (ref && window.__UAB_REFS__?.[ref]) {
            el = window.__UAB_REFS__[ref];
            if (!el.isConnected) return { ok: false, error: `Ref '${ref}' is stale; call page_snapshot again.` };
          } else if (selector) {
            el = document.querySelector(selector);
          }
          if (!el) return { ok: false, error: `Element not found: ${ref || selector}` };

          el.scrollIntoView({ behavior: "instant", block: "center" });
          el.focus();

          if (doHighlight) {
            const rect = el.getBoundingClientRect();
            const cx = Math.round(rect.left + rect.width / 2);
            const cy = Math.round(rect.top + rect.height / 2);
            const ov = document.getElementById("__uab_live_overlay__")?.shadowRoot;
            if (ov) {
              const cur = ov.getElementById("uabCursor");
              const ctag = ov.getElementById("uabCursorTag");
              if (cur) {
                cur.classList.add("visible");
                cur.style.transform = `translate(${cx}px, ${cy}px)`;
              }
              if (ctag) ctag.textContent = "AI: type";
            }
            const box = document.createElement("div");
            Object.assign(box.style, {
              position: "fixed",
              left: `${rect.left - 2}px`,
              top: `${rect.top - 2}px`,
              width: `${rect.width + 4}px`,
              height: `${rect.height + 4}px`,
              border: "2px solid #ef4444",
              borderRadius: "6px",
              pointerEvents: "none",
              zIndex: "2147483647",
            });
            document.documentElement.appendChild(box);
            setTimeout(() => box.remove(), 450);
          }

          if (el.isContentEditable) {
            if (clear) el.textContent = "";
            el.textContent = (clear ? "" : el.textContent) + text;
            el.dispatchEvent(new InputEvent("input", { bubbles: true, data: text }));
          } else if ("value" in el) {
            const proto =
              el.tagName === "TEXTAREA" ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
            const nextVal = clear ? text : (el.value || "") + text;
            if (setter) setter.call(el, nextVal);
            else el.value = nextVal;
            el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
          } else {
            return { ok: false, error: `Element is not editable: ${selector}` };
          }

          if (pressEnter) {
            const opts = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true };
            el.dispatchEvent(new KeyboardEvent("keydown", opts));
            el.dispatchEvent(new KeyboardEvent("keypress", opts));
            el.dispatchEvent(new KeyboardEvent("keyup", opts));
            if (el.form) el.form.requestSubmit?.();
          }

          return { ok: true, selector, valueLength: text.length };
        },
      });
      if (!result.ok) throw new Error(result.error);
      return { tabId: tab.id, ...result };
    }

    case "press_key": {
      const tab = await resolveTab(params.tabId, config);
      ensureScriptableUrl(tab.url);
      const [{ result }] = await execScript({
        target: { tabId: tab.id },
        args: [
          params.key,
          Boolean(params.ctrl),
          Boolean(params.shift),
          Boolean(params.alt),
          Boolean(params.meta),
          params.ref || null,
          params.selector || null,
          params.repeat || 1,
        ],
        func: (key, ctrlKey, shiftKey, altKey, metaKey, ref, selector, repeat) => {
          let target =
            ref && window.__UAB_REFS__?.[ref]
              ? window.__UAB_REFS__[ref]
              : selector
                ? document.querySelector(selector)
                : document.activeElement || document.body;
          if (!target) return { ok: false, error: `Target element not found: ${ref || selector}` };
          target.focus?.();

          const keyCodeMap = {
            Enter: 13,
            Escape: 27,
            Tab: 9,
            Backspace: 8,
            Delete: 46,
            ArrowUp: 38,
            ArrowDown: 40,
            ArrowLeft: 37,
            ArrowRight: 39,
            Home: 36,
            End: 35,
            PageUp: 33,
            PageDown: 34,
            " ": 32,
          };
          const code =
            key.length === 1 && /[a-z]/i.test(key)
              ? `Key${key.toUpperCase()}`
              : key.length === 1 && /\d/.test(key)
                ? `Digit${key}`
                : key === " "
                  ? "Space"
                  : key;
          const keyCode = keyCodeMap[key] || (key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0);

          const opts = {
            key,
            code,
            keyCode,
            which: keyCode,
            ctrlKey,
            shiftKey,
            altKey,
            metaKey,
            bubbles: true,
            cancelable: true,
          };

          for (let i = 0; i < repeat; i++) {
            target.dispatchEvent(new KeyboardEvent("keydown", opts));
            target.dispatchEvent(new KeyboardEvent("keypress", opts));
            target.dispatchEvent(new KeyboardEvent("keyup", opts));
          }

          if (key === "Enter" && target.form && !ctrlKey && !altKey) {
            target.form.requestSubmit?.();
          }

          return { ok: true, key, ctrlKey, shiftKey, altKey, metaKey, repeat, targetTag: target.tagName.toLowerCase() };
        },
      });
      if (!result.ok) throw new Error(result.error);
      return { tabId: tab.id, ...result };
    }

    case "scroll_page": {
      const tab = await resolveTab(params.tabId, config);
      ensureScriptableUrl(tab.url);
      const [{ result }] = await execScript({
        target: { tabId: tab.id },
        args: [params.direction || "down", params.amount || 600, params.selector || null],
        func: (direction, amount, selector) => {
          if (selector) {
            const el = document.querySelector(selector);
            if (!el) return { ok: false, error: `Element not found: ${selector}` };
            el.scrollIntoView({ behavior: "instant", block: "center" });
            return { ok: true, scrolledTo: selector };
          }
          if (direction === "top") window.scrollTo({ top: 0, behavior: "instant" });
          else if (direction === "bottom") window.scrollTo({ top: document.body.scrollHeight, behavior: "instant" });
          else if (direction === "up") window.scrollBy({ top: -Math.abs(amount), behavior: "instant" });
          else window.scrollBy({ top: Math.abs(amount), behavior: "instant" });
          return { ok: true, scrollY: Math.round(window.scrollY), scrollHeight: document.body.scrollHeight };
        },
      });
      if (!result.ok) throw new Error(result.error);
      return { tabId: tab.id, ...result };
    }

    case "wait_for_selector": {
      const tab = await resolveTab(params.tabId, config);
      ensureScriptableUrl(tab.url);
      const [{ result }] = await execScript({
        target: { tabId: tab.id },
        args: [params.selector, params.timeoutMs || 10000],
        func: (selector, timeoutMs) => {
          return new Promise((resolve) => {
            if (document.querySelector(selector)) {
              resolve({ found: true, selector });
              return;
            }
            const timer = setTimeout(() => {
              observer.disconnect();
              resolve({ found: false, selector, error: `Timed out waiting for ${selector}` });
            }, timeoutMs);

            const observer = new MutationObserver(() => {
              if (document.querySelector(selector)) {
                clearTimeout(timer);
                observer.disconnect();
                resolve({ found: true, selector });
              }
            });
            observer.observe(document.documentElement, { childList: true, subtree: true });
          });
        },
      });
      if (!result.found) throw new Error(result.error);
      return { tabId: tab.id, ...result };
    }

    case "get_console_logs": {
      const tab = await resolveTab(params.tabId, config);
      ensureScriptableUrl(tab.url);
      await ensureDebugHook(tab.id);
      const [{ result }] = await runInMainWorld(
        tab.id,
        (level, clear, limit) => {
          const store = window.__UNIVERSAL_AI_BRIDGE_DEBUG__;
          if (!store) return { attached: false, logs: [] };
          let logs = store.console;
          if (level && level !== "all") logs = logs.filter((l) => l.level === level);
          const sliced = logs.slice(-limit);
          if (clear) store.console = [];
          return { attached: true, attachedAt: store.attachedAt, count: sliced.length, logs: sliced };
        },
        [params.level || "all", Boolean(params.clear), params.limit || 50]
      );
      return { tabId: tab.id, ...result };
    }

    case "get_network_requests": {
      const tab = await resolveTab(params.tabId, config);
      ensureScriptableUrl(tab.url);
      await ensureDebugHook(tab.id);
      const [{ result }] = await runInMainWorld(
        tab.id,
        (failedOnly, clear, limit) => {
          const store = window.__UNIVERSAL_AI_BRIDGE_DEBUG__;
          if (!store) return { attached: false, requests: [] };
          let reqs = store.network;
          if (failedOnly) reqs = reqs.filter((r) => !r.ok || r.status >= 400 || r.status === 0);
          const sliced = reqs.slice(-limit);
          if (clear) store.network = [];
          return { attached: true, attachedAt: store.attachedAt, count: sliced.length, requests: sliced };
        },
        [Boolean(params.failedOnly), Boolean(params.clear), params.limit || 50]
      );
      return { tabId: tab.id, ...result };
    }

    case "execute_script": {
      const tab = await resolveTab(params.tabId, config);
      ensureScriptableUrl(tab.url);
      const [{ result }] = await runInMainWorld(
        tab.id,
        async (code) => {
          try {
            const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
            const fn = new AsyncFunction(code);
            const value = await fn();
            return { ok: true, value: value === undefined ? null : JSON.parse(JSON.stringify(value)) };
          } catch (err) {
            return { ok: false, error: err?.message || String(err) };
          }
        },
        [params.code]
      );
      if (!result.ok) throw new Error(result.error);
      return { tabId: tab.id, result: result.value };
    }

    case "chat_app": {
      if (!config.privacy?.allowMessagingApps) {
        throw new Error("Messaging Apps (WhatsApp/Messenger/Telegram) are disabled in Dashboard -> Privacy.");
      }

      const PLATFORM_URLS = {
        whatsapp: { url: "https://web.whatsapp.com", match: /web\.whatsapp\.com/i },
        messenger: { url: "https://www.messenger.com", match: /(messenger\.com|facebook\.com\/messages)/i },
        telegram: { url: "https://web.telegram.org/a/", match: /web\.telegram\.org/i },
      };

      const op = params.action || "list_chats";
      let platform = (params.platform || "auto").toLowerCase();

      async function findOrOpenChatTab(plat, openIfClosed) {
        const allTabs = await api.tabs.query({});
        if (params.tabId != null) {
          const t = await resolveTab(params.tabId, config);
          return t;
        }
        if (plat === "auto") {
          const activeTabs = await api.tabs.query({ active: true, lastFocusedWindow: true });
          const active = activeTabs[0];
          if (active) {
            for (const [key, cfg] of Object.entries(PLATFORM_URLS)) {
              if (cfg.match.test(active.url || "")) {
                platform = key;
                return active;
              }
            }
          }
          for (const t of allTabs) {
            for (const [key, cfg] of Object.entries(PLATFORM_URLS)) {
              if (cfg.match.test(t.url || "")) {
                platform = key;
                return t;
              }
            }
          }
          throw new Error(
            "No WhatsApp, Messenger, or Telegram tab is open. Pass platform: 'whatsapp' | 'messenger' | 'telegram' with openIfClosed: true."
          );
        }

        const pCfg = PLATFORM_URLS[plat];
        if (!pCfg) throw new Error(`Unsupported chat platform: ${plat}`);
        const existing = allTabs.find((t) => pCfg.match.test(t.url || ""));
        if (existing) {
          await api.windows.update(existing.windowId, { focused: true });
          await api.tabs.update(existing.id, { active: true });
          return existing;
        }
        if (!openIfClosed) {
          throw new Error(`${plat} tab is not open. Pass openIfClosed: true or action: 'open'.`);
        }
        const created = await api.tabs.create({ url: pCfg.url, active: true });
        await waitForTabLoad(created.id, 15000);
        await new Promise((r) => setTimeout(r, 1200));
        return await api.tabs.get(created.id);
      }

      const tab = await findOrOpenChatTab(platform, op === "open" || params.openIfClosed !== false);
      const blockReason = isDomainBlocked(tab.url, config);
      if (blockReason) throw new Error(`${blockReason}: ${tab.url}`);
      ensureScriptableUrl(tab.url);

      if (platform === "auto") {
        for (const [key, cfg] of Object.entries(PLATFORM_URLS)) {
          if (cfg.match.test(tab.url || "")) platform = key;
        }
      }

      if (op === "open") {
        return { ok: true, platform, tabId: tab.id, title: tab.title, url: tab.url };
      }

      const maskSensitive = Boolean(config.privacy?.maskSensitiveData);
      const [{ result }] = await execScript({
        target: { tabId: tab.id },
        args: [
          platform,
          op,
          params.contact || null,
          params.text || null,
          Math.min(Number(params.limit) || 20, 60),
          Boolean(params.dryRun),
        ],
        func: async (plat, action, contact, text, limit, dryRun) => {
          const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

          function isVis(el) {
            if (!el) return false;
            const st = window.getComputedStyle(el);
            if (st.display === "none" || st.visibility === "hidden" || st.opacity === "0") return false;
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          }

          // Lexical / Draft.js / React contenteditable-safe text insertion
          function insertRichText(el, str) {
            el.focus();
            try {
              const sel = window.getSelection();
              const range = document.createRange();
              range.selectNodeContents(el);
              range.collapse(false);
              sel.removeAllRanges();
              sel.addRange(range);
            } catch {}
            const ok = document.execCommand("insertText", false, str);
            if (!ok) {
              if ("value" in el) {
                el.value = (el.value || "") + str;
              } else {
                el.textContent = (el.textContent || "") + str;
              }
              el.dispatchEvent(new InputEvent("input", { bubbles: true, data: str, inputType: "insertText" }));
            }
          }

          function pressEnterOn(el) {
            const opts = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true };
            el.dispatchEvent(new KeyboardEvent("keydown", opts));
            el.dispatchEvent(new KeyboardEvent("keypress", opts));
            el.dispatchEvent(new KeyboardEvent("keyup", opts));
          }

          function findComposer() {
            const selectors =
              plat === "whatsapp"
                ? [
                    'footer div[contenteditable="true"][role="textbox"]',
                    'div[contenteditable="true"][data-tab="10"]',
                    'div[contenteditable="true"][aria-label*="Type a message" i]',
                    'div[contenteditable="true"][aria-placeholder*="Type a message" i]',
                  ]
                : plat === "messenger"
                  ? [
                      'div[contenteditable="true"][role="textbox"][aria-label*="Message" i]',
                      'div[contenteditable="true"][role="textbox"]',
                    ]
                  : [
                      '#editable-message-text',
                      '.input-message-input[contenteditable="true"]',
                      'div[contenteditable="true"][aria-label*="Message" i]',
                      'div[contenteditable="true"][role="textbox"]',
                    ];
            for (const s of selectors) {
              const nodes = Array.from(document.querySelectorAll(s)).filter(isVis);
              if (nodes.length) return nodes[nodes.length - 1];
            }
            return null;
          }

          function findSearchBox() {
            const selectors =
              plat === "whatsapp"
                ? [
                    'div[contenteditable="true"][data-tab="3"]',
                    'div[contenteditable="true"][aria-label*="Search" i]',
                    'input[aria-label*="Search" i]',
                  ]
                : plat === "messenger"
                  ? ['input[aria-label*="Search Messenger" i]', 'input[placeholder*="Search Messenger" i]', 'input[type="search"]']
                  : ['#telegram-search-input', 'input.input-search-input', 'input[placeholder*="Search" i]'];
            for (const s of selectors) {
              const el = Array.from(document.querySelectorAll(s)).find(isVis);
              if (el) return el;
            }
            return null;
          }

          function getChatItems() {
            const selectors =
              plat === "whatsapp"
                ? ['#pane-side [role="listitem"]', '#pane-side [role="row"]', '#pane-side [data-testid="cell-frame-container"]']
                : plat === "messenger"
                  ? ['[role="navigation"] [role="row"]', '[aria-label*="Chats" i] [role="row"]', '[role="grid"] [role="row"]']
                  : ['.chat-list .ListItem', '.chatlist a.chatlist-chat', '.ChatList .Chat'];
            for (const s of selectors) {
              const items = Array.from(document.querySelectorAll(s)).filter(isVis);
              if (items.length) return items;
            }
            return [];
          }

          async function openContactChat(name) {
            const target = name.trim().toLowerCase();
            function realClick(node) {
              const r = node.getBoundingClientRect();
              const cx = Math.round(r.left + r.width / 2);
              const cy = Math.round(r.top + r.height / 2);
              const opts = { bubbles: true, cancelable: true, clientX: cx, clientY: cy, button: 0 };
              node.dispatchEvent(new PointerEvent("pointerdown", opts));
              node.dispatchEvent(new MouseEvent("mousedown", opts));
              node.dispatchEvent(new PointerEvent("pointerup", opts));
              node.dispatchEvent(new MouseEvent("mouseup", opts));
              node.click();
            }

            // 1. Check already-visible chat list first
            const items = getChatItems();
            const direct = items.find((el) => (el.innerText || "").toLowerCase().includes(target));
            if (direct) {
              const clickTarget = direct.querySelector("span[title], a, [role='link'], [role='button']") || direct;
              clickTarget.scrollIntoView({ behavior: "instant", block: "center" });
              realClick(clickTarget);
              await sleep(550);
              return true;
            }
            // 2. Use platform search bar
            const search = findSearchBox();
            if (!search) return false;
            search.click();
            search.focus();
            if ("value" in search) {
              const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
              if (setter) setter.call(search, "");
              else search.value = "";
              search.dispatchEvent(new Event("input", { bubbles: true }));
            } else {
              document.execCommand("selectAll", false, null);
              document.execCommand("delete", false, null);
            }
            insertRichText(search, name);
            await sleep(750);

            const searchResults = getChatItems();
            const match =
              searchResults.find((el) => (el.innerText || "").toLowerCase().includes(target)) || searchResults[0];
            if (match) {
              (match.querySelector("a, [role='link'], [role='button']") || match).click();
              await sleep(450);
              return true;
            }
            // Fallback: press Enter on search
            pressEnterOn(search);
            await sleep(450);
            return true;
          }

          if (action === "list_chats") {
            const items = getChatItems().slice(0, limit);
            const chats = items.map((el, i) => {
              const lines = (el.innerText || "")
                .split(/\n+/)
                .map((s) => s.trim())
                .filter(Boolean);
              const title = lines[0] || "Unknown";
              const preview = lines.slice(1, 3).join(" · ").slice(0, 80);
              return { index: i + 1, name: title.slice(0, 50), preview };
            });
            return { ok: true, platform: plat, count: chats.length, chats };
          }

          if (action === "open_chat") {
            if (!contact) return { ok: false, error: "'contact' is required for open_chat." };
            const opened = await openContactChat(contact);
            if (!opened) return { ok: false, error: `Could not find chat for '${contact}' on ${plat}.` };
            return { ok: true, platform: plat, opened: contact };
          }

          if (action === "read_messages") {
            if (contact) await openContactChat(contact);
            const msgSelectors =
              plat === "whatsapp"
                ? ['[data-testid="msg-container"]', 'div.message-in, div.message-out']
                : plat === "messenger"
                  ? ['[role="main"] [role="row"]', '[data-scope="messages_table"] [role="row"]']
                  : ['.Message', '.message', '.bubbles-group .bubble'];
            let nodes = [];
            for (const s of msgSelectors) {
              const found = Array.from(document.querySelectorAll(s)).filter(isVis);
              if (found.length) {
                nodes = found;
                break;
              }
            }
            const recent = nodes.slice(-limit).map((el) => {
              const cls = (el.className || "").toString().toLowerCase();
              const isOut =
                cls.includes("message-out") ||
                cls.includes("own") ||
                cls.includes("is-out") ||
                Boolean(el.closest?.(".message-out, .own, .is-out"));
              const txt = (el.innerText || "").replace(/\n+/g, " | ").trim().slice(0, 260);
              return { dir: isOut ? "OUT" : "IN", text: txt };
            }).filter((m) => m.text);
            return { ok: true, platform: plat, count: recent.length, messages: recent };
          }

          if (action === "send_message") {
            if (!text) return { ok: false, error: "'text' is required for send_message." };
            if (contact) {
              const opened = await openContactChat(contact);
              if (!opened) return { ok: false, error: `Could not open chat '${contact}' on ${plat}.` };
            }
            const composer = findComposer();
            if (!composer) {
              return { ok: false, error: `Message input box not found on ${plat}. Open a chat first or pass 'contact'.` };
            }
            insertRichText(composer, text);
            await sleep(150);

            if (!dryRun) {
              // Try explicit Send button first, otherwise press Enter
              const sendSelectors =
                plat === "whatsapp"
                  ? ['button[aria-label="Send" i]', 'span[data-icon="send"]']
                  : plat === "messenger"
                    ? ['div[aria-label="Press enter to send" i]', 'button[aria-label*="Send" i]']
                    : ['button.send', 'button[aria-label*="Send" i]', 'button[title*="Send" i]'];
              let sent = false;
              for (const s of sendSelectors) {
                const btn = Array.from(document.querySelectorAll(s)).find(isVis);
                if (btn) {
                  (btn.closest("button, [role='button']") || btn).click();
                  sent = true;
                  break;
                }
              }
              if (!sent) pressEnterOn(composer);
            }
            return { ok: true, platform: plat, contact: contact || "(active chat)", sent: !dryRun, textLength: text.length };
          }

          if (action === "click_send_media") {
            await sleep(400);
            if (text) {
              const cap = Array.from(
                document.querySelectorAll('div[contenteditable="true"][aria-label*="caption" i], div[contenteditable="true"][role="textbox"]')
              ).find(isVis);
              if (cap) {
                insertRichText(cap, text);
                await sleep(150);
              }
            }
            const sendBtn = Array.from(
              document.querySelectorAll('div[role="button"][aria-label="Send" i], button[aria-label="Send" i], span[data-icon="send"], button.send')
            ).find(isVis);
            if (sendBtn && !dryRun) {
              (sendBtn.closest("button, [role='button']") || sendBtn).click();
              return { ok: true, platform: plat, mediaSent: true };
            }
            return { ok: true, platform: plat, mediaSent: false, note: "File attached; click Send if preview modal is open." };
          }

          return { ok: false, error: `Unknown chat_app action: ${action}` };
        },
      });

      if (!result.ok) throw new Error(result.error);
      if (maskSensitive && Array.isArray(result.messages)) {
        for (const m of result.messages) m.text = maskSensitiveText(m.text);
      }
      return { tabId: tab.id, ...result };
    }

    case "browser_utility": {
      const op = params.action;
      if (op === "history_search") {
        if (!config.permissions?.read) throw new Error("Permission 'read' is disabled.");
        const items = await api.history.search({
          text: params.query || "",
          maxResults: Math.min(Number(params.limit) || 15, 50),
        });
        return items.map((h) => ({
          title: h.title || "",
          url: isDomainBlocked(h.url, config) ? "[PROTECTED SITE]" : h.url,
          visitCount: h.visitCount,
          lastVisitTime: h.lastVisitTime ? new Date(h.lastVisitTime).toISOString() : undefined,
        }));
      }
      if (op === "bookmarks_search") {
        if (!config.permissions?.read) throw new Error("Permission 'read' is disabled.");
        const items = await api.bookmarks.search(params.query || "http");
        return items
          .filter((b) => b.url)
          .slice(0, Math.min(Number(params.limit) || 20, 50))
          .map((b) => ({ id: b.id, title: b.title || "", url: b.url }));
      }
      if (op === "bookmark_add") {
        const tab = params.url ? null : await resolveTab(params.tabId, config);
        const created = await api.bookmarks.create({
          title: params.title || tab?.title || params.url,
          url: params.url || tab?.url,
        });
        return { ok: true, id: created.id, title: created.title, url: created.url };
      }
      if (op === "set_zoom") {
        const tab = await resolveTab(params.tabId, config);
        const factor = Math.min(Math.max(Number(params.zoom) || 1.0, 0.25), 3.0);
        await api.tabs.setZoom(tab.id, factor);
        return { ok: true, tabId: tab.id, zoom: factor };
      }
      if (op === "window_state") {
        const tab = await resolveTab(params.tabId, config);
        const upd = {};
        if (params.state) upd.state = params.state; // normal | minimized | maximized | fullscreen
        if (params.width) upd.width = Number(params.width);
        if (params.height) upd.height = Number(params.height);
        const win = await api.windows.update(tab.windowId, upd);
        return { ok: true, windowId: win.id, state: win.state, width: win.width, height: win.height };
      }
      if (op === "new_window") {
        const opts = { focused: true };
        if (params.url) {
          const blockReason = isDomainBlocked(params.url, config);
          if (blockReason) throw new Error(`${blockReason}: ${params.url}`);
          opts.url = params.url;
        }
        const win = await api.windows.create(opts);
        return { ok: true, windowId: win.id, tabs: win.tabs?.length || 1 };
      }
      throw new Error(`Unknown browser_utility action: ${op}`);
    }

    case "manage_downloads": {
      if (!api.downloads) throw new Error("Downloads API is not available in this browser.");
      const op = params.action || "list";

      if (op === "download") {
        if (!params.url) throw new Error("'url' is required for download action.");
        const blockReason = isDomainBlocked(params.url, config);
        if (blockReason) throw new Error(`${blockReason}: ${params.url}`);
        const opts = {
          url: params.url,
          saveAs: Boolean(params.saveAs),
          conflictAction: "uniquify",
        };
        if (params.filename) opts.filename = params.filename;
        const downloadId = await api.downloads.download(opts);
        return { ok: true, downloadId, url: params.url };
      }

      if (op === "list") {
        const limit = Math.min(Number(params.limit) || 15, 50);
        const query = { orderBy: ["-startTime"], limit };
        if (params.state && params.state !== "all") query.state = params.state;
        const items = await api.downloads.search(query);
        return items.map((d) => ({
          id: d.id,
          state: d.state,
          filename: d.filename,
          url: d.url,
          bytesReceived: d.bytesReceived,
          totalBytes: d.totalBytes,
          paused: d.paused,
          error: d.error || undefined,
        }));
      }

      if (op === "wait") {
        const timeoutMs = Math.min(Number(params.timeoutMs) || 30000, 120000);
        let targetId = params.downloadId ?? null;
        if (targetId == null) {
          const recent = await api.downloads.search({ orderBy: ["-startTime"], limit: 1 });
          if (!recent.length) throw new Error("No recent downloads found to wait for.");
          targetId = recent[0].id;
        }
        const check = async () => {
          const [item] = await api.downloads.search({ id: targetId });
          return item || null;
        };
        const initial = await check();
        if (!initial) throw new Error(`Download #${targetId} not found.`);
        if (initial.state === "complete" || initial.state === "interrupted") {
          return {
            ok: initial.state === "complete",
            id: initial.id,
            state: initial.state,
            filename: initial.filename,
            totalBytes: initial.totalBytes,
            error: initial.error || undefined,
          };
        }
        return await new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            api.downloads.onChanged.removeListener(onChanged);
            reject(new Error(`Timed out after ${timeoutMs}ms waiting for download #${targetId}`));
          }, timeoutMs);
          async function onChanged(delta) {
            if (delta.id !== targetId || !delta.state) return;
            if (delta.state.current === "complete" || delta.state.current === "interrupted") {
              clearTimeout(timer);
              api.downloads.onChanged.removeListener(onChanged);
              const done = await check();
              resolve({
                ok: done?.state === "complete",
                id: targetId,
                state: done?.state || delta.state.current,
                filename: done?.filename || "",
                totalBytes: done?.totalBytes || 0,
                error: done?.error || undefined,
              });
            }
          }
          api.downloads.onChanged.addListener(onChanged);
        });
      }

      if (params.downloadId == null) throw new Error(`'downloadId' is required for '${op}'.`);
      if (op === "pause") {
        await api.downloads.pause(params.downloadId);
        return { ok: true, downloadId: params.downloadId, action: "pause" };
      }
      if (op === "resume") {
        await api.downloads.resume(params.downloadId);
        return { ok: true, downloadId: params.downloadId, action: "resume" };
      }
      if (op === "cancel") {
        await api.downloads.cancel(params.downloadId);
        return { ok: true, downloadId: params.downloadId, action: "cancel" };
      }
      if (op === "show") {
        api.downloads.show(params.downloadId);
        return { ok: true, downloadId: params.downloadId, action: "show" };
      }
      if (op === "erase") {
        await api.downloads.erase({ id: params.downloadId });
        return { ok: true, downloadId: params.downloadId, action: "erase" };
      }
      throw new Error(`Unknown manage_downloads action: ${op}`);
    }

    case "upload_file_direct": {
      const tab = await resolveTab(params.tabId, config);
      ensureScriptableUrl(tab.url);
      if (!api.debugger) {
        return { ok: false, unsupported: true, error: "debugger API unavailable in this browser" };
      }

      const files = Array.isArray(params.filePaths) ? params.filePaths : [];
      if (files.length === 0) throw new Error("No filePaths provided for direct upload.");

      const target = { tabId: tab.id };
      const sendCdp = (method, cmdParams = {}) =>
        withTimeout(
          new Promise((resolve, reject) => {
            api.debugger.sendCommand(target, method, cmdParams, (res) => {
              if (api.runtime.lastError) reject(new Error(api.runtime.lastError.message));
              else resolve(res);
            });
          }),
          DEBUGGER_TIMEOUT_MS,
          `CDP ${method}`
        );

      const attachCdp = () =>
        withTimeout(
          new Promise((resolve, reject) => {
            api.debugger.attach(target, "1.3", () => {
              if (api.runtime.lastError) reject(new Error(api.runtime.lastError.message));
              else resolve();
            });
          }),
          DEBUGGER_TIMEOUT_MS,
          "debugger.attach"
        );

      const detachCdp = () =>
        withTimeout(
          new Promise((resolve) => {
            api.debugger.detach(target, () => resolve());
          }),
          3000,
          "debugger.detach"
        ).catch(() => {});

      function getAttr(node, attrName) {
        const attrs = node.attributes || [];
        for (let i = 0; i < attrs.length; i += 2) {
          if (attrs[i]?.toLowerCase() === attrName.toLowerCase()) return attrs[i + 1] || "";
        }
        return "";
      }

      function findFileInputInTree(node, selectorHint) {
        if (!node) return null;
        if (node.nodeName === "INPUT" && getAttr(node, "type").toLowerCase() === "file") {
          if (!selectorHint) return node;
          const id = getAttr(node, "id");
          const name = getAttr(node, "name");
          const accept = getAttr(node, "accept");
          if (
            selectorHint === 'input[type="file"]' ||
            (id && selectorHint.includes(`#${id}`)) ||
            (name && selectorHint.includes(name)) ||
            (accept && selectorHint.includes(accept))
          ) {
            return node;
          }
        }
        if (Array.isArray(node.shadowRoots)) {
          for (const sr of node.shadowRoots) {
            const hit = findFileInputInTree(sr, selectorHint);
            if (hit) return hit;
          }
        }
        if (node.contentDocument) {
          const hit = findFileInputInTree(node.contentDocument, selectorHint);
          if (hit) return hit;
        }
        if (Array.isArray(node.children)) {
          for (const child of node.children) {
            const hit = findFileInputInTree(child, selectorHint);
            if (hit) return hit;
          }
        }
        return null;
      }

      await attachCdp();
      try {
        await sendCdp("DOM.enable");
        const { root } = await sendCdp("DOM.getDocument", { depth: -1, pierce: true });
        let nodeId = null;

        if (params.selector) {
          try {
            const q = await sendCdp("DOM.querySelector", { nodeId: root.nodeId, selector: params.selector });
            if (q?.nodeId) nodeId = q.nodeId;
          } catch {}
        }

        if (!nodeId) {
          const found = findFileInputInTree(root, params.selector || null) || findFileInputInTree(root, null);
          if (found) nodeId = found.nodeId;
        }

        if (!nodeId) {
          return {
            ok: false,
            notFound: true,
            error: params.selector
              ? `No <input type="file"> matched '${params.selector}'.`
              : 'No <input type="file"> found on page. Open the upload dialog first.',
          };
        }

        await sendCdp("DOM.setFileInputFiles", { nodeId, files });
        return {
          ok: true,
          method: "direct_disk_cdp",
          tabId: tab.id,
          nodeId,
          fileCount: files.length,
        };
      } finally {
        await detachCdp();
      }
    }

    case "upload_file_init": {
      const tab = await resolveTab(params.tabId, config);
      ensureScriptableUrl(tab.url);
      await execScript({
        target: { tabId: tab.id },
        args: [params.uploadId],
        func: (uploadId) => {
          if (!window.__UAB_UPLOADS__) window.__UAB_UPLOADS__ = {};
          window.__UAB_UPLOADS__[uploadId] = [];
        },
      });
      return { ok: true, tabId: tab.id, uploadId: params.uploadId };
    }

    case "upload_file_chunk": {
      const tab = await resolveTab(params.tabId, config);
      ensureScriptableUrl(tab.url);
      const [{ result }] = await execScript({
        target: { tabId: tab.id },
        args: [params.uploadId, params.chunkBase64],
        func: (uploadId, chunkBase64) => {
          if (!window.__UAB_UPLOADS__ || !window.__UAB_UPLOADS__[uploadId]) {
            return { ok: false, error: "Upload session not initialized" };
          }
          const bin = atob(chunkBase64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          window.__UAB_UPLOADS__[uploadId].push(bytes);
          return { ok: true, chunks: window.__UAB_UPLOADS__[uploadId].length };
        },
      });
      if (!result.ok) throw new Error(result.error);
      return { tabId: tab.id, ...result };
    }

    case "upload_file_commit": {
      const tab = await resolveTab(params.tabId, config);
      ensureScriptableUrl(tab.url);
      const [{ result }] = await execScript({
        target: { tabId: tab.id },
        args: [
          params.uploadId,
          params.fileName,
          params.mimeType || "application/octet-stream",
          params.selector || null,
          params.mode || "auto",
          highlight,
        ],
        func: (uploadId, fileName, mimeType, selector, mode, doHighlight) => {
          function deepQuery(root, sel) {
            const direct = root.querySelector(sel);
            if (direct) return direct;
            const all = root.querySelectorAll("*");
            for (const el of all) {
              if (el.shadowRoot) {
                const found = deepQuery(el.shadowRoot, sel);
                if (found) return found;
              }
            }
            return null;
          }

          function flashBox(el, label) {
            if (!doHighlight || !el) return;
            const rect = el.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return;
            const box = document.createElement("div");
            Object.assign(box.style, {
              position: "fixed",
              left: `${rect.left - 2}px`,
              top: `${rect.top - 2}px`,
              width: `${rect.width + 4}px`,
              height: `${rect.height + 4}px`,
              border: "2px solid #16a34a",
              borderRadius: "8px",
              boxShadow: "0 0 14px rgba(22,163,74,0.65)",
              pointerEvents: "none",
              zIndex: "2147483647",
            });
            const tag = document.createElement("span");
            tag.textContent = label;
            Object.assign(tag.style, {
              position: "absolute",
              top: "-18px",
              left: "0",
              background: "#16a34a",
              color: "#fff",
              fontSize: "10px",
              fontFamily: "sans-serif",
              padding: "1px 6px",
              borderRadius: "4px",
            });
            box.appendChild(tag);
            document.documentElement.appendChild(box);
            setTimeout(() => box.remove(), 650);
          }

          const chunks = window.__UAB_UPLOADS__?.[uploadId];
          if (!chunks) return { ok: false, error: "Upload session expired or missing" };
          delete window.__UAB_UPLOADS__[uploadId];

          const file = new File(chunks, fileName, { type: mimeType, lastModified: Date.now() });
          const dt = new DataTransfer();
          dt.items.add(file);

          // Resolve target element (piercing open Shadow DOMs like YouTube Studio)
          let target = selector ? deepQuery(document, selector) : null;
          if (!target && mode !== "drop") {
            target = deepQuery(document, 'input[type="file"]');
          }
          if (!target && mode === "drop") {
            target =
              deepQuery(document, '[role="dialog"], [draggable], .dropzone, #content, main') || document.body;
          }

          if (!target) {
            return {
              ok: false,
              error: selector
                ? `Upload target not found: ${selector}`
                : "No <input type='file'> found on page. Open the upload dialog first or pass a dropzone selector with mode='drop'.",
            };
          }

          const isFileInput =
            target.tagName.toLowerCase() === "input" && (target.type || "").toLowerCase() === "file";
          const useInput = mode === "input" || (mode === "auto" && isFileInput);

          if (useInput) {
            if (!isFileInput) {
              const nested = deepQuery(target, 'input[type="file"]');
              if (!nested) return { ok: false, error: `Element is not an <input type="file">: ${selector}` };
              target = nested;
            }
            target.files = dt.files;
            target.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
            target.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
            flashBox(target.parentElement || target, `AI: uploaded ${fileName}`);
            return { ok: true, method: "input", targetTag: target.tagName.toLowerCase(), fileCount: target.files.length };
          }

          // HTML5 Drag & Drop mode
          const rect = target.getBoundingClientRect();
          const cx = Math.round(rect.left + rect.width / 2);
          const cy = Math.round(rect.top + rect.height / 2);
          flashBox(target, `AI: dropped ${fileName}`);

          const evOpts = { bubbles: true, cancelable: true, composed: true, clientX: cx, clientY: cy, dataTransfer: dt };
          target.dispatchEvent(new DragEvent("dragenter", evOpts));
          target.dispatchEvent(new DragEvent("dragover", evOpts));
          target.dispatchEvent(new DragEvent("drop", evOpts));

          return { ok: true, method: "drop", targetTag: target.tagName.toLowerCase(), x: cx, y: cy };
        },
      });
      if (!result.ok) throw new Error(result.error);
      return { tabId: tab.id, ...result };
    }

    case "batch_actions": {
      const steps = Array.isArray(params.steps) ? params.steps : [];
      if (steps.length === 0) throw new Error("'steps' array cannot be empty.");
      const results = [];
      for (let i = 0; i < steps.length; i++) {
        const step = steps[i];
        if (step.action === "wait") {
          const ms = Math.min(Math.max(Number(step.ms) || 300, 50), 10000);
          await new Promise((r) => setTimeout(r, ms));
          results.push({ step: i + 1, action: "wait", ok: true, ms });
          continue;
        }
        const requiredPerm = ACTION_PERMISSION_MAP[step.action];
        if (requiredPerm && !config.permissions[requiredPerm]) {
          throw new Error(`Step ${i + 1} (${step.action}) blocked: permission '${requiredPerm}' disabled.`);
        }
        const merged = { ...step, tabId: step.tabId ?? params.tabId, _inBatch: true };
        const res = await handleAction(step.action, merged, config);
        results.push({ step: i + 1, action: step.action, ok: true });
      }
      let finalSnapshot = null;
      if (params.returnSnapshot !== false) {
        finalSnapshot = await handleAction(
          "page_snapshot",
          { tabId: params.tabId, diffOnly: Boolean(params.diffOnly) },
          config
        );
      }
      return { completed: results.length, results, snapshot: finalSnapshot };
    }

    case "take_screenshot": {
      const tab = await resolveTab(params.tabId, config);
      if (params.tabId != null) {
        await api.windows.update(tab.windowId, { focused: true });
        await api.tabs.update(tab.id, { active: true });
        await new Promise((r) => setTimeout(r, 80));
      }
      const fmt = params.format === "png" ? "png" : "jpeg";
      const opts = fmt === "jpeg" ? { format: "jpeg", quality: Math.min(Math.max(Number(params.quality) || 65, 20), 100) } : { format: "png" };
      const dataUrl = await api.tabs.captureVisibleTab(tab.windowId, opts);
      return { tabId: tab.id, title: tab.title, url: tab.url, format: fmt, dataUrl };
    }

    default:
      throw new Error(`Unknown action: ${action}`);
  }
}

// Dashboard Popup message API
api.runtime.onMessage.addListener((msg, _sender, sendResp) => {
  (async () => {
    if (msg.type === "get_state") {
      const config = await getConfig();
      const { activityLog = [] } = await api.storage.local.get("activityLog");
      sendResp({ state: connectionState, isWorking, currentAction, connectedAgents, config, activityLog });
    } else if (msg.type === "update_config") {
      const current = await getConfig();
      const nextEnabled = msg.enabled !== undefined ? msg.enabled : current.enabled;
      const nextPort = msg.port !== undefined ? Number(msg.port) || DEFAULT_CONFIG.port : current.port;
      const nextToken = msg.token !== undefined ? String(msg.token).trim() : current.token;
      const reconnectNeeded =
        nextPort !== current.port || nextEnabled !== current.enabled || nextToken !== current.token;

      await api.storage.local.set({
        enabled: nextEnabled,
        port: nextPort,
        token: nextToken,
        permissions: msg.permissions ? { ...current.permissions, ...msg.permissions } : current.permissions,
        privacy: msg.privacy ? { ...current.privacy, ...msg.privacy } : current.privacy,
        blockedDomains: msg.blockedDomains !== undefined ? msg.blockedDomains : current.blockedDomains,
        allowedDomains: msg.allowedDomains !== undefined ? msg.allowedDomains : current.allowedDomains,
      });

      if (reconnectNeeded) {
        disconnect(nextEnabled ? "connecting" : "paused");
        if (nextEnabled) connect();
      }
      sendResp({ ok: true });
    } else if (msg.type === "reconnect") {
      reconnectDelay = BASE_RECONNECT_MS;
      disconnect("connecting");
      connect(true);
      sendResp({ ok: true });
    } else if (msg.type === "clear_log") {
      await api.storage.local.set({ activityLog: [] });
      sendResp({ ok: true });
    }
  })();
  return true;
});

api.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME && (!ws || ws.readyState !== WebSocket.OPEN)) {
    connect(false);
  }
});

api.runtime.onStartup.addListener(() => {
  api.alarms.create(ALARM_NAME, { periodInMinutes: 1 });
  connect(false);
});
api.runtime.onInstalled.addListener(() => {
  api.alarms.create(ALARM_NAME, { periodInMinutes: 1 });
  connect(true);
});

connect(false);

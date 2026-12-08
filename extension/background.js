// Cross-browser WebExtension API (Chrome, Edge, Brave, Opera, Vivaldi, Arc, Firefox, Zen, LibreWolf, Safari)
const api = typeof globalThis.browser !== "undefined" ? globalThis.browser : globalThis.chrome;

const DEFAULT_CONFIG = {
  enabled: true,
  port: 18923,
  permissions: {
    read: true,       // list_tabs, get_page_content, query_elements
    screenshot: true, // take_screenshot
    interact: true,   // click_element, type_text, scroll_page, wait_for_selector
    navigate: true,   // open_tab, switch_tab, close_tab, navigate
    script: true,     // execute_script
  },
  privacy: {
    blockBankingSites: true,    // Block banking, payment & financial sites
    maskSensitiveData: true,    // Redact bank/card numbers & password values from page reads
  },
  blockedDomains: [],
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
  status: null, // always allowed when bridge is enabled
  list_tabs: "read",
  get_page_content: "read",
  query_elements: "read",
  take_screenshot: "screenshot",
  click_element: "interact",
  type_text: "interact",
  scroll_page: "interact",
  wait_for_selector: "interact",
  open_tab: "navigate",
  switch_tab: "navigate",
  close_tab: "navigate",
  navigate: "navigate",
  execute_script: "script",
};

const ALARM_NAME = "universal-bridge-keepalive";
const PING_INTERVAL_MS = 20000;
const RECONNECT_DELAY_MS = 3000;

let ws = null;
let pingTimer = null;
let reconnectTimer = null;
let connectionState = "disconnected"; // connected | connecting | disconnected | paused
let connectedAgents = [];

async function getConfig() {
  const stored = await api.storage.local.get([
    "enabled",
    "port",
    "permissions",
    "privacy",
    "blockedDomains",
  ]);
  return {
    enabled: stored.enabled !== undefined ? stored.enabled : DEFAULT_CONFIG.enabled,
    port: Number(stored.port) || DEFAULT_CONFIG.port,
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
  await api.storage.local.set({ activityLog: activityLog.slice(0, 30) });
}

function updateBadge(state) {
  connectionState = state;
  if (state === "connected") {
    api.action.setBadgeText({ text: "ON" });
    api.action.setBadgeBackgroundColor({ color: "#16a34a" });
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

async function connect() {
  const config = await getConfig();
  if (!config.enabled) {
    disconnect("paused");
    return;
  }

  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }

  stopTimers();
  updateBadge("connecting");

  const url = `ws://127.0.0.1:${config.port}`;
  try {
    ws = new WebSocket(url);
  } catch {
    updateBadge("disconnected");
    scheduleReconnect();
    return;
  }

  ws.onopen = () => {
    updateBadge("connected");
    try {
      ws.send(
        JSON.stringify({
          type: "hello",
          role: "extension",
          version: api.runtime.getManifest().version,
          userAgent: navigator.userAgent,
        })
      );
    } catch {}

    // Heartbeat ping keeps MV3 service worker active while WebSocket is open
    pingTimer = setInterval(() => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: "ping", ts: Date.now() }));
        } catch {}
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

    if (msg.type === "pong") return;

    if (msg.type === "agents_update" && Array.isArray(msg.agents)) {
      connectedAgents = msg.agents;
      return;
    }

    if (msg.type === "request" && msg.id != null) {
      const cfg = await getConfig();
      const agentName = msg.agentName || "MCP Agent";

      if (!cfg.enabled) {
        const errMsg = "Bridge is paused by user in Chrome Dashboard.";
        sendResponse(msg.id, null, errMsg);
        await addLog(agentName, msg.action, errMsg, false);
        return;
      }

      const requiredPerm = ACTION_PERMISSION_MAP[msg.action];
      if (requiredPerm && !cfg.permissions[requiredPerm]) {
        const errMsg = `Permission '${requiredPerm}' is disabled in Chrome Bridge Dashboard.`;
        sendResponse(msg.id, null, errMsg);
        await addLog(agentName, msg.action, errMsg, false);
        return;
      }

      try {
        const result = await handleAction(msg.action, msg.params || {}, cfg);
        sendResponse(msg.id, result, null);
        await addLog(agentName, msg.action, summarizeParams(msg.params), true);
      } catch (err) {
        const errMsg = err?.message || String(err);
        sendResponse(msg.id, null, errMsg);
        await addLog(agentName, msg.action, errMsg, false);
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
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, RECONNECT_DELAY_MS);
}

function sendResponse(id, result, error) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  try {
    ws.send(JSON.stringify({ type: "response", id, result, error }));
  } catch {}
}

function summarizeParams(params) {
  if (!params) return "";
  if (params.url) return params.url;
  if (params.selector) return params.selector;
  if (params.text) return params.text;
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

function isDomainBlocked(urlStr, config) {
  if (!urlStr) return false;
  if (config.privacy?.blockBankingSites && isBankingUrl(urlStr)) {
    return "Blocked by Banking & Financial Sites Guard (disable in Dashboard to allow)";
  }
  const blockedDomains = config.blockedDomains || [];
  if (blockedDomains.length === 0) return false;
  try {
    const hostname = new URL(urlStr).hostname.toLowerCase();
    const matched = blockedDomains.some((d) => {
      const clean = d.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
      if (!clean) return false;
      return hostname === clean || hostname.endsWith("." + clean);
    });
    if (matched) return `Blocked by custom domain blocklist (${hostname})`;
  } catch {}
  return false;
}

function maskSensitiveText(text) {
  if (!text || typeof text !== "string") return text;
  // Redact credit/debit card numbers & long bank account number sequences (13-19 digits, optionally grouped)
  let out = text.replace(/\b(?:\d[ -]*?){13,19}\b/g, "[REDACTED-FINANCIAL-NUMBER]");
  // Redact IBAN-like patterns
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
  if (!tab) {
    throw new Error("No active browser tab found.");
  }
  const blockReason = isDomainBlocked(tab.url, config);
  if (blockReason) {
    throw new Error(`${blockReason}: ${tab.url}`);
  }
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

async function handleAction(action, params, config) {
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
      const tab = await api.tabs.create({
        url: params.url,
        active: params.active !== false,
      });
      await waitForTabLoad(tab.id, 12000);
      const updated = await api.tabs.get(tab.id);
      return { id: updated.id, windowId: updated.windowId, title: updated.title, url: updated.url };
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
      return { id: updated.id, title: updated.title, url: updated.url, status: updated.status };
    }

    case "get_page_content": {
      const tab = await resolveTab(params.tabId, config);
      ensureScriptableUrl(tab.url);
      const maxLen = params.maxTextLength || 12000;
      const includeElements = params.includeElements !== false;
      const maskSensitive = Boolean(config.privacy?.maskSensitiveData);

      const [{ result }] = await api.scripting.executeScript({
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
              const tag = el.tagName.toLowerCase();
              const sel = `${tag}[name="${CSS.escape(name)}"]`;
              if (document.querySelectorAll(sel).length === 1) return sel;
            }
            const aria = el.getAttribute("aria-label");
            if (aria) {
              const tag = el.tagName.toLowerCase();
              const sel = `${tag}[aria-label="${CSS.escape(aria)}"]`;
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
                const siblings = Array.from(parent.children).filter(
                  (c) => c.tagName === cur.tagName
                );
                if (siblings.length > 1) {
                  part += `:nth-of-type(${siblings.indexOf(cur) + 1})`;
                }
              }
              parts.unshift(part);
              cur = parent;
            }
            return parts.join(" > ");
          }

          function isVisible(el) {
            const style = window.getComputedStyle(el);
            if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
              return false;
            }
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

          return {
            title: document.title,
            url: location.href,
            text,
            interactiveElements: elements,
          };
        },
      });

      if (maskSensitive) {
        result.text = maskSensitiveText(result.text);
      }
      return { tabId: tab.id, ...result };
    }

    case "query_elements": {
      const tab = await resolveTab(params.tabId, config);
      ensureScriptableUrl(tab.url);
      const maskSensitive = Boolean(config.privacy?.maskSensitiveData);

      const [{ result }] = await api.scripting.executeScript({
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
      const [{ result }] = await api.scripting.executeScript({
        target: { tabId: tab.id },
        args: [params.selector || null, params.text || null, params.index || 0],
        func: (selector, text, index) => {
          let el = null;
          if (selector) {
            const matches = document.querySelectorAll(selector);
            el = matches[index] || null;
          } else if (text) {
            const target = text.trim().toLowerCase();
            const candidates = Array.from(
              document.querySelectorAll(
                'a, button, input[type="submit"], input[type="button"], [role="button"], [role="link"], label, span, div'
              )
            ).filter((node) => {
              const t = (node.innerText || node.value || node.getAttribute("aria-label") || "")
                .trim()
                .toLowerCase();
              if (!t) return false;
              const rect = node.getBoundingClientRect();
              return rect.width > 0 && rect.height > 0 && (t === target || t.includes(target));
            });
            candidates.sort((a, b) => {
              const ta = (a.innerText || a.value || "").trim().toLowerCase();
              const tb = (b.innerText || b.value || "").trim().toLowerCase();
              if (ta === target && tb !== target) return -1;
              if (tb === target && ta !== target) return 1;
              return ta.length - tb.length;
            });
            el = candidates[index] || null;
          }

          if (!el) return { ok: false, error: `Element not found (${selector || text})` };
          el.scrollIntoView({ behavior: "instant", block: "center" });
          el.focus?.();
          el.click();
          return {
            ok: true,
            tag: el.tagName.toLowerCase(),
            text: (el.innerText || el.value || "").trim().slice(0, 100),
          };
        },
      });
      if (!result.ok) throw new Error(result.error);
      return { tabId: tab.id, ...result };
    }

    case "type_text": {
      const tab = await resolveTab(params.tabId, config);
      ensureScriptableUrl(tab.url);
      const [{ result }] = await api.scripting.executeScript({
        target: { tabId: tab.id },
        args: [params.selector, params.text, params.clear !== false, Boolean(params.pressEnter)],
        func: (selector, text, clear, pressEnter) => {
          const el = document.querySelector(selector);
          if (!el) return { ok: false, error: `Element not found: ${selector}` };

          el.scrollIntoView({ behavior: "instant", block: "center" });
          el.focus();

          if (el.isContentEditable) {
            if (clear) el.textContent = "";
            el.textContent = (clear ? "" : el.textContent) + text;
            el.dispatchEvent(new InputEvent("input", { bubbles: true, data: text }));
          } else if ("value" in el) {
            const proto =
              el.tagName === "TEXTAREA"
                ? window.HTMLTextAreaElement.prototype
                : window.HTMLInputElement.prototype;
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

    case "scroll_page": {
      const tab = await resolveTab(params.tabId, config);
      ensureScriptableUrl(tab.url);
      const [{ result }] = await api.scripting.executeScript({
        target: { tabId: tab.id },
        args: [params.direction || "down", params.amount || 600, params.selector || null],
        func: (direction, amount, selector) => {
          if (selector) {
            const el = document.querySelector(selector);
            if (!el) return { ok: false, error: `Element not found: ${selector}` };
            el.scrollIntoView({ behavior: "smooth", block: "center" });
            return { ok: true, scrolledTo: selector };
          }
          if (direction === "top") window.scrollTo({ top: 0, behavior: "smooth" });
          else if (direction === "bottom") window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
          else if (direction === "up") window.scrollBy({ top: -Math.abs(amount), behavior: "smooth" });
          else window.scrollBy({ top: Math.abs(amount), behavior: "smooth" });
          return { ok: true, scrollY: Math.round(window.scrollY), scrollHeight: document.body.scrollHeight };
        },
      });
      if (!result.ok) throw new Error(result.error);
      return { tabId: tab.id, ...result };
    }

    case "wait_for_selector": {
      const tab = await resolveTab(params.tabId, config);
      ensureScriptableUrl(tab.url);
      const [{ result }] = await api.scripting.executeScript({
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

    case "execute_script": {
      const tab = await resolveTab(params.tabId, config);
      ensureScriptableUrl(tab.url);
      const execFunc = async (code) => {
        try {
          const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
          const fn = new AsyncFunction(code);
          const value = await fn();
          return { ok: true, value: value === undefined ? null : JSON.parse(JSON.stringify(value)) };
        } catch (err) {
          return { ok: false, error: err?.message || String(err) };
        }
      };
      let execResults;
      try {
        execResults = await api.scripting.executeScript({
          target: { tabId: tab.id },
          world: "MAIN",
          args: [params.code],
          func: execFunc,
        });
      } catch {
        // Fallback for older Firefox/Safari builds without MAIN world support
        execResults = await api.scripting.executeScript({
          target: { tabId: tab.id },
          args: [params.code],
          func: execFunc,
        });
      }
      const [{ result }] = execResults;
      if (!result.ok) throw new Error(result.error);
      return { tabId: tab.id, result: result.value };
    }

    case "take_screenshot": {
      const tab = await resolveTab(params.tabId, config);
      if (params.tabId != null) {
        await api.windows.update(tab.windowId, { focused: true });
        await api.tabs.update(tab.id, { active: true });
        await new Promise((r) => setTimeout(r, 150));
      }
      const dataUrl = await api.tabs.captureVisibleTab(tab.windowId, { format: "png" });
      return { tabId: tab.id, title: tab.title, url: tab.url, dataUrl };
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
      sendResp({
        state: connectionState,
        connectedAgents,
        config,
        activityLog,
      });
    } else if (msg.type === "update_config") {
      const current = await getConfig();
      const nextEnabled = msg.enabled !== undefined ? msg.enabled : current.enabled;
      const nextPort = msg.port !== undefined ? Number(msg.port) || DEFAULT_CONFIG.port : current.port;
      const portChanged = nextPort !== current.port;
      const enabledChanged = nextEnabled !== current.enabled;

      await api.storage.local.set({
        enabled: nextEnabled,
        port: nextPort,
        permissions: msg.permissions ? { ...current.permissions, ...msg.permissions } : current.permissions,
        privacy: msg.privacy ? { ...current.privacy, ...msg.privacy } : current.privacy,
        blockedDomains: msg.blockedDomains !== undefined ? msg.blockedDomains : current.blockedDomains,
      });

      if (enabledChanged || portChanged) {
        disconnect(nextEnabled ? "connecting" : "paused");
        if (nextEnabled) connect();
      }
      sendResp({ ok: true });
    } else if (msg.type === "reconnect") {
      disconnect("connecting");
      connect();
      sendResp({ ok: true });
    } else if (msg.type === "clear_log") {
      await api.storage.local.set({ activityLog: [] });
      sendResp({ ok: true });
    }
  })();
  return true;
});

api.alarms.create(ALARM_NAME, { periodInMinutes: 0.5 });
api.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) connect();
});

api.runtime.onStartup.addListener(() => connect());
api.runtime.onInstalled.addListener(() => connect());

connect();

#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";

const PORT = Number(process.env.CHROME_BRIDGE_PORT || 18923);
const HOST = "127.0.0.1";
const REQUEST_TIMEOUT_MS = Number(process.env.CHROME_BRIDGE_TIMEOUT_MS || 25000);
const AUTH_TOKEN = (process.env.CHROME_BRIDGE_TOKEN || "").trim();

let localAgentName = process.env.CHROME_BRIDGE_AGENT_NAME || "MCP Agent";

function log(...args) {
  // Always log to stderr so stdout remains clean for MCP stdio JSON-RPC
  console.error("[chrome-bridge-mcp]", ...args);
}

function isAllowedOrigin(origin) {
  // Local Node.js MCP peer agents do not send an Origin header
  if (!origin) return true;
  // Allow only browser extension origins; block http:// and https:// web pages (CSWSH protection)
  return /^(chrome-extension|moz-extension|safari-web-extension|extension):\/\//i.test(origin);
}

// ---------------------------------------------------------------------------
// Multi-Agent Transport Layer (Auto Hub / Peer Relay)
// ---------------------------------------------------------------------------
let mode = "init"; // "hub" | "peer"
let wss = null;
let extensionSocket = null;
let extensionMeta = null;
let peerSocket = null;
let peerReconnectTimer = null;

// Hub state
const connectedPeerAgents = new Map(); // ws -> { name, connectedAt }
let hubReqCounter = 0;
const hubPending = new Map(); // hubReqId -> { resolve, reject, timer, peerWs, origId }

// Peer state
let peerReqCounter = 0;
const peerPending = new Map(); // peerReqId -> { resolve, reject, timer }

function getConnectedAgentNames() {
  const names = [localAgentName];
  for (const meta of connectedPeerAgents.values()) {
    names.push(meta.name);
  }
  return names;
}

function broadcastAgentsToExtension() {
  if (!extensionSocket || extensionSocket.readyState !== WebSocket.OPEN) return;
  try {
    extensionSocket.send(
      JSON.stringify({
        type: "agents_update",
        agents: getConnectedAgentNames(),
      })
    );
  } catch {}
}

function dispatchToExtensionFromHub({ action, params, agentName, timeoutMs, peerWs, origId }) {
  return new Promise((resolve, reject) => {
    if (!extensionSocket || extensionSocket.readyState !== WebSocket.OPEN) {
      const errMsg = `Browser extension is not connected to ws://${HOST}:${PORT}. Make sure your browser is open, Universal AI Browser Bridge is installed, and Bridge Power is ON.`;
      if (peerWs && peerWs.readyState === WebSocket.OPEN) {
        peerWs.send(JSON.stringify({ type: "agent_response", id: origId, error: errMsg }));
        resolve();
        return;
      }
      reject(new Error(errMsg));
      return;
    }

    const hubId = ++hubReqCounter;
    const timer = setTimeout(() => {
      hubPending.delete(hubId);
      const errMsg = `Timed out after ${timeoutMs}ms waiting for browser action: ${action}`;
      if (peerWs && peerWs.readyState === WebSocket.OPEN) {
        peerWs.send(JSON.stringify({ type: "agent_response", id: origId, error: errMsg }));
        resolve();
      } else {
        reject(new Error(errMsg));
      }
    }, timeoutMs);

    hubPending.set(hubId, { resolve, reject, timer, peerWs, origId });

    try {
      extensionSocket.send(
        JSON.stringify({
          type: "request",
          id: hubId,
          action,
          params,
          agentName: agentName || localAgentName,
        })
      );
    } catch (err) {
      clearTimeout(timer);
      hubPending.delete(hubId);
      if (peerWs && peerWs.readyState === WebSocket.OPEN) {
        peerWs.send(JSON.stringify({ type: "agent_response", id: origId, error: err.message }));
        resolve();
      } else {
        reject(err);
      }
    }
  });
}

function startHub() {
  mode = "hub";
  wss = new WebSocketServer({ host: HOST, port: PORT });

  wss.on("listening", () => {
    log(
      `Hub listening on ws://${HOST}:${PORT} (multi-agent ready, origin-protected${
        AUTH_TOKEN ? ", token-auth ON" : ""
      })`
    );
  });

  wss.on("error", (err) => {
    if (err.code === "EADDRINUSE") {
      log(`Port ${PORT} already hosted by another agent — switching to Peer Relay mode`);
      try {
        wss.close();
      } catch {}
      wss = null;
      startPeer();
    } else {
      log(`WebSocket Hub error: ${err.message}`);
    }
  });

  wss.on("connection", (ws, req) => {
    const remote = req.socket.remoteAddress;
    if (remote !== "127.0.0.1" && remote !== "::1" && remote !== "::ffff:127.0.0.1") {
      log(`Rejected non-local connection from ${remote}`);
      ws.close(1008, "Localhost only");
      return;
    }

    const origin = req.headers.origin;
    if (!isAllowedOrigin(origin)) {
      log(`Rejected disallowed WebSocket origin: ${origin}`);
      ws.close(1008, "Browser web origins not allowed");
      return;
    }

    let role = "unknown";
    let authenticated = !AUTH_TOKEN;

    ws.on("message", (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }

      if (msg.type === "ping") {
        try {
          ws.send(JSON.stringify({ type: "pong", ts: Date.now() }));
        } catch {}
        return;
      }

      if (msg.type === "hello") {
        if (AUTH_TOKEN && (msg.token || "").trim() !== AUTH_TOKEN) {
          log(`Rejected client with invalid auth token (role=${msg.role || "unknown"})`);
          ws.close(1008, "Invalid auth token");
          return;
        }
        authenticated = true;
        role = msg.role || "extension";
        if (role === "extension") {
          if (extensionSocket && extensionSocket !== ws) {
            try {
              extensionSocket.close(1000, "Replaced by newer extension connection");
            } catch {}
          }
          extensionSocket = ws;
          extensionMeta = {
            connectedAt: new Date().toISOString(),
            version: msg.version,
            userAgent: msg.userAgent,
          };
          log(`Browser extension connected (v${msg.version || "?"})`);
          broadcastAgentsToExtension();
        } else if (role === "agent") {
          connectedPeerAgents.set(ws, {
            name: msg.agentName || "Peer MCP Agent",
            connectedAt: new Date().toISOString(),
          });
          log(`Peer agent connected: ${msg.agentName || "Peer MCP Agent"}`);
          broadcastAgentsToExtension();
        }
        return;
      }

      if (!authenticated) {
        ws.close(1008, "Authentication required");
        return;
      }

      if (msg.type === "agent_rename" && role === "agent") {
        const entry = connectedPeerAgents.get(ws);
        if (entry && msg.agentName) {
          entry.name = msg.agentName;
          broadcastAgentsToExtension();
        }
        return;
      }

      if (msg.type === "response" && msg.id != null) {
        const pending = hubPending.get(msg.id);
        if (!pending) return;
        clearTimeout(pending.timer);
        hubPending.delete(msg.id);

        if (pending.peerWs) {
          if (pending.peerWs.readyState === WebSocket.OPEN) {
            pending.peerWs.send(
              JSON.stringify({
                type: "agent_response",
                id: pending.origId,
                result: msg.result,
                error: msg.error,
              })
            );
          }
          pending.resolve();
        } else {
          if (msg.error) pending.reject(new Error(msg.error));
          else pending.resolve(msg.result);
        }
        return;
      }

      if (msg.type === "agent_request" && msg.id != null) {
        if (msg.action === "__hub_status") {
          if (!extensionSocket || extensionSocket.readyState !== WebSocket.OPEN) {
            ws.send(
              JSON.stringify({
                type: "agent_response",
                id: msg.id,
                result: {
                  connected: false,
                  mode: "peer",
                  wsUrl: `ws://${HOST}:${PORT}`,
                  connectedAgents: getConnectedAgentNames(),
                  message: "Browser extension is not connected.",
                },
              })
            );
            return;
          }
          dispatchToExtensionFromHub({
            action: "status",
            params: {},
            agentName: msg.agentName,
            timeoutMs: msg.timeoutMs || REQUEST_TIMEOUT_MS,
            peerWs: null,
            origId: null,
          })
            .then((info) => {
              ws.send(
                JSON.stringify({
                  type: "agent_response",
                  id: msg.id,
                  result: {
                    connected: true,
                    mode: "peer",
                    wsUrl: `ws://${HOST}:${PORT}`,
                    connectedAgents: getConnectedAgentNames(),
                    meta: extensionMeta,
                    ...info,
                  },
                })
              );
            })
            .catch((err) => {
              ws.send(
                JSON.stringify({
                  type: "agent_response",
                  id: msg.id,
                  error: err.message,
                })
              );
            });
          return;
        }

        dispatchToExtensionFromHub({
          action: msg.action,
          params: msg.params || {},
          agentName: msg.agentName || connectedPeerAgents.get(ws)?.name || "Peer Agent",
          timeoutMs: msg.timeoutMs || REQUEST_TIMEOUT_MS,
          peerWs: ws,
          origId: msg.id,
        }).catch(() => {});
      }
    });

    ws.on("close", () => {
      if (extensionSocket === ws) {
        extensionSocket = null;
        extensionMeta = null;
        log("Browser extension disconnected");
        for (const [id, pending] of hubPending.entries()) {
          clearTimeout(pending.timer);
          if (pending.peerWs && pending.peerWs.readyState === WebSocket.OPEN) {
            pending.peerWs.send(
              JSON.stringify({
                type: "agent_response",
                id: pending.origId,
                error: "Browser extension disconnected during command",
              })
            );
            pending.resolve();
          } else {
            pending.reject(new Error("Browser extension disconnected during command"));
          }
          hubPending.delete(id);
        }
      }
      if (connectedPeerAgents.has(ws)) {
        const info = connectedPeerAgents.get(ws);
        connectedPeerAgents.delete(ws);
        log(`Peer agent disconnected: ${info.name}`);
        broadcastAgentsToExtension();
      }
    });

    ws.on("error", (err) => {
      log("Socket error:", err.message);
    });
  });
}

function startPeer() {
  mode = "peer";
  if (peerReconnectTimer) {
    clearTimeout(peerReconnectTimer);
    peerReconnectTimer = null;
  }

  const ws = new WebSocket(`ws://${HOST}:${PORT}`);
  peerSocket = ws;

  ws.on("open", () => {
    log(`Connected to Hub as Peer Agent (${localAgentName})`);
    ws.send(
      JSON.stringify({
        type: "hello",
        role: "agent",
        agentName: localAgentName,
        token: AUTH_TOKEN || undefined,
      })
    );
  });

  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (msg.type === "agent_response" && msg.id != null) {
      const pending = peerPending.get(msg.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      peerPending.delete(msg.id);
      if (msg.error) pending.reject(new Error(msg.error));
      else pending.resolve(msg.result);
    }
  });

  ws.on("close", () => {
    if (peerSocket === ws) peerSocket = null;
    for (const [id, pending] of peerPending.entries()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("Disconnected from Browser Bridge Hub"));
      peerPending.delete(id);
    }
    peerReconnectTimer = setTimeout(() => {
      peerReconnectTimer = null;
      startHub();
    }, 1500);
  });

  ws.on("error", () => {});
}

function sendCommand(action, params = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
  if (mode === "hub") {
    return dispatchToExtensionFromHub({
      action,
      params,
      agentName: localAgentName,
      timeoutMs,
      peerWs: null,
      origId: null,
    });
  }

  return new Promise((resolve, reject) => {
    if (!peerSocket || peerSocket.readyState !== WebSocket.OPEN) {
      reject(new Error(`Not connected to Browser Bridge Hub at ws://${HOST}:${PORT}.`));
      return;
    }
    const id = ++peerReqCounter;
    const timer = setTimeout(() => {
      peerPending.delete(id);
      reject(new Error(`Timed out after ${timeoutMs}ms waiting for Hub response: ${action}`));
    }, timeoutMs);

    peerPending.set(id, { resolve, reject, timer });
    peerSocket.send(
      JSON.stringify({
        type: "agent_request",
        id,
        action,
        params,
        agentName: localAgentName,
        timeoutMs,
      })
    );
  });
}

function textResult(data) {
  const text = typeof data === "string" ? data : JSON.stringify(data, null, 2);
  return { content: [{ type: "text", text }] };
}

function errorResult(err) {
  return {
    content: [{ type: "text", text: `Error: ${err?.message || String(err)}` }],
    isError: true,
  };
}

startHub();

const server = new McpServer({
  name: "chrome-bridge-mcp",
  version: "2.0.0",
});

server.server.oninitialized = () => {
  const clientInfo = server.server.getClientVersion?.();
  if (clientInfo?.name && !process.env.CHROME_BRIDGE_AGENT_NAME) {
    localAgentName = clientInfo.name;
    log(`Identified MCP client: ${localAgentName}`);
    if (mode === "hub") {
      broadcastAgentsToExtension();
    } else if (peerSocket && peerSocket.readyState === WebSocket.OPEN) {
      peerSocket.send(JSON.stringify({ type: "agent_rename", agentName: localAgentName }));
    }
  }
};

// --- 1. Status ---
server.tool(
  "browser_status",
  "Check browser extension connection, active permissions, privacy mode, connected AI agents, and active tab summary.",
  {},
  async () => {
    try {
      if (mode === "peer") {
        return textResult(await sendCommand("__hub_status", {}));
      }
      if (!extensionSocket || extensionSocket.readyState !== WebSocket.OPEN) {
        return textResult({
          connected: false,
          mode: "hub",
          wsUrl: `ws://${HOST}:${PORT}`,
          connectedAgents: getConnectedAgentNames(),
          message: "Browser extension is not connected.",
        });
      }
      const info = await sendCommand("status");
      return textResult({
        connected: true,
        mode: "hub",
        wsUrl: `ws://${HOST}:${PORT}`,
        connectedAgents: getConnectedAgentNames(),
        meta: extensionMeta,
        ...info,
      });
    } catch (err) {
      return errorResult(err);
    }
  }
);

// --- 2-6. Tabs & Navigation ---
server.tool(
  "list_tabs",
  "List all open browser tabs across all windows (id, windowId, title, url, active, status).",
  {},
  async () => {
    try {
      return textResult(await sendCommand("list_tabs"));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  "open_tab",
  "Open a new browser tab at the given URL.",
  {
    url: z.string().url().describe("The URL to open in a new tab."),
    active: z.boolean().optional().default(true).describe("Whether to focus the new tab."),
  },
  async ({ url, active }) => {
    try {
      return textResult(await sendCommand("open_tab", { url, active }));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  "switch_tab",
  "Activate and focus a specific browser tab by its tabId.",
  {
    tabId: z.number().int().describe("The browser tab ID to focus."),
  },
  async ({ tabId }) => {
    try {
      return textResult(await sendCommand("switch_tab", { tabId }));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  "close_tab",
  "Close a browser tab by its tabId.",
  {
    tabId: z.number().int().describe("The browser tab ID to close."),
  },
  async ({ tabId }) => {
    try {
      return textResult(await sendCommand("close_tab", { tabId }));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  "navigate",
  "Navigate the active tab (or specified tabId) to a URL, or go back/forward/reload.",
  {
    url: z.string().optional().describe("URL to navigate to."),
    action: z.enum(["goto", "back", "forward", "reload"]).optional().default("goto"),
    tabId: z.number().int().optional().describe("Target tab ID (defaults to active tab)."),
    waitForLoad: z.boolean().optional().default(true).describe("Wait until the page finishes loading."),
  },
  async (params) => {
    try {
      return textResult(await sendCommand("navigate", params));
    } catch (err) {
      return errorResult(err);
    }
  }
);

// --- 7-9. Observation & Screenshot ---
server.tool(
  "get_page_content",
  "Read the visible text, title, URL, and interactive elements (buttons, inputs, links with selectors) of a tab.",
  {
    tabId: z.number().int().optional().describe("Target tab ID (defaults to active tab)."),
    maxTextLength: z.number().int().optional().default(12000).describe("Max characters of page text to return."),
    includeElements: z.boolean().optional().default(true).describe("Include list of interactive elements."),
  },
  async (params) => {
    try {
      return textResult(await sendCommand("get_page_content", params));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  "query_elements",
  "Find elements matching a CSS selector and return their text, attributes, visibility, and bounding box.",
  {
    selector: z.string().describe("CSS selector to query."),
    tabId: z.number().int().optional().describe("Target tab ID (defaults to active tab)."),
    limit: z.number().int().optional().default(25).describe("Maximum number of elements to return."),
  },
  async (params) => {
    try {
      return textResult(await sendCommand("query_elements", params));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  "take_screenshot",
  "Capture a PNG screenshot of the currently visible tab so the agent can visually inspect it.",
  {
    tabId: z.number().int().optional().describe("Optional tab ID to focus before capturing."),
  },
  async (params) => {
    try {
      const res = await sendCommand("take_screenshot", params);
      const base64 = res.dataUrl.replace(/^data:image\/png;base64,/, "");
      return {
        content: [
          { type: "image", data: base64, mimeType: "image/png" },
          { type: "text", text: `Captured screenshot of tab ${res.tabId}: ${res.title} (${res.url})` },
        ],
      };
    } catch (err) {
      return errorResult(err);
    }
  }
);

// --- 10-16. Full Mouse Controls ---
server.tool(
  "click_element",
  "Click an element by CSS selector, visible text, or (x, y) viewport coordinates. Supports left/right/middle click and double-click.",
  {
    selector: z.string().optional().describe("CSS selector of the element to click."),
    text: z.string().optional().describe("Visible text to match if selector is not provided."),
    x: z.number().optional().describe("Viewport X coordinate to click if selector/text not provided."),
    y: z.number().optional().describe("Viewport Y coordinate to click if selector/text not provided."),
    button: z.enum(["left", "right", "middle"]).optional().default("left").describe("Mouse button."),
    clickCount: z.number().int().min(1).max(3).optional().default(1).describe("1 for single click, 2 for double click."),
    index: z.number().int().optional().default(0).describe("Match index if multiple elements match."),
    tabId: z.number().int().optional().describe("Target tab ID (defaults to active tab)."),
  },
  async (params) => {
    try {
      if (!params.selector && !params.text && (params.x == null || params.y == null)) {
        return errorResult(new Error("Provide 'selector', 'text', or both 'x' and 'y' coordinates."));
      }
      return textResult(await sendCommand("click_element", params));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  "hover_element",
  "Move/hover the mouse pointer over an element (by selector, visible text, or x/y coordinates) to reveal hover menus or tooltips.",
  {
    selector: z.string().optional().describe("CSS selector of element to hover."),
    text: z.string().optional().describe("Visible text of element to hover."),
    x: z.number().optional().describe("Viewport X coordinate."),
    y: z.number().optional().describe("Viewport Y coordinate."),
    index: z.number().int().optional().default(0),
    tabId: z.number().int().optional(),
  },
  async (params) => {
    try {
      if (!params.selector && !params.text && (params.x == null || params.y == null)) {
        return errorResult(new Error("Provide 'selector', 'text', or both 'x' and 'y' coordinates."));
      }
      return textResult(await sendCommand("hover_element", params));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  "mouse_action",
  "Low-level mouse control at (x, y) coordinates or CSS selector: move, down, up, click, dblclick, contextmenu (right-click), or wheel scroll.",
  {
    action: z.enum(["move", "down", "up", "click", "dblclick", "contextmenu", "wheel"]).describe("Mouse event action."),
    x: z.number().optional().describe("Viewport X coordinate."),
    y: z.number().optional().describe("Viewport Y coordinate."),
    selector: z.string().optional().describe("Optional CSS selector (uses element center if x/y omitted)."),
    button: z.enum(["left", "right", "middle"]).optional().default("left"),
    deltaX: z.number().optional().default(0).describe("Horizontal wheel delta for 'wheel' action."),
    deltaY: z.number().optional().default(300).describe("Vertical wheel delta for 'wheel' action."),
    tabId: z.number().int().optional(),
  },
  async (params) => {
    try {
      return textResult(await sendCommand("mouse_action", params));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  "drag_and_drop",
  "Drag from a source element/coordinates and drop onto a target element/coordinates (dispatches Pointer, Mouse, and HTML5 Drag events).",
  {
    fromSelector: z.string().optional().describe("Source CSS selector."),
    toSelector: z.string().optional().describe("Destination CSS selector."),
    fromX: z.number().optional().describe("Source viewport X coordinate."),
    fromY: z.number().optional().describe("Source viewport Y coordinate."),
    toX: z.number().optional().describe("Destination viewport X coordinate."),
    toY: z.number().optional().describe("Destination viewport Y coordinate."),
    tabId: z.number().int().optional(),
  },
  async (params) => {
    try {
      return textResult(await sendCommand("drag_and_drop", params));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  "select_option",
  "Select an option in an HTML <select> dropdown by value, visible label, or index.",
  {
    selector: z.string().describe("CSS selector of the <select> element."),
    value: z.string().optional().describe("Option value attribute."),
    label: z.string().optional().describe("Visible option text."),
    index: z.number().int().optional().describe("0-based option index."),
    tabId: z.number().int().optional(),
  },
  async (params) => {
    try {
      return textResult(await sendCommand("select_option", params));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  "scroll_page",
  "Scroll the page up, down, to top/bottom, or scroll a specific element into view.",
  {
    direction: z.enum(["down", "up", "top", "bottom"]).optional().default("down"),
    amount: z.number().int().optional().default(600).describe("Pixels to scroll for up/down."),
    selector: z.string().optional().describe("If provided, scroll this element into view."),
    tabId: z.number().int().optional(),
  },
  async (params) => {
    try {
      return textResult(await sendCommand("scroll_page", params));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  "wait_for_selector",
  "Wait until an element matching a CSS selector appears in the DOM.",
  {
    selector: z.string().describe("CSS selector to wait for."),
    timeoutMs: z.number().int().optional().default(10000).describe("Maximum wait time in milliseconds."),
    tabId: z.number().int().optional(),
  },
  async (params) => {
    try {
      const timeout = Math.max(REQUEST_TIMEOUT_MS, (params.timeoutMs || 10000) + 3000);
      return textResult(await sendCommand("wait_for_selector", params, timeout));
    } catch (err) {
      return errorResult(err);
    }
  }
);

// --- 17-18. Full Keyboard Controls ---
server.tool(
  "type_text",
  "Fill or type text into an input, textarea, or contenteditable element (compatible with React/Vue/Angular).",
  {
    selector: z.string().describe("CSS selector of the input/textarea/contenteditable element."),
    text: z.string().describe("Text to enter."),
    clear: z.boolean().optional().default(true).describe("Clear existing value before typing."),
    pressEnter: z.boolean().optional().default(false).describe("Dispatch Enter key press after typing."),
    tabId: z.number().int().optional(),
  },
  async (params) => {
    try {
      return textResult(await sendCommand("type_text", params));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  "press_key",
  "Press any keyboard key or shortcut combination (e.g. Enter, Escape, Tab, ArrowDown, Backspace, or Ctrl+K / Ctrl+A / Shift+Tab).",
  {
    key: z.string().describe("Key name (e.g. 'Enter', 'Escape', 'Tab', 'ArrowDown', 'Backspace', 'a', 'k')."),
    ctrl: z.boolean().optional().default(false).describe("Hold Ctrl modifier."),
    shift: z.boolean().optional().default(false).describe("Hold Shift modifier."),
    alt: z.boolean().optional().default(false).describe("Hold Alt modifier."),
    meta: z.boolean().optional().default(false).describe("Hold Meta/Cmd/Win modifier."),
    selector: z.string().optional().describe("Optional CSS selector to focus before pressing the key."),
    repeat: z.number().int().min(1).max(20).optional().default(1).describe("Number of times to press the key."),
    tabId: z.number().int().optional(),
  },
  async (params) => {
    try {
      return textResult(await sendCommand("press_key", params));
    } catch (err) {
      return errorResult(err);
    }
  }
);

// --- 19-20. Developer Debugging (Console & Network) ---
server.tool(
  "get_console_logs",
  "Capture and return browser console logs, warnings, and uncaught JS errors from a tab (auto-attaches lightweight listener on first call).",
  {
    tabId: z.number().int().optional().describe("Target tab ID (defaults to active tab)."),
    level: z.enum(["all", "log", "info", "warn", "error"]).optional().default("all"),
    clear: z.boolean().optional().default(false).describe("Clear captured logs after reading."),
    limit: z.number().int().optional().default(50).describe("Max log entries to return."),
  },
  async (params) => {
    try {
      return textResult(await sendCommand("get_console_logs", params));
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.tool(
  "get_network_requests",
  "Capture and return fetch/XHR network requests (URL, method, status, duration, error) from a tab (auto-attaches listener on first call).",
  {
    tabId: z.number().int().optional().describe("Target tab ID (defaults to active tab)."),
    failedOnly: z.boolean().optional().default(false).describe("Only return failed requests (status >= 400 or network error)."),
    clear: z.boolean().optional().default(false).describe("Clear captured requests after reading."),
    limit: z.number().int().optional().default(50).describe("Max request entries to return."),
  },
  async (params) => {
    try {
      return textResult(await sendCommand("get_network_requests", params));
    } catch (err) {
      return errorResult(err);
    }
  }
);

// --- 21. Custom JavaScript ---
server.tool(
  "execute_script",
  "Execute custom JavaScript code inside a tab's page context and return its JSON-serializable result.",
  {
    code: z.string().describe("JavaScript function body to execute (use 'return ...' to return a value)."),
    tabId: z.number().int().optional().describe("Target tab ID (defaults to active tab)."),
  },
  async (params) => {
    try {
      return textResult(await sendCommand("execute_script", params));
    } catch (err) {
      return errorResult(err);
    }
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
log("Universal MCP stdio server v2.0.0 started (21 tools)");

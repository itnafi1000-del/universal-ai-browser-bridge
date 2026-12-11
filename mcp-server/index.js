#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";

const PORT = Number(process.env.CHROME_BRIDGE_PORT || 18923);
const HOST = "127.0.0.1";
const REQUEST_TIMEOUT_MS = Number(process.env.CHROME_BRIDGE_TIMEOUT_MS || 25000);
const HUB_PING_INTERVAL_MS = Number(process.env.CHROME_BRIDGE_PING_INTERVAL_MS || 15000);
const HUB_PONG_TIMEOUT_MS = Number(process.env.CHROME_BRIDGE_PONG_TIMEOUT_MS || 5000);
const MAX_UPLOAD_MB = Number(process.env.CHROME_BRIDGE_MAX_UPLOAD_MB || 150);
const UPLOAD_CHUNK_BYTES = 2 * 1024 * 1024; // 2 MB chunks for smooth large-video transfers
const AUTH_TOKEN = (process.env.CHROME_BRIDGE_TOKEN || "").trim();
// Token-saving tool profiles: "full" (all 24), "automation" (15), "core" (10 essential tools)
const PROFILE = (process.env.CHROME_BRIDGE_PROFILE || "full").trim().toLowerCase();
const CORE_TOOLS = new Set([
  "browser_status",
  "list_tabs",
  "open_tab",
  "switch_tab",
  "close_tab",
  "navigate",
  "page_snapshot",
  "copy_content",
  "click_element",
  "type_text",
  "batch_actions",
  "upload_file",
  "manage_downloads",
  "chat_app",
  "take_screenshot",
]);
const AUTOMATION_TOOLS = new Set([
  ...CORE_TOOLS,
  "switch_tab",
  "close_tab",
  "press_key",
  "hover_element",
  "select_option",
  "scroll_page",
  "wait_for_selector",
]);

function isToolEnabled(name) {
  if (PROFILE === "core") return CORE_TOOLS.has(name);
  if (PROFILE === "automation") return AUTOMATION_TOOLS.has(name);
  return true;
}

const MIME_MAP = {
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
  ".avi": "video/x-msvideo",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".pdf": "application/pdf",
  ".zip": "application/zip",
  ".json": "application/json",
  ".csv": "text/csv",
  ".txt": "text/plain",
  ".srt": "application/x-subrip",
  ".vtt": "text/vtt",
};

function guessMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_MAP[ext] || "application/octet-stream";
}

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
let extHeartbeatTimer = null;
let extPongTimer = null;
let extPingSentAt = 0;
let peerSocket = null;
let peerReconnectTimer = null;

function stopExtensionHeartbeat() {
  if (extHeartbeatTimer) {
    clearInterval(extHeartbeatTimer);
    extHeartbeatTimer = null;
  }
  if (extPongTimer) {
    clearTimeout(extPongTimer);
    extPongTimer = null;
  }
}

function dropExtensionSocket(reason = "Browser extension disconnected") {
  stopExtensionHeartbeat();
  const sock = extensionSocket;
  extensionSocket = null;
  extensionMeta = null;
  if (sock) {
    try {
      sock.terminate();
    } catch {}
  }
  for (const [id, pending] of hubPending.entries()) {
    clearTimeout(pending.timer);
    if (pending.peerWs && pending.peerWs.readyState === WebSocket.OPEN) {
      pending.peerWs.send(
        JSON.stringify({
          type: "agent_response",
          id: pending.origId,
          error: reason,
        })
      );
      pending.resolve();
    } else {
      pending.reject(new Error(reason));
    }
    hubPending.delete(id);
  }
}

function startExtensionHeartbeat(ws) {
  stopExtensionHeartbeat();
  extHeartbeatTimer = setInterval(() => {
    if (extensionSocket !== ws || ws.readyState !== WebSocket.OPEN) {
      stopExtensionHeartbeat();
      return;
    }
    if (extPongTimer) return; // already awaiting pong
    extPingSentAt = Date.now();
    try {
      ws.send(JSON.stringify({ type: "hub_ping", ts: extPingSentAt }));
    } catch {
      dropExtensionSocket("Browser extension connection lost (ping send failed)");
      return;
    }
    extPongTimer = setTimeout(() => {
      extPongTimer = null;
      if (extensionSocket === ws) {
        log(`Zombie extension socket detected (missed hub_pong for >${HUB_PONG_TIMEOUT_MS}ms) — terminating`);
        dropExtensionSocket(`Browser extension unresponsive (missed heartbeat pong >${HUB_PONG_TIMEOUT_MS}ms)`);
      }
    }, HUB_PONG_TIMEOUT_MS);
  }, HUB_PING_INTERVAL_MS);
}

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
  wss = new WebSocketServer({ host: HOST, port: PORT, maxPayload: 32 * 1024 * 1024 });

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
        if (extensionSocket === ws && extensionMeta) {
          extensionMeta.lastSeenAt = new Date().toISOString();
        }
        try {
          ws.send(JSON.stringify({ type: "pong", ts: Date.now() }));
        } catch {}
        return;
      }

      if (msg.type === "hub_pong") {
        if (extensionSocket === ws) {
          if (extPongTimer) {
            clearTimeout(extPongTimer);
            extPongTimer = null;
          }
          const now = Date.now();
          if (extensionMeta) {
            extensionMeta.lastPongAt = new Date(now).toISOString();
            extensionMeta.lastPongLatencyMs = extPingSentAt ? Math.max(0, now - extPingSentAt) : 0;
            extensionMeta.lastSeenAt = extensionMeta.lastPongAt;
          }
        }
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
          const nowIso = new Date().toISOString();
          extensionMeta = {
            connectedAt: nowIso,
            lastPongAt: nowIso,
            lastPongLatencyMs: 0,
            lastSeenAt: nowIso,
            version: msg.version,
            userAgent: msg.userAgent,
          };
          log(`Browser extension connected (v${msg.version || "?"})`);
          startExtensionHeartbeat(ws);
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
        if (extensionSocket === ws && extensionMeta) {
          extensionMeta.lastSeenAt = new Date().toISOString();
        }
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
        log("Browser extension disconnected");
        dropExtensionSocket("Browser extension disconnected during command");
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
  // Compact JSON (no pretty-print indentation) saves ~25-35% tokens per tool call
  const text = typeof data === "string" ? data : JSON.stringify(data);
  return { content: [{ type: "text", text }] };
}

function formatSnapshot(s) {
  if (!s) return "";
  if (s.isDiff) {
    const body = s.snapshot ? s.snapshot : "(no new interactive elements)";
    return `Diff (tab #${s.tabId} | ${s.unchanged} unchanged, +${s.addedCount} new/changed):\n${body}`;
  }
  const header = `Tab #${s.tabId} | ${s.title}\nURL: ${s.url}\nElements (${s.count}):\n${s.snapshot}`;
  return s.text ? `${header}\n\nText:\n${s.text}` : header;
}

function registerTool(name, description, schema, handler) {
  if (!isToolEnabled(name)) return;
  server.tool(name, description, schema, handler);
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
  version: "2.9.1",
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

// --- 1. Live-Verified Status ---
registerTool(
  "browser_status",
  "Live-verify browser extension connection, heartbeat latency, active permissions, privacy mode, connected AI agents, and active tab summary.",
  {},
  async () => {
    try {
      if (mode === "peer") {
        return textResult(await sendCommand("__hub_status", {}, 6000));
      }
      if (!extensionSocket || extensionSocket.readyState !== WebSocket.OPEN) {
        return textResult({
          connected: false,
          alive: false,
          mode: "hub",
          wsUrl: `ws://${HOST}:${PORT}`,
          connectedAgents: getConnectedAgentNames(),
          message: "Browser extension is not connected.",
        });
      }
      const start = Date.now();
      try {
        const info = await sendCommand("status", {}, 5000);
        const rttMs = Date.now() - start;
        return textResult({
          connected: true,
          alive: true,
          liveRttMs: rttMs,
          mode: "hub",
          wsUrl: `ws://${HOST}:${PORT}`,
          connectedAgents: getConnectedAgentNames(),
          meta: extensionMeta,
          ...info,
        });
      } catch (err) {
        // Live liveness probe failed — drop zombie socket immediately
        dropExtensionSocket(`Extension failed live status check: ${err.message}`);
        return textResult({
          connected: false,
          alive: false,
          mode: "hub",
          wsUrl: `ws://${HOST}:${PORT}`,
          connectedAgents: getConnectedAgentNames(),
          message: `Dropped unresponsive zombie extension socket (${err.message}). Waiting for automatic reconnect.`,
        });
      }
    } catch (err) {
      return errorResult(err);
    }
  }
);

// --- 2-6. Tabs & Navigation ---
registerTool(
  "list_tabs",
  "List open browser tabs live from the extension in compact one-line format (id, active, title, url).",
  {},
  async () => {
    try {
      const tabs = await sendCommand("list_tabs", {}, 8000);
      const compact = tabs
        .map((t) => `#${t.id}${t.active ? " [active]" : ""} | ${t.title || ""} | ${t.url || ""}`)
        .join("\n");
      return textResult(compact || "No open tabs.");
    } catch (err) {
      return errorResult(err);
    }
  }
);

registerTool(
  "open_tab",
  "Open a new browser tab at the given URL and automatically return its initial compact page_snapshot (saves 1 full turn).",
  {
    url: z.string().url().describe("The URL to open in a new tab."),
    active: z.boolean().optional().default(true).describe("Whether to focus the new tab."),
    autoSnapshot: z.boolean().optional().default(true).describe("Return compact initial snapshot automatically."),
  },
  async ({ url, active, autoSnapshot }) => {
    try {
      const res = await sendCommand("open_tab", { url, active, autoSnapshot });
      if (res.snapshot) return textResult(`Opened tab #${res.id}\n${formatSnapshot(res.snapshot)}`);
      return textResult(res);
    } catch (err) {
      return errorResult(err);
    }
  }
);

registerTool(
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

registerTool(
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

registerTool(
  "navigate",
  "Navigate the active tab (or specified tabId) to a URL, or go back/forward/reload, and automatically return its compact page_snapshot.",
  {
    url: z.string().optional().describe("URL to navigate to."),
    action: z.enum(["goto", "back", "forward", "reload"]).optional().default("goto"),
    tabId: z.number().int().optional().describe("Target tab ID (defaults to active tab)."),
    waitForLoad: z.boolean().optional().default(true).describe("Wait until the page finishes loading."),
    autoSnapshot: z.boolean().optional().default(true).describe("Return compact snapshot after navigation."),
  },
  async (params) => {
    try {
      const res = await sendCommand("navigate", params);
      if (res.snapshot) return textResult(`Navigated tab #${res.id}\n${formatSnapshot(res.snapshot)}`);
      return textResult(res);
    } catch (err) {
      return errorResult(err);
    }
  }
);

// --- 7. Ultra-Compact Ref-Based Page Snapshot (LOWEST TOKEN USAGE — prefer this!) ---
registerTool(
  "page_snapshot",
  "PREFERRED low-token way to inspect a page (~85% fewer tokens). Returns stable [e1] role \"label\" refs (Shadow DOM safe, viewport-filtered). Set diffOnly=true to return ONLY newly appeared/changed elements.",
  {
    tabId: z.number().int().optional().describe("Target tab ID (defaults to active tab)."),
    viewportOnly: z.boolean().optional().default(true).describe("Only include elements visible in current viewport (saves tokens)."),
    diffOnly: z.boolean().optional().default(false).describe("Return ONLY newly appeared/changed elements since last snapshot."),
    maxElements: z.number().int().optional().default(80).describe("Max interactive elements to return."),
    includeText: z.boolean().optional().default(false).describe("Also include compact page text excerpt."),
    maxTextLength: z.number().int().optional().default(1500).describe("Max chars if includeText=true."),
  },
  async (params) => {
    try {
      const res = await sendCommand("page_snapshot", params);
      return textResult(formatSnapshot(res));
    } catch (err) {
      return errorResult(err);
    }
  }
);

// --- 8. Copy Anything from Browser (Selection, Element, Page, Code, or URL -> Clipboard + Agent) ---
registerTool(
  "copy_content",
  "Copy text/code/HTML/URL from the active browser tab directly to the system clipboard (ready for Ctrl+V) and return it to the agent. Supports target: 'selection' (highlighted text), 'element' (by ref or CSS selector), 'page' (main article/body), 'code' (all code blocks), or 'url'.",
  {
    target: z
      .enum(["page", "selection", "element", "code", "url"])
      .optional()
      .default("page")
      .describe("What to copy from the page."),
    ref: z.string().optional().describe("Element ref from page_snapshot (when target='element')."),
    selector: z.string().optional().describe("CSS selector (when target='element')."),
    asHtml: z.boolean().optional().default(false).describe("Copy HTML instead of plain text."),
    markdown: z.boolean().optional().default(false).describe("Copy URL as [Title](URL) markdown link (when target='url')."),
    toClipboard: z.boolean().optional().default(true).describe("Also write copied content to system clipboard."),
    maxLength: z.number().int().optional().default(15000),
    tabId: z.number().int().optional(),
  },
  async (params) => {
    try {
      const res = await sendCommand("copy_content", params);
      const status = res.copiedToClipboard ? "copied to clipboard" : "extracted";
      return textResult(`[tab #${res.tabId} | ${res.target} | ${res.length} chars | ${status}]\n${res.text}`);
    } catch (err) {
      return errorResult(err);
    }
  }
);

// --- 9-11. Observation & Screenshot ---
registerTool(
  "get_page_content",
  "Read visible page text (use page_snapshot instead for clicking/typing to save ~85% tokens).",
  {
    tabId: z.number().int().optional().describe("Target tab ID (defaults to active tab)."),
    maxTextLength: z.number().int().optional().default(4000).describe("Max characters of page text to return."),
    includeElements: z.boolean().optional().default(false).describe("Include CSS-selector element list (prefer page_snapshot)."),
  },
  async (params) => {
    try {
      return textResult(await sendCommand("get_page_content", params));
    } catch (err) {
      return errorResult(err);
    }
  }
);

registerTool(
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

registerTool(
  "take_screenshot",
  "Capture a lightweight JPEG (default, 5-8x smaller) or PNG screenshot of the visible tab.",
  {
    tabId: z.number().int().optional().describe("Optional tab ID to focus before capturing."),
    format: z.enum(["jpeg", "png"]).optional().default("jpeg").describe("Image format (jpeg saves tokens)."),
    quality: z.number().int().min(20).max(100).optional().default(65).describe("JPEG quality (20-100)."),
  },
  async (params) => {
    try {
      const res = await sendCommand("take_screenshot", params);
      const isPng = res.format === "png";
      const base64 = res.dataUrl.replace(/^data:image\/(png|jpeg);base64,/, "");
      return {
        content: [
          { type: "image", data: base64, mimeType: isPng ? "image/png" : "image/jpeg" },
          { type: "text", text: `Screenshot tab #${res.tabId}: ${res.title} (${res.url})` },
        ],
      };
    } catch (err) {
      return errorResult(err);
    }
  }
);

// --- 11-17. Full Mouse Controls ---
registerTool(
  "click_element",
  "Click an element by ref (from page_snapshot — lowest tokens), CSS selector, visible text, or (x, y) coords. Automatically returns ONLY newly appeared elements (autoDiff) so you rarely need an extra page_snapshot call.",
  {
    ref: z.string().optional().describe("Short ref ID from page_snapshot (e.g. 'e1'). Preferred!"),
    selector: z.string().optional().describe("CSS selector of the element to click."),
    text: z.string().optional().describe("Visible text to match if ref/selector not provided."),
    x: z.number().optional().describe("Viewport X coordinate."),
    y: z.number().optional().describe("Viewport Y coordinate."),
    button: z.enum(["left", "right", "middle"]).optional().default("left"),
    clickCount: z.number().int().min(1).max(3).optional().default(1),
    index: z.number().int().optional().default(0),
    autoDiff: z.boolean().optional().default(true).describe("Auto-return only newly appeared elements after clicking."),
    tabId: z.number().int().optional(),
  },
  async (params) => {
    try {
      if (!params.ref && !params.selector && !params.text && (params.x == null || params.y == null)) {
        return errorResult(new Error("Provide 'ref', 'selector', 'text', or both 'x' and 'y'."));
      }
      const res = await sendCommand("click_element", params);
      if (res.diff) {
        return textResult(`Clicked <${res.tag}> "${res.text || ""}"\n${formatSnapshot(res.diff)}`);
      }
      return textResult(res);
    } catch (err) {
      return errorResult(err);
    }
  }
);

registerTool(
  "hover_element",
  "Hover over an element by ref (from page_snapshot), selector, text, or (x, y) coords.",
  {
    ref: z.string().optional().describe("Short ref ID from page_snapshot."),
    selector: z.string().optional(),
    text: z.string().optional(),
    x: z.number().optional(),
    y: z.number().optional(),
    index: z.number().int().optional().default(0),
    tabId: z.number().int().optional(),
  },
  async (params) => {
    try {
      if (!params.ref && !params.selector && !params.text && (params.x == null || params.y == null)) {
        return errorResult(new Error("Provide 'ref', 'selector', 'text', or both 'x' and 'y'."));
      }
      return textResult(await sendCommand("hover_element", params));
    } catch (err) {
      return errorResult(err);
    }
  }
);

registerTool(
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

registerTool(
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

registerTool(
  "select_option",
  "Select an option in an HTML <select> dropdown by ref (from page_snapshot) or selector.",
  {
    ref: z.string().optional().describe("Short ref ID from page_snapshot."),
    selector: z.string().optional().describe("CSS selector of the <select> element."),
    value: z.string().optional(),
    label: z.string().optional(),
    index: z.number().int().optional(),
    tabId: z.number().int().optional(),
  },
  async (params) => {
    try {
      if (!params.ref && !params.selector) return errorResult(new Error("Provide 'ref' or 'selector'."));
      return textResult(await sendCommand("select_option", params));
    } catch (err) {
      return errorResult(err);
    }
  }
);

registerTool(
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

registerTool(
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
registerTool(
  "type_text",
  "Fill or type text into an input, textarea, or contenteditable element by ref (from page_snapshot — preferred) or CSS selector.",
  {
    ref: z.string().optional().describe("Short ref ID from page_snapshot (e.g. 'e4'). Preferred!"),
    selector: z.string().optional().describe("CSS selector of the input/textarea/contenteditable element."),
    text: z.string().describe("Text to enter."),
    clear: z.boolean().optional().default(true).describe("Clear existing value before typing."),
    pressEnter: z.boolean().optional().default(false).describe("Dispatch Enter key press after typing."),
    tabId: z.number().int().optional(),
  },
  async (params) => {
    try {
      if (!params.ref && !params.selector) return errorResult(new Error("Provide 'ref' or 'selector'."));
      return textResult(await sendCommand("type_text", params));
    } catch (err) {
      return errorResult(err);
    }
  }
);

registerTool(
  "press_key",
  "Press any keyboard key or shortcut combination (Enter, Escape, Tab, ArrowDown, Ctrl+K, Shift+Tab, etc.).",
  {
    key: z.string().describe("Key name (e.g. 'Enter', 'Escape', 'Tab', 'ArrowDown', 'a', 'k')."),
    ctrl: z.boolean().optional().default(false),
    shift: z.boolean().optional().default(false),
    alt: z.boolean().optional().default(false),
    meta: z.boolean().optional().default(false),
    ref: z.string().optional().describe("Optional ref from page_snapshot to focus first."),
    selector: z.string().optional().describe("Optional CSS selector to focus first."),
    repeat: z.number().int().min(1).max(20).optional().default(1),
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

// --- 19. Batch Multi-Step Actions (Saves 60-80% tokens on multi-step forms/workflows!) ---
registerTool(
  "batch_actions",
  "Execute multiple browser steps (type_text, click_element, press_key, select_option, scroll_page, wait, etc.) in ONE single tool call and optionally return a fresh compact page_snapshot at the end. Dramatically reduces LLM turns and token usage.",
  {
    steps: z
      .array(
        z.object({
          action: z.enum([
            "click_element",
            "type_text",
            "press_key",
            "hover_element",
            "select_option",
            "scroll_page",
            "wait_for_selector",
            "wait",
          ]),
          ref: z.string().optional(),
          selector: z.string().optional(),
          text: z.string().optional(),
          key: z.string().optional(),
          ctrl: z.boolean().optional(),
          shift: z.boolean().optional(),
          alt: z.boolean().optional(),
          meta: z.boolean().optional(),
          clear: z.boolean().optional(),
          pressEnter: z.boolean().optional(),
          value: z.string().optional(),
          label: z.string().optional(),
          direction: z.enum(["down", "up", "top", "bottom"]).optional(),
          amount: z.number().int().optional(),
          ms: z.number().int().optional().describe("Wait duration in ms for action='wait'."),
        })
      )
      .min(1)
      .max(20)
      .describe("Ordered list of actions to run sequentially."),
    returnSnapshot: z.boolean().optional().default(true).describe("Return a fresh compact page_snapshot after the last step."),
    diffOnly: z.boolean().optional().default(true).describe("When returnSnapshot=true, return ONLY newly appeared/changed elements."),
    tabId: z.number().int().optional(),
  },
  async (params) => {
    try {
      const res = await sendCommand("batch_actions", params, Math.max(REQUEST_TIMEOUT_MS, 45000));
      if (res.snapshot) {
        return textResult(`Completed ${res.completed} steps.\n${formatSnapshot(res.snapshot)}`);
      }
      return textResult({ completed: res.completed, results: res.results });
    } catch (err) {
      return errorResult(err);
    }
  }
);

// --- 19-20. Developer Debugging (Console & Network) ---
registerTool(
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

registerTool(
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
registerTool(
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

// --- 22. Unlimited Direct Disk File Upload & Drag-and-Drop ---
registerTool(
  "upload_file",
  "Upload one or more local files from the computer to any website (YouTube Studio, forms, Google Drive, dropzones). Uses Chrome DevTools Protocol (DOM.setFileInputFiles) on Chromium browsers for UNLIMITED file sizes (even 10GB+ videos) directly from disk with zero memory overhead, and automatically falls back to chunked HTML5 drag-and-drop on Firefox or non-input dropzones.",
  {
    filePath: z
      .string()
      .optional()
      .describe("Absolute path to a local file on the computer (e.g. C:/Videos/video.mp4)."),
    filePaths: z
      .array(z.string())
      .optional()
      .describe("Optional array of local file paths to upload multiple files at once."),
    selector: z
      .string()
      .optional()
      .describe("Optional CSS selector for <input type='file'> or a dropzone element. Auto-detects file input (including Shadow DOM) if omitted."),
    mode: z
      .enum(["auto", "direct", "input", "drop"])
      .optional()
      .default("auto")
      .describe("'auto'/'direct' uses unlimited-size direct disk attach via CDP first; 'drop' forces HTML5 drag-and-drop."),
    mimeType: z.string().optional().describe("Optional MIME type override (used only for chunked fallback)."),
    tabId: z.number().int().optional().describe("Target tab ID (defaults to active tab)."),
  },
  async ({ filePath, filePaths, selector, mode, mimeType, tabId }) => {
    try {
      const rawList = [
        ...(filePath ? [filePath] : []),
        ...(Array.isArray(filePaths) ? filePaths : []),
      ];
      if (rawList.length === 0) {
        return errorResult(new Error("Provide 'filePath' or 'filePaths'."));
      }

      const resolvedPaths = [];
      let totalBytes = 0;
      for (const p of rawList) {
        const resolved = path.resolve(p);
        if (!fs.existsSync(resolved)) {
          return errorResult(new Error(`Local file not found: ${resolved}`));
        }
        const stat = fs.statSync(resolved);
        if (!stat.isFile()) {
          return errorResult(new Error(`Path is not a file: ${resolved}`));
        }
        resolvedPaths.push(resolved);
        totalBytes += stat.size;
      }

      // 1. Try unlimited-size direct disk attachment via CDP (instant even for multi-GB videos)
      if (mode !== "drop") {
        const directRes = await sendCommand("upload_file_direct", {
          filePaths: resolvedPaths,
          selector: selector || null,
          tabId,
        });
        if (directRes?.ok) {
          return textResult({
            uploaded: true,
            filePaths: resolvedPaths,
            totalBytes,
            ...directRes,
          });
        }
        if (mode === "direct") {
          return errorResult(new Error(directRes?.error || "Direct upload failed."));
        }
        // If unsupported (e.g. Firefox) or no <input type="file"> found, fall through to chunked fallback
      }

      // 2. Fallback: chunked transfer into page (supports Firefox & pure HTML5 dropzones)
      const firstFile = resolvedPaths[0];
      const stat = fs.statSync(firstFile);
      const maxBytes = MAX_UPLOAD_MB * 1024 * 1024;
      if (stat.size > maxBytes) {
        return errorResult(
          new Error(
            `Fallback chunked mode exceeds ${MAX_UPLOAD_MB} MB limit (${(stat.size / 1024 / 1024).toFixed(1)} MB). Use a Chromium browser with an <input type="file"> dialog for unlimited-size direct disk uploads.`
          )
        );
      }

      const fileName = path.basename(firstFile);
      const mime = mimeType || guessMimeType(firstFile);
      const uploadId = `uab_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

      await sendCommand("upload_file_init", {
        uploadId,
        fileName,
        mimeType: mime,
        totalSize: stat.size,
        tabId,
      });

      const fd = fs.openSync(firstFile, "r");
      try {
        const buffer = Buffer.allocUnsafe(Math.min(UPLOAD_CHUNK_BYTES, Math.max(stat.size, 1)));
        let offset = 0;
        let chunkIndex = 0;
        while (offset < stat.size) {
          const toRead = Math.min(UPLOAD_CHUNK_BYTES, stat.size - offset);
          const bytesRead = fs.readSync(fd, buffer, 0, toRead, offset);
          if (bytesRead <= 0) break;
          const chunkBase64 = buffer.subarray(0, bytesRead).toString("base64");
          await sendCommand(
            "upload_file_chunk",
            { uploadId, chunkBase64, chunkIndex, tabId },
            Math.max(REQUEST_TIMEOUT_MS, 45000)
          );
          offset += bytesRead;
          chunkIndex++;
        }
      } finally {
        fs.closeSync(fd);
      }

      const result = await sendCommand(
        "upload_file_commit",
        {
          uploadId,
          fileName,
          mimeType: mime,
          selector: selector || null,
          mode: mode === "drop" ? "drop" : "auto",
          tabId,
        },
        Math.max(REQUEST_TIMEOUT_MS, 45000)
      );

      return textResult({
        uploaded: true,
        filePaths: [firstFile],
        fileName,
        mimeType: mime,
        sizeBytes: stat.size,
        ...result,
      });
    } catch (err) {
      return errorResult(err);
    }
  }
);

// --- 25. Full Browser Download Control ---
registerTool(
  "manage_downloads",
  "Control browser downloads: start a download from a URL ('download'), list recent downloads ('list'), wait for a download to finish and get its exact local file path ('wait'), or pause/resume/cancel/show/erase by downloadId.",
  {
    action: z
      .enum(["list", "download", "wait", "pause", "resume", "cancel", "show", "erase"])
      .default("list")
      .describe("Download operation to perform."),
    url: z.string().url().optional().describe("URL to download (required for action='download')."),
    filename: z.string().optional().describe("Optional relative filename/subfolder inside Downloads folder."),
    saveAs: z.boolean().optional().default(false).describe("Prompt Save As dialog (default false = silent download)."),
    downloadId: z.number().int().optional().describe("Target download ID (for wait/pause/resume/cancel/show/erase)."),
    state: z.enum(["all", "in_progress", "complete", "interrupted"]).optional().default("all"),
    limit: z.number().int().optional().default(15),
    timeoutMs: z.number().int().optional().default(30000).describe("Max wait time in ms for action='wait'."),
  },
  async (params) => {
    try {
      const timeout =
        params.action === "wait" ? Math.max(REQUEST_TIMEOUT_MS, (params.timeoutMs || 30000) + 5000) : REQUEST_TIMEOUT_MS;
      const res = await sendCommand("manage_downloads", params, timeout);
      if (params.action === "list" && Array.isArray(res)) {
        const lines = res
          .map(
            (d) =>
              `#${d.id} [${d.state}${d.paused ? ",paused" : ""}] ${d.filename || d.url} (${d.bytesReceived}/${d.totalBytes})`
          )
          .join("\n");
        return textResult(lines || "No recent downloads.");
      }
      return textResult(res);
    } catch (err) {
      return errorResult(err);
    }
  }
);

// --- 26. Messaging Apps Automation (WhatsApp Web, Messenger, Telegram Web) ---
registerTool(
  "chat_app",
  "Automate WhatsApp Web, Messenger, and Telegram Web with Lexical-safe typing and ultra-compact output: open/switch tab ('open'), list recent chats ('list_chats'), search & open a contact/group ('open_chat'), read recent messages ('read_messages'), send a message ('send_message'), or send a local file/video/image ('send_file').",
  {
    platform: z
      .enum(["auto", "whatsapp", "messenger", "telegram"])
      .optional()
      .default("auto")
      .describe("Target messaging platform (auto-detects open tab if 'auto')."),
    action: z
      .enum(["open", "list_chats", "open_chat", "read_messages", "send_message", "send_file"])
      .default("list_chats")
      .describe("Chat action to perform."),
    contact: z.string().optional().describe("Contact or group name to search/open (optional for read/send if already open)."),
    text: z.string().optional().describe("Message text (for send_message) or optional caption (for send_file)."),
    filePath: z.string().optional().describe("Absolute local file path to send (for action='send_file')."),
    limit: z.number().int().optional().default(20).describe("Max chats or messages to return."),
    openIfClosed: z.boolean().optional().default(true).describe("Automatically open the web app tab if not already open."),
    dryRun: z.boolean().optional().default(false).describe("If true, types message/attaches file without clicking Send."),
    tabId: z.number().int().optional(),
  },
  async (params) => {
    try {
      // Handle send_file by opening chat -> attaching local file via unlimited CDP -> clicking Send
      if (params.action === "send_file") {
        if (!params.filePath) return errorResult(new Error("'filePath' is required for action='send_file'."));
        const resolved = path.resolve(params.filePath);
        if (!fs.existsSync(resolved)) return errorResult(new Error(`Local file not found: ${resolved}`));

        const prep = await sendCommand("chat_app", {
          platform: params.platform,
          action: params.contact ? "open_chat" : "open",
          contact: params.contact,
          openIfClosed: params.openIfClosed,
          tabId: params.tabId,
        });
        const targetTabId = prep.tabId;

        const attach = await sendCommand("upload_file_direct", {
          filePaths: [resolved],
          tabId: targetTabId,
        });
        if (!attach?.ok) {
          return errorResult(new Error(attach?.error || "Could not attach file to chat input. Click the attach button first or ensure chat is open."));
        }

        const finish = await sendCommand("chat_app", {
          platform: prep.platform || params.platform,
          action: "click_send_media",
          text: params.text,
          dryRun: params.dryRun,
          tabId: targetTabId,
        });
        return textResult({
          ok: true,
          platform: prep.platform || params.platform,
          filePath: resolved,
          ...finish,
        });
      }

      const res = await sendCommand("chat_app", params, Math.max(REQUEST_TIMEOUT_MS, 35000));
      if (params.action === "list_chats" && Array.isArray(res.chats)) {
        const lines = res.chats.map((c) => `${c.index}. ${c.name}${c.preview ? ` — ${c.preview}` : ""}`).join("\n");
        return textResult(`[${res.platform} tab #${res.tabId}] Chats (${res.count}):\n${lines || "(none)"}`);
      }
      if (params.action === "read_messages" && Array.isArray(res.messages)) {
        const lines = res.messages.map((m) => `[${m.dir}] ${m.text}`).join("\n");
        return textResult(`[${res.platform} tab #${res.tabId}] Messages (${res.count}):\n${lines || "(none)"}`);
      }
      return textResult(res);
    } catch (err) {
      return errorResult(err);
    }
  }
);

// --- 27. Browser Utilities (History, Bookmarks, Zoom, Window Management) ---
registerTool(
  "browser_utility",
  "A-to-Z browser utilities: search browsing history ('history_search'), search/add bookmarks ('bookmarks_search', 'bookmark_add'), set tab zoom ('set_zoom'), resize/maximize/minimize window ('window_state'), or open a new window ('new_window').",
  {
    action: z.enum(["history_search", "bookmarks_search", "bookmark_add", "set_zoom", "window_state", "new_window"]),
    query: z.string().optional().describe("Search query for history_search or bookmarks_search."),
    url: z.string().optional().describe("URL for bookmark_add or new_window."),
    title: z.string().optional().describe("Title for bookmark_add."),
    zoom: z.number().min(0.25).max(3.0).optional().describe("Zoom factor for set_zoom (e.g. 1.0, 0.8, 1.25)."),
    state: z.enum(["normal", "minimized", "maximized", "fullscreen"]).optional(),
    width: z.number().int().optional(),
    height: z.number().int().optional(),
    limit: z.number().int().optional().default(15),
    tabId: z.number().int().optional(),
  },
  async (params) => {
    try {
      const res = await sendCommand("browser_utility", params);
      if ((params.action === "history_search" || params.action === "bookmarks_search") && Array.isArray(res)) {
        const lines = res.map((i, idx) => `${idx + 1}. ${i.title || "(untitled)"} | ${i.url}`).join("\n");
        return textResult(lines || "No matches found.");
      }
      return textResult(res);
    } catch (err) {
      return errorResult(err);
    }
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
log(`Universal MCP stdio server v2.9.1 started (profile=${PROFILE}, heartbeat=${HUB_PING_INTERVAL_MS}ms/${HUB_PONG_TIMEOUT_MS}ms)`);

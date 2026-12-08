#!/usr/bin/env node
/**
 * Universal AI Browser Bridge — One-Command Installer (v2.0.0)
 *
 * Usage:
 *   node setup.js --all
 *   node setup.js --antigravity --claude --cursor --codex
 *   node setup.js --antigravity --port 18923 --token mysecret
 *   node setup.js --dry-run --all
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mcpDir = path.join(__dirname, "mcp-server");
const serverEntry = path.join(mcpDir, "index.js").replace(/\\/g, "/");
const chromeExtDir = path.join(__dirname, "extension");
const firefoxExtDir = path.join(__dirname, "extension-firefox");

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  console.log(`
Universal AI Browser Bridge — One-Command Setup (v2.0.0)

Usage:
  node setup.js [options]

Targets (if none specified, auto-detects existing agent configs or configures Antigravity):
  --all            Configure all detected/supported agents (Antigravity, Claude Desktop, Cursor, Codex CLI)
  --antigravity    Configure Antigravity (~/.gemini/config/mcp_config.json)
  --claude         Configure Claude Desktop (claude_desktop_config.json)
  --cursor         Configure Cursor (~/.cursor/mcp.json)
  --codex          Configure OpenAI Codex CLI (~/.codex/config.toml)

Options:
  --port <num>     Local WebSocket Hub port (default: 18923)
  --token <str>    Optional shared auth token (CHROME_BRIDGE_TOKEN)
  --dry-run        Preview changes without modifying config files
  -h, --help       Show this help message
`);
  process.exit(0);
}

function getFlagValue(flag, fallback) {
  const idx = args.indexOf(flag);
  if (idx !== -1 && args[idx + 1] && !args[idx + 1].startsWith("-")) {
    return args[idx + 1];
  }
  return fallback;
}

const port = String(Number(getFlagValue("--port", "18923")) || 18923);
const token = getFlagValue("--token", "").trim();
const dryRun = args.includes("--dry-run");

const home = os.homedir();
const isWin = process.platform === "win32";
const isMac = process.platform === "darwin";

const configPaths = {
  antigravity: path.join(home, ".gemini", "config", "mcp_config.json"),
  claude: isWin
    ? path.join(process.env.APPDATA || path.join(home, "AppData", "Roaming"), "Claude", "claude_desktop_config.json")
    : isMac
      ? path.join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json")
      : path.join(home, ".config", "Claude", "claude_desktop_config.json"),
  cursor: path.join(home, ".cursor", "mcp.json"),
  codex: path.join(home, ".codex", "config.toml"),
};

// 1. Install MCP server dependencies if needed
if (!fs.existsSync(path.join(mcpDir, "node_modules"))) {
  console.log("Installing MCP server dependencies...");
  if (!dryRun) {
    execSync("npm install", { cwd: mcpDir, stdio: "inherit" });
  } else {
    console.log("  [dry-run] Would run: npm install in", mcpDir);
  }
} else {
  console.log("OK: mcp-server/node_modules already installed.");
}

// 2. Determine which targets to configure
const explicitTargets = ["antigravity", "claude", "cursor", "codex"].filter((t) => args.includes(`--${t}`));
let targets = explicitTargets;
if (args.includes("--all")) {
  targets = ["antigravity", "claude", "cursor", "codex"];
} else if (targets.length === 0) {
  // Auto-detect existing parent folders; default to antigravity if none found
  targets = ["antigravity", "claude", "cursor", "codex"].filter((t) =>
    fs.existsSync(path.dirname(configPaths[t]))
  );
  if (targets.length === 0) targets = ["antigravity"];
}

function buildEntry(agentName) {
  const env = {
    CHROME_BRIDGE_PORT: port,
    CHROME_BRIDGE_AGENT_NAME: agentName,
  };
  if (token) env.CHROME_BRIDGE_TOKEN = token;
  return {
    command: "node",
    args: [serverEntry],
    env,
  };
}

function updateJsonConfig(filePath, agentName) {
  let obj = { mcpServers: {} };
  if (fs.existsSync(filePath)) {
    const raw = fs.readFileSync(filePath, "utf8").trim();
    if (raw) {
      obj = JSON.parse(raw);
    }
  }
  if (!obj.mcpServers || typeof obj.mcpServers !== "object") {
    obj.mcpServers = {};
  }
  obj.mcpServers["browser-bridge"] = buildEntry(agentName);

  if (dryRun) {
    console.log(`  [dry-run] Would update ${agentName} config: ${filePath}`);
    return;
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(obj, null, 2) + "\n", "utf8");
  console.log(`  OK: Configured ${agentName} -> ${filePath}`);
}

function updateCodexToml(filePath) {
  const envParts = [`CHROME_BRIDGE_PORT = "${port}"`, `CHROME_BRIDGE_AGENT_NAME = "Codex"`];
  if (token) envParts.push(`CHROME_BRIDGE_TOKEN = "${token}"`);
  const block = [
    "[mcp_servers.browser-bridge]",
    'command = "node"',
    `args = ["${serverEntry}"]`,
    `env = { ${envParts.join(", ")} }`,
    "",
  ].join("\n");

  let existing = fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8") : "";
  if (/\[mcp_servers\.browser-bridge\]/.test(existing)) {
    existing = existing.replace(/\[mcp_servers\.browser-bridge\][\s\S]*?(?=\n\[|$)/, block.trim());
  } else {
    existing = existing.trim() ? existing.trimEnd() + "\n\n" + block : block;
  }

  if (dryRun) {
    console.log(`  [dry-run] Would update Codex CLI config: ${filePath}`);
    return;
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, existing.trimEnd() + "\n", "utf8");
  console.log(`  OK: Configured Codex CLI -> ${filePath}`);
}

console.log(`\nConfiguring AI agents (${targets.join(", ")})...`);
for (const target of targets) {
  if (target === "antigravity") updateJsonConfig(configPaths.antigravity, "Antigravity");
  else if (target === "claude") updateJsonConfig(configPaths.claude, "Claude Desktop");
  else if (target === "cursor") updateJsonConfig(configPaths.cursor, "Cursor");
  else if (target === "codex") updateCodexToml(configPaths.codex);
}

console.log(`
================================================================
Final Step — Load the Extension in Your Browser (10 seconds):
================================================================
• Chrome / Edge / Brave / Opera / Vivaldi / Arc:
  1. Open chrome://extensions (or edge://extensions, brave://extensions)
  2. Enable "Developer mode"
  3. Click "Load unpacked" and select:
     ${chromeExtDir}

• Firefox / Zen Browser / LibreWolf / Floorp:
  1. Open about:debugging#/runtime/this-firefox
  2. Click "Load Temporary Add-on..." and select:
     ${path.join(firefoxExtDir, "manifest.json")}

Then restart/reload your AI agent. The extension badge will turn green (ON)!
${token ? `\nNote: Enter your Auth Token in the Extension Dashboard -> Privacy & Bank -> Auth Token.` : ""}
`);

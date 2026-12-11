<div align="center">

# 🌐 Universal AI Browser Bridge (v2.8)

**Give Antigravity, Claude, OpenAI Codex, Cursor, Windsurf — or any MCP AI agent — ultra-low-token, A-to-Z, permission-controlled access to your real browser (WhatsApp/Messenger/Telegram Chat, Live Red/Blue Border & AI Cursor, Auto-Diff Snapshots, Batch Actions, full Mouse & Keyboard, UNLIMITED File Upload & Downloads, History/Bookmarks/Window/Zoom, and Console/Network debugging).**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Version](https://img.shields.io/badge/Version-2.9.0-111318)](#whats-new-in-v29)
[![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Manifest V3](https://img.shields.io/badge/Extension-Manifest%20V3-4285F4?logo=googlechrome&logoColor=white)](#step-3-install-the-browser-extension)
[![MCP Tools](https://img.shields.io/badge/MCP%20Tools-28%20Tools-8B5CF6)](#complete-mcp-tool-reference-28-tools)
[![Multi-Agent Hub](https://img.shields.io/badge/Multi--Agent-Simultaneous%20Hub-16A34A)](#architecture)

</div>

---

## ✨ What's New in v2.9 (Flicker-Free Fluency, Copy Anything & Smart Browser Routing)

- **📋 Copy Anything (`copy_content`):** Copy highlighted selection, any element (`ref`/selector, Shadow DOM safe), main article text, all code blocks, or Markdown URL directly to the **system clipboard (`Ctrl+V` ready)** and return it cleanly to the AI.
- **✨ Fluent, Flicker-Free Operation:** Diff-based popup rendering (zero UI flicker or scroll jumps), 15s WebSocket heartbeat keep-alive, and quiet exponential-backoff reconnection (no rapid toolbar badge flashing).
- **🧭 Smart Browser Routing Rule (`rules/browser-bridge-fast.md`):** Instructs Antigravity to use its built-in browser for general public sites and reserve `browser-bridge` strictly for your logged-in accounts and personal automations — always on lower-tier fast models (`flash_lite`/`flash`).
- **🧭 Browser Utilities (`browser_utility`):** Search browsing history (`history_search`), search or add bookmarks (`bookmarks_search`, `bookmark_add`), adjust tab zoom (`set_zoom`), resize/maximize/minimize windows (`window_state`), and open new browser windows (`new_window`).
- **💬 Messaging Apps Engine (`chat_app`):** Dedicated Lexical/Draft.js-safe automation for **WhatsApp Web**, **Messenger**, and **Telegram Web** — `open`, `list_chats`, `open_chat`, `read_messages` (`[IN]`/`[OUT]`), `send_message` (supports `dryRun: true` preview), and `send_file` (unlimited local media/file sending). Toggleable anytime via **Dashboard → PRIVACY → Allow Messaging Apps**.
- **⬇️ Full Download Control (`manage_downloads`):** Start silent downloads from any URL, list recent/active downloads in compact 1-line format, `wait` for completion to retrieve the exact saved file path on disk, or `pause`/`resume`/`cancel`/`show`/`erase` downloads — controlled via the Dashboard **FILES** toggle.
- **🔴/🔵 Live Viewport Border & Status Pill:** Never accidentally click while the AI is working!
  - **Red Border (`#ef4444`) + `● AI WORKING` + red `RUN` toolbar badge:** AI is actively interacting with the page.
  - **Blue Border (`#2563eb`) + `● AI READY` + blue `ON` toolbar badge:** AI is idle — safe for you to click!
- **🖱️ Animated Live AI Mouse Cursor:** Smoothly glides to the exact `(x, y)` point where the AI clicks or types, with a click ripple animation (`pointer-events: none` so it never blocks your own mouse).
- **🔥 Auto-Diff on Click & Stable Refs (80–92% Fewer Tokens):** Clicking any button (`click_element`) automatically returns **ONLY the newly appeared elements** (e.g., `+ [e12] menuitem "Upload videos"` + `(42 unchanged)`) while keeping existing `e1`/`e2` refs stable — eliminating redundant `page_snapshot` turns AND preserving LLM Prompt Cache!
- **🚀 Auto-Snapshot on `open_tab` & `navigate`:** Opening or navigating to a page immediately returns its initial compact clickable element list in the **same turn** (no extra snapshot call needed).
- **⚡ Ref-Based `page_snapshot` (Playwright MCP / Browser-Use Pattern):** Instead of dumping raw HTML or massive JSON, `page_snapshot` returns an ultra-compact viewport-filtered outline (`[e1] button "Create"`, `[e4] textbox "Title"`, Shadow DOM safe) — **~85% fewer tokens** and zero selector hallucinations. Pass `ref: "e1"` directly to `click_element`, `type_text`, `hover_element`, `select_option`, or `press_key`!
- **🔗 `batch_actions` (Multi-Step in 1 Turn):** Run up to 20 sequential browser actions (`type_text`, `click_element`, `press_key`, `wait`, etc.) in **one single MCP tool call** and get a fresh compact snapshot at the end — cuts multi-step workflow token spend by **60–80%**.
- **📉 Compact Outputs + Lightweight JPEG Screenshots:** Compact JSON/text serialization across all tools + JPEG (`quality: 65`) default screenshots (**5–8× smaller** payload than PNG).
- **🎯 Token-Saving Profiles (`CHROME_BRIDGE_PROFILE`):** Set `CHROME_BRIDGE_PROFILE=core` (10 essential tools — **~58% fewer prompt schema tokens**), `automation` (17 tools), or `full` (all 24 tools, default).
- **⚡ Fast Lower-Tier Model Rule (`rules/browser-bridge-fast.md`):** Drop into `~/.gemini/config/rules/` so Antigravity automatically delegates browser automation loops to lower-tier, fast models (`flash_lite` / `flash`) using `page_snapshot`, `batch_actions`, and `upload_file`.
- **🖤 Minimalist Monochrome Dashboard:** Clean white & matte-black control dashboard with 3 Quick Cards (`Power`, `Access`, `Bank Guard`), pill tabs, and a 4×2 circular capability grid.
- **📤 Unlimited-Size Direct Disk File Upload** (`files` permission): `upload_file` uses Chrome DevTools Protocol (`DOM.setFileInputFiles` with `pierce: true` for Shadow DOM) on Chromium browsers to attach **any size file directly from disk (even 10 GB+ 4K videos!) in <100ms with zero memory bloat** — works natively on **YouTube Studio**, Google Drive, GitHub, and any site! Automatically falls back to chunked HTML5 drag-and-drop on Firefox or non-input dropzones.
- **🖱️ Full Mouse Controls** (`mouse` permission): Single/double/right/middle click, coordinate clicks, hover menus (`hover_element`), low-level `mouse_action` (move, down, up, wheel), HTML5 + Pointer `drag_and_drop`, and `<select>` dropdown selection.
- **⌨️ Full Keyboard Controls** (`keyboard` permission): `type_text` (React/Vue/Angular compatible) + `press_key` with full modifier combos (`Ctrl`, `Shift`, `Alt`, `Meta`) and repeat counts.
- **🐛 Developer Debugging** (`debug` permission): Live `get_console_logs` (logs, warnings, uncaught JS errors) and `get_network_requests` (`fetch` & `XHR` URLs, status codes, durations, failed-only filtering).
- **🛡️ Hardened Security:**
  - **WebSocket Origin Protection:** Rejects connections from `http://` and `https://` web pages (prevents Cross-Site WebSocket Hijacking).
  - **Optional Shared Auth Token (`CHROME_BRIDGE_TOKEN`):** Extra handshake secret configurable in both MCP config and Dashboard.
  - **Blocklist & Allowlist Modes:** Switch between blocking specific/banking domains OR restricting agents strictly to an **Allowlist** (e.g., only `localhost` and `github.com`).
  - **Visual Action Highlighting:** Briefly flashes a glowing blue outline on elements when an AI agent clicks, hovers, or types.
- **⚡ One-Command Setup (`setup.js`):** Auto-installs dependencies and configures Antigravity, Claude Desktop, Cursor, and Codex CLI in a single command.
- **🎨 Custom Extension Icons:** Crisp PNG icons bundled for Chromium and Firefox.

---

## 🏗️ Architecture

```mermaid
flowchart LR
    A1["Antigravity"] --> HUB
    A2["Claude Desktop / Code"] --> HUB
    A3["OpenAI Codex CLI"] --> HUB
    A4["Cursor / Windsurf"] --> HUB

    subgraph Local Machine ["Local Machine (127.0.0.1:18923 • Origin-Protected)"]
        HUB["Multi-Agent MCP Hub & Peer Relay<br/>(mcp-server/index.js — 21 Tools)"]
    end

    HUB <-->|"Local WebSocket<br/>(Heartbeat + Optional Token)"| EXT["Browser Extension v2.0<br/>Dashboard • 7 Permission Groups • Privacy Guard"]
    EXT -->|"Mouse • Keyboard • Tabs • Screenshot • Console/Network"| BR["Live Browser<br/>Chrome / Edge / Brave / Firefox / Arc"]
```

---

## 🌍 Supported Browsers & AI Agents

| Browser Family | Supported Browsers | Extension Folder |
| --- | --- | --- |
| **Chromium (MV3)** | Google Chrome, Microsoft Edge, Brave, Opera, Vivaldi, Arc, Chromium | `extension/` |
| **Gecko (MV3)** | Mozilla Firefox, Zen Browser, LibreWolf, Floorp, Waterfox | `extension-firefox/` |
| **WebKit (macOS)** | Apple Safari (via `xcrun safari-web-extension-converter`) | `extension/` |

| AI Agent / Client | Supported | Simultaneous Multi-Agent | One-Command `setup.js` |
| --- | :---: | :---: | :---: |
| **Antigravity** | ✅ | ✅ | ✅ `--antigravity` |
| **Claude Desktop** | ✅ | ✅ | ✅ `--claude` |
| **Claude Code CLI** | ✅ | ✅ | `claude mcp add ...` |
| **OpenAI Codex CLI** | ✅ | ✅ | ✅ `--codex` |
| **Cursor** | ✅ | ✅ | ✅ `--cursor` |
| **Windsurf & any MCP client** | ✅ | ✅ | Manual JSON |

---

## 🚀 Step-by-Step Integration Guide

### Step 1: Prerequisites
Ensure **Node.js v18+** and **Git** are installed (`node -v`).

### Step 2: Clone & Run One-Command Setup (Recommended)

```bash
git clone https://github.com/itnafi1000-del/universal-ai-browser-bridge.git
cd universal-ai-browser-bridge
node setup.js --all
```

Or target specific agents only:
```bash
node setup.js --antigravity --claude --codex --cursor
```

> Want to preview changes first? Run `node setup.js --dry-run --all`.

---

### Step 3: Install the Browser Extension (10 seconds)

<details open>
<summary><b>Google Chrome, Edge, Brave, Opera, Vivaldi, Arc (Chromium)</b></summary>

1. Open your browser's Extensions page (`chrome://extensions`, `edge://extensions`, `brave://extensions`, `opera://extensions`, or `vivaldi://extensions`).
2. Turn **ON** **Developer mode** (top-right).
3. Click **Load unpacked** and select the **`extension`** folder.
4. Pin **Universal AI Browser Bridge** to your toolbar.

</details>

<details>
<summary><b>Firefox, Zen Browser, LibreWolf, Floorp, Waterfox (Gecko)</b></summary>

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on...** and select **`extension-firefox/manifest.json`**.

</details>

<details>
<summary><b>Apple Safari (macOS)</b></summary>

```bash
xcrun safari-web-extension-converter extension/ --project-location ./safari-build
```
Build in Xcode (`⌘R`) and enable the extension in **Safari → Settings → Extensions**.

</details>

---

### Step 4: Manual Agent Configuration (Optional)

If you prefer configuring an agent manually instead of running `node setup.js`, replace `<FULL_PATH>` with your repository path (use `/` on Windows):

<details>
<summary><b>Antigravity</b> (<code>~/.gemini/config/mcp_config.json</code>)</summary>

```json
{
  "mcpServers": {
    "browser-bridge": {
      "command": "node",
      "args": ["<FULL_PATH>/mcp-server/index.js"],
      "env": {
        "CHROME_BRIDGE_PORT": "18923",
        "CHROME_BRIDGE_AGENT_NAME": "Antigravity"
      }
    }
  }
}
```
</details>

<details>
<summary><b>Claude Desktop</b> (<code>claude_desktop_config.json</code>)</summary>

```json
{
  "mcpServers": {
    "browser-bridge": {
      "command": "node",
      "args": ["<FULL_PATH>/mcp-server/index.js"],
      "env": {
        "CHROME_BRIDGE_PORT": "18923",
        "CHROME_BRIDGE_AGENT_NAME": "Claude Desktop"
      }
    }
  }
}
```
</details>

<details>
<summary><b>Claude Code CLI</b></summary>

```bash
claude mcp add browser-bridge -e CHROME_BRIDGE_PORT=18923 -e CHROME_BRIDGE_AGENT_NAME="Claude Code" -- node "<FULL_PATH>/mcp-server/index.js"
```
</details>

<details>
<summary><b>OpenAI Codex CLI</b> (<code>~/.codex/config.toml</code>)</summary>

```toml
[mcp_servers.browser-bridge]
command = "node"
args = ["<FULL_PATH>/mcp-server/index.js"]
env = { CHROME_BRIDGE_PORT = "18923", CHROME_BRIDGE_AGENT_NAME = "Codex" }
```
</details>

<details>
<summary><b>Cursor / Windsurf</b> (<code>~/.cursor/mcp.json</code>)</summary>

```json
{
  "mcpServers": {
    "browser-bridge": {
      "command": "node",
      "args": ["<FULL_PATH>/mcp-server/index.js"],
      "env": {
        "CHROME_BRIDGE_PORT": "18923",
        "CHROME_BRIDGE_AGENT_NAME": "Cursor"
      }
    }
  }
}
```
</details>

---

### Step 5: Verify It Works

Restart/reload your AI agent. Within 3 seconds, the extension badge turns **green (`ON`)** and the Dashboard shows **`CONNECTED`** along with your connected agent chip(s).

---

## 🎛️ Control Dashboard Overview

Click the extension icon anytime to manage permissions in real time:

| Tab | Controls | What It Does |
| --- | --- | --- |
| **Top Bar** | **Bridge Power** | Instant kill-switch halting all agent commands immediately. |
| **Permissions** | **Full Access Mode** | 1-click switch enabling/disabling all 8 capability groups at once. |
| **Permissions** | **8 Granular Toggles** | Independently toggle **Read Pages & Tabs**, **Take Screenshots**, **Mouse Controls**, **Keyboard Controls**, **File Upload & Drop**, **Tabs & Navigation**, **Console & Network Debug**, and **Execute Custom JS**. |
| **Privacy & Bank** | **Block Banking & Payment Sites** | *(ON by default)* Blocks banks, PayPal, Stripe, bKash, Nagad, `/checkout`, `/billing`. Toggle OFF if you explicitly want access. |
| **Privacy & Bank** | **Mask Bank/Card Numbers & Passwords** | *(ON by default)* Redacts password values, 13–19 digit card/bank numbers, and IBANs. |
| **Privacy & Bank** | **Visual Action Highlighting** | *(ON by default)* Flashes a brief blue outline on elements before AI clicks/hovers/types. |
| **Privacy & Bank** | **Blocklist / Allowlist Mode** | Switch between blocking specific domains OR allowing ONLY your listed domains. |
| **Privacy & Bank** | **Hub Port & Auth Token** | Configure local port (default `18923`) and optional `CHROME_BRIDGE_TOKEN`. |
| **Activity** | **Live Command History** | Shows the last 40 commands with agent name, timestamp, action, and status. |

---

## 🧰 Complete MCP Tool Reference (28 Tools)

| Tool | Permission Group | Description |
| --- | --- | --- |
| `browser_status` | Always | Connection health, connected agents, permissions & active tab summary |
| `list_tabs` | Read | Compact one-line list of all open tabs across every browser window |
| `page_snapshot` | Read | **Preferred low-token inspector (~85% fewer tokens):** compact `[e1]` refs (Shadow DOM & viewport-filtered) |
| `copy_content` | Read | Copy highlighted selection, element (`ref`/selector), page text, code blocks, or URL to system clipboard + agent |
| `batch_actions` | Mouse/Keys | Execute up to 20 sequential actions in 1 single LLM turn + return fresh snapshot |
| `get_page_content` | Read | Extracts visible text (default 4000 chars; prefer `page_snapshot` for actions) |
| `query_elements` | Read | Inspects elements matching a CSS selector (text, values, visibility, rect) |
| `take_screenshot` | Screenshot | Captures a PNG screenshot of the visible tab |
| `click_element` | Mouse | Left/right/middle click or double-click by selector, text, or `(x, y)` coords |
| `hover_element` | Mouse | Hover mouse over selector, text, or `(x, y)` to reveal menus/tooltips |
| `mouse_action` | Mouse | Low-level `move`, `down`, `up`, `click`, `dblclick`, `contextmenu`, `wheel` |
| `drag_and_drop` | Mouse | Drag from source selector/coords to target selector/coords (Pointer + HTML5) |
| `select_option` | Mouse | Select an option in `<select>` by `value`, `label`, or `index` |
| `scroll_page` | Mouse | Scroll up, down, top, bottom, or scroll an element into view |
| `wait_for_selector` | Mouse | Wait for a dynamic element to appear in the DOM |
| `type_text` | Keyboard | Fill `<input>`, `<textarea>`, or `contenteditable` (React/Vue/Angular safe) |
| `press_key` | Keyboard | Press any key or shortcut (`Ctrl+K`, `Shift+Tab`, `Escape`, `Enter`, arrows) |
| `upload_file` | Files | Attach unlimited-size local files directly from disk via CDP (Shadow DOM safe for YouTube Studio) with automatic chunked HTML5 drag-and-drop fallback |
| `manage_downloads` | Files | Download URLs, list downloads, wait for completion (returns exact local file path), pause/resume/cancel/show/erase |
| `chat_app` | Keys/Privacy | Automate WhatsApp Web, Messenger & Telegram Web (`open`, `list_chats`, `open_chat`, `read_messages`, `send_message`, `send_file`) |
| `browser_utility` | Nav/Read | Search history & bookmarks, add bookmarks, set zoom, resize/maximize/minimize/open windows |
| `open_tab` | Navigate | Open a new tab and wait for load |
| `switch_tab` | Navigate | Focus a tab and its browser window |
| `close_tab` | Navigate | Close a tab by `tabId` |
| `navigate` | Navigate | Navigate to URL or trigger `back`, `forward`, `reload` |
| `get_console_logs` | Debug | Capture and read browser `console.log`/`warn`/`error` & uncaught JS errors |
| `get_network_requests` | Debug | Capture and read `fetch`/`XHR` requests, status codes, durations & failures |
| `execute_script` | Script | Run custom async JavaScript inside the page context |

---

## 🛠️ Troubleshooting

- **Extension shows `Offline` / red `!`:** Make sure at least one configured AI agent is running, verify the port matches (`18923`), and click **Reconnect** in the Dashboard.
- **`Invalid auth token`:** If you set `CHROME_BRIDGE_TOKEN` in your MCP config, enter the exact same token in **Dashboard → Privacy & Bank → Auth Token** and click **Save Settings**.
- **`Blocked by Banking & Financial Sites Guard` / `Allowlist Mode`:** Adjust the toggle or domain list in **Dashboard → Privacy & Bank**.
- **`Cannot inject script into restricted browser page`:** Switch to a regular `http://` or `https://` tab (browsers block extensions on `chrome://`, `edge://`, `about:`, etc.).

---

## 📄 License

Released under the [MIT License](LICENSE). Contributions, issues, and PRs are welcome!

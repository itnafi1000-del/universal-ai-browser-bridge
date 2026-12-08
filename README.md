<div align="center">

# 🌐 Universal AI Browser Bridge

**Give Antigravity, Claude, OpenAI Codex, Cursor, Windsurf — or any MCP AI agent — live, always-on, permission-controlled access to your real browser.**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Manifest V3](https://img.shields.io/badge/Extension-Manifest%20V3-4285F4?logo=googlechrome&logoColor=white)](#step-3-install-the-browser-extension)
[![MCP Compatible](https://img.shields.io/badge/Protocol-MCP%20Standard-8B5CF6)](#step-4-connect-your-ai-agents)
[![Multi-Agent Hub](https://img.shields.io/badge/Multi--Agent-Simultaneous%20Hub-16A34A)](#architecture)

</div>

---

## ✨ What Is This?

**Universal AI Browser Bridge** connects your everyday browser directly to your AI coding & productivity agents using the **Model Context Protocol (MCP)** over a strictly local (`127.0.0.1`) WebSocket hub.

Instead of spinning up an empty, logged-out headless browser, your AI agents can—**with your explicit permission**—see your open tabs, read pages, take screenshots, fill forms, click buttons, and execute multi-step automations right inside your real browser, while a built-in **Control Dashboard** keeps you in complete charge of what they can and cannot touch.

### Key Features

- **🤝 Universal Multi-Agent Hub:** Connect **Antigravity, Claude Desktop, Claude Code, OpenAI Codex CLI, Cursor, and Windsurf** — even **at the exact same time**. The first MCP process hosts the local WebSocket hub (`127.0.0.1:18923`); every additional agent automatically attaches as a Peer Relay with zero port conflicts.
- **🎛️ Built-In Control Dashboard:** Click the extension icon anytime for:
  - **Bridge Power** 1-click instant kill-switch
  - **Full Access Mode** toggle OR granular per-capability switches (*Read*, *Screenshots*, *Click/Type*, *Tabs/Navigation*, *Custom JS*)
  - **Banking & Financial Guard** (ON by default) — auto-blocks banking, payment & checkout pages (PayPal, Stripe, bKash, Nagad, major banks, etc.)
  - **Sensitive Data Masking** (ON by default) — automatically redacts password fields, 13–19 digit card/bank numbers, and IBANs from page reads
  - **Connected Agents** live chips + **Live Command History** showing exactly which agent ran each action
- **🌍 Cross-Browser Ready:** Works on **Chrome, Edge, Brave, Opera, Vivaldi, Arc, Firefox, Zen Browser, LibreWolf, Floorp, Waterfox**, and **Safari (macOS)**.
- **🔒 100% Local & Private:** No cloud relay, no telemetry, no external servers. All traffic stays strictly on `127.0.0.1`.

---

## 🏗️ Architecture

```mermaid
flowchart LR
    A1["Antigravity"] --> HUB
    A2["Claude Desktop / Code"] --> HUB
    A3["OpenAI Codex CLI"] --> HUB
    A4["Cursor / Windsurf"] --> HUB

    subgraph Local Machine ["Local Machine (127.0.0.1:18923)"]
        HUB["Multi-Agent MCP Hub & Peer Relay<br/>(mcp-server/index.js)"]
    end

    HUB <-->|"Local WebSocket<br/>(Heartbeat Keep-Alive)"| EXT["Browser Extension<br/>Dashboard + Permission & Privacy Guard"]
    EXT -->|"Tabs • DOM • Click • Type • Screenshot"| BR["Live Browser<br/>Chrome / Edge / Brave / Firefox / Arc"]
```

---

## 🌍 Supported Browsers & AI Agents

| Browser Family | Supported Browsers | Extension Folder |
| --- | --- | --- |
| **Chromium (MV3)** | Google Chrome, Microsoft Edge, Brave, Opera, Vivaldi, Arc, Chromium | `extension/` |
| **Gecko (MV3)** | Mozilla Firefox, Zen Browser, LibreWolf, Floorp, Waterfox | `extension-firefox/` |
| **WebKit (macOS)** | Apple Safari (via Xcode converter) | `extension/` |

| AI Agent / Client | Supported | Simultaneous Multi-Agent |
| --- | :---: | :---: |
| **Antigravity** | ✅ | ✅ |
| **Claude Desktop** | ✅ | ✅ |
| **Claude Code CLI** | ✅ | ✅ |
| **OpenAI Codex CLI** | ✅ | ✅ |
| **Cursor** | ✅ | ✅ |
| **Windsurf & any MCP client** | ✅ | ✅ |

---

## 🚀 Step-by-Step Integration Guide

Follow these 5 steps to get up and running in under 3 minutes.

### Step 1: Prerequisites

Make sure you have **Node.js v18 or higher** and **Git** installed:

```bash
node -v
npm -v
```

> Don't have Node.js? Download the LTS version from [nodejs.org](https://nodejs.org/).

---

### Step 2: Clone & Install the MCP Server

Open your terminal (PowerShell, Command Prompt, or Bash) and run:

```bash
git clone https://github.com/itnafi1000-del/universal-ai-browser-bridge.git
cd universal-ai-browser-bridge/mcp-server
npm install
```

Take note of the **full path** to `mcp-server/index.js` — you will paste it in Step 4:
- **Windows example:** `C:/Users/YourName/universal-ai-browser-bridge/mcp-server/index.js` *(use forward slashes `/` in JSON)*
- **macOS / Linux example:** `/Users/YourName/universal-ai-browser-bridge/mcp-server/index.js`

---

### Step 3: Install the Browser Extension

<details open>
<summary><b>Google Chrome, Edge, Brave, Opera, Vivaldi, Arc (Chromium)</b></summary>

1. Open your browser's Extensions page:
   - Chrome: `chrome://extensions`
   - Edge: `edge://extensions`
   - Brave: `brave://extensions`
   - Opera: `opera://extensions`
   - Vivaldi: `vivaldi://extensions`
2. Turn **ON** **Developer mode** (usually a toggle in the top-right corner).
3. Click **Load unpacked**.
4. Select the **`extension`** folder inside `universal-ai-browser-bridge`.
5. Pin the **Universal AI Browser Bridge** icon to your toolbar so you can open the Dashboard with 1 click.

</details>

<details>
<summary><b>Firefox, Zen Browser, LibreWolf, Floorp, Waterfox (Gecko)</b></summary>

1. Open `about:debugging#/runtime/this-firefox` in the address bar.
2. Click **Load Temporary Add-on...**
3. Select the file **`extension-firefox/manifest.json`**.
4. Pin the extension icon to your toolbar to access the Dashboard.

</details>

<details>
<summary><b>Apple Safari (macOS)</b></summary>

1. Run Apple's built-in converter from the repository root:
   ```bash
   xcrun safari-web-extension-converter extension/ --project-location ./safari-build
   ```
2. Open the generated Xcode project, press **Run (⌘R)** to build the app.
3. In Safari, go to **Settings → Extensions** and enable **Universal AI Browser Bridge**.

</details>

---

### Step 4: Connect Your AI Agents

Add the MCP server configuration to **any or all** of the AI agents you use. Replace `<FULL_PATH>` with your actual path to `universal-ai-browser-bridge`.

<details open>
<summary><b>1. Antigravity</b></summary>

Open your MCP config file:
- **Windows:** `C:\Users\<YourUser>\.gemini\config\mcp_config.json`
- **macOS / Linux:** `~/.gemini/config/mcp_config.json`

Add `"browser-bridge"` inside `"mcpServers"`:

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

Reload/restart Antigravity to activate the server.

</details>

<details>
<summary><b>2. Claude Desktop</b></summary>

Open your Claude Desktop config file:
- **Windows:** `%APPDATA%\Claude\claude_desktop_config.json`
- **macOS:** `~/Library/Application Support/Claude/claude_desktop_config.json`

Add `"browser-bridge"` inside `"mcpServers"`:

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

Fully quit and reopen Claude Desktop.

</details>

<details>
<summary><b>3. Claude Code CLI</b></summary>

Run this single command in your terminal:

```bash
claude mcp add browser-bridge -e CHROME_BRIDGE_PORT=18923 -e CHROME_BRIDGE_AGENT_NAME="Claude Code" -- node "<FULL_PATH>/mcp-server/index.js"
```

Verify with:
```bash
claude mcp list
```

</details>

<details>
<summary><b>4. OpenAI Codex CLI</b></summary>

Open `~/.codex/config.toml` (or `%USERPROFILE%\.codex\config.toml` on Windows) and add:

```toml
[mcp_servers.browser-bridge]
command = "node"
args = ["<FULL_PATH>/mcp-server/index.js"]
env = { CHROME_BRIDGE_PORT = "18923", CHROME_BRIDGE_AGENT_NAME = "Codex" }
```

Restart your Codex session.

</details>

<details>
<summary><b>5. Cursor / Windsurf</b></summary>

Open **Settings → MCP → Add new global MCP server** (or edit `~/.cursor/mcp.json`) and add:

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

1. Click the **Universal AI Browser Bridge** icon in your browser toolbar.
2. Within 3 seconds of starting your AI agent, the badge should turn **green (`ON`)** and the Dashboard will show:
   - Status: **`CONNECTED`**
   - **Connected Agents:** chips for each connected agent (e.g., `Antigravity`, `Claude Code`)
3. Try asking your AI agent:
   > *"Check my browser status and list all my open tabs."*
   > *"Take a screenshot of my active tab and tell me what's on the screen."*

---

## 🎛️ Using the Control Dashboard

Click the extension icon anytime to manage permissions in real time (changes take effect immediately — no restart needed):

| Tab | Controls | What It Does |
| --- | --- | --- |
| **Top Bar** | **Bridge Power** | Instant master kill-switch. Turning it OFF blocks all agent commands immediately. |
| **Permissions** | **Full Access Mode** | 1-click toggle to enable/disable all 5 browser capability groups together. |
| **Permissions** | **Granular Toggles** | Individually allow or block: **Read Pages & Tabs**, **Take Screenshots**, **Click/Type/Scroll**, **Tabs & Navigation**, and **Execute Custom JS**. |
| **Privacy & Bank** | **Block Banking & Payment Sites** | *(ON by default)* Blocks access to banking/payment domains (PayPal, Stripe, bKash, Nagad, major banks, `/checkout`, `/billing`, etc.). Toggle OFF if you explicitly want access. |
| **Privacy & Bank** | **Mask Bank/Card Numbers & Passwords** | *(ON by default)* Automatically replaces password inputs, 13–19 digit bank/card numbers, and IBANs with `[REDACTED]`. |
| **Privacy & Bank** | **Custom Blocked Domains** | Add any domain (one per line, e.g. `mail.google.com`) that agents must never read or touch. |
| **Activity** | **Live Command History** | Shows the last 30 commands with timestamp, agent name, action, target, and success/blocked indicator. |

---

## 🧰 Complete MCP Tool Reference (14 Tools)

| Tool | Permission Group | Description |
| --- | --- | --- |
| `browser_status` | Always | Connection health, connected agents, active permissions & active tab summary |
| `list_tabs` | Read | Lists all open tabs across every browser window |
| `get_page_content` | Read | Extracts visible page text, title, URL, and interactive elements with CSS selectors |
| `query_elements` | Read | Inspects elements matching a CSS selector (text, values, visibility, bounding rect) |
| `take_screenshot` | Screenshot | Captures a PNG screenshot of the visible tab and sends it directly to the AI agent |
| `click_element` | Interact | Clicks an element by CSS selector or by visible button/link text |
| `type_text` | Interact | Types/fills into `<input>`, `<textarea>`, or `contenteditable` (React/Vue/Angular compatible) |
| `scroll_page` | Interact | Scrolls up, down, to top/bottom, or scrolls a target element into view |
| `wait_for_selector` | Interact | Waits up to `timeoutMs` for a dynamically rendered element to appear |
| `open_tab` | Navigate | Opens a URL in a new tab and waits for it to load |
| `switch_tab` | Navigate | Focuses a specific tab and its browser window |
| `close_tab` | Navigate | Closes a tab by `tabId` |
| `navigate` | Navigate | Navigates to a URL or triggers `back`, `forward`, or `reload` |
| `execute_script` | Script | Runs custom async JavaScript inside the page and returns JSON-serializable results |

---

## 💡 Example Prompts to Try

- *"Look at my active tab and summarize the main points."*
- *"Open `https://news.ycombinator.com`, read the top 10 stories, and give me a quick summary."*
- *"Fill out the contact form on my current tab with my details and pause before clicking Submit."*
- *"Compare the pricing tables across the 3 tabs I have open right now."*
- *"Take a screenshot of my localhost app tab and tell me why the layout looks broken."*

---

## 🛠️ Troubleshooting

- **Extension shows `Offline` / red `!` badge:**
  - Make sure at least one configured AI agent (Antigravity, Claude, Codex, Cursor) is running so the MCP server is active.
  - Check that the port in the Dashboard (**Privacy & Bank → Local MCP Hub Port**, default `18923`) matches `CHROME_BRIDGE_PORT` in your agent's MCP config.
  - Click **Reconnect** in the Dashboard.
- **`Cannot inject script into restricted browser page`:**
  - Browsers forbid extensions from running scripts on internal pages like `chrome://extensions`, `edge://settings`, `about:config`, or the Chrome Web Store. Switch to a normal `http://` or `https://` tab.
- **`Blocked by Banking & Financial Sites Guard`:**
  - The privacy guard is working as intended. If you intentionally want to allow a financial site, open the Dashboard → **Privacy & Bank** and toggle off **Block Banking & Payment Sites**.
- **Want to use a different port?**
  - Change `CHROME_BRIDGE_PORT` in your MCP config (e.g. `"19900"`) and update the port in the Dashboard → **Privacy & Bank** → **Save**.

---

## 📂 Project Structure

```text
universal-ai-browser-bridge/
├── extension/              # Chromium Manifest V3 extension (Chrome, Edge, Brave, Opera, Vivaldi, Arc)
│   ├── manifest.json
│   ├── background.js       # Always-on WebSocket client, permission engine & privacy guard
│   ├── popup.html          # 3-tab Control Dashboard UI
│   ├── popup.css
│   └── popup.js
├── extension-firefox/      # Firefox / Zen / LibreWolf Manifest V3 extension (Gecko)
│   └── ...
├── mcp-server/             # Universal Multi-Agent MCP Server & Local WebSocket Hub
│   ├── index.js
│   └── package.json
├── LICENSE
└── README.md
```

---

## 📄 License

Released under the [MIT License](LICENSE). Contributions, issues, and feature requests are welcome!

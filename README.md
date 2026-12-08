# Universal AI Browser Bridge (Extension + Multi-Agent MCP Hub)

An always-on, **cross-browser** extension + **universal multi-agent MCP server** that gives **Antigravity, Claude Desktop, Claude Code, OpenAI Codex CLI, Cursor, Windsurf**, and any other MCP-compatible AI agent full, permission-controlled access to your live browser.

## Highlights

- **Multi-Agent Hub (Simultaneous Connections):** Run Antigravity, Claude, Codex, and Cursor **at the same time** with zero port conflicts. The first MCP server hosts the local WebSocket Hub (`ws://127.0.0.1:18923`); additional agents automatically attach as Peer Relays and promote themselves if the primary Hub exits.
- **Built-in Control Dashboard:** Click the extension icon to open a clean dashboard with:
  - **Bridge Power** instant kill-switch
  - **Connected Agents** live chips showing which AI agents are connected right now
  - **Full Access Mode** 1-click preset or granular toggles (**Read Pages & Tabs**, **Take Screenshots**, **Click/Type/Scroll**, **Tabs & Navigation**, **Execute Custom JS**)
  - **Privacy & Banking Guard:** Toggleable auto-block for banking/payment sites (PayPal, Stripe, bKash, Nagad, major banks, checkout pages) + automatic masking of password fields, 13–19 digit bank/card numbers, and IBANs + custom Blocked Domains list
  - **Live Activity Log:** See every command executed, which agent ran it, and whether it succeeded or was blocked
- **Cross-Browser Support:**
  - `extension/` — **Chrome, Microsoft Edge, Brave, Opera, Vivaldi, Arc, Chromium** (Manifest V3)
  - `extension-firefox/` — **Firefox, Zen Browser, LibreWolf, Floorp, Waterfox** (Manifest V3 Gecko)
  - **Safari (macOS):** Convert `extension/` with `xcrun safari-web-extension-converter extension/`

---

## Quick Start

### 1. Install MCP Server Dependencies

```bash
git clone https://github.com/itnafi1000-del/universal-ai-browser-bridge.git
cd universal-ai-browser-bridge/mcp-server
npm install
```

### 2. Load the Browser Extension

#### Chrome / Edge / Brave / Opera / Vivaldi / Arc
1. Open your browser's extensions page (`chrome://extensions`, `edge://extensions`, `brave://extensions`, `opera://extensions`, or `vivaldi://extensions`).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select the `extension/` folder.

#### Firefox / Zen Browser / LibreWolf / Floorp
1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on...** and select `extension-firefox/manifest.json`.

#### Safari (macOS)
```bash
xcrun safari-web-extension-converter extension/ --project-location ./safari-build
```
Build and run the generated Xcode project, then enable the extension in Safari Settings.

---

### 3. Connect Your AI Agents

Replace `<PATH_TO_REPO>` with the full path to this repository (use forward slashes `/` on Windows).

#### Antigravity (`~/.gemini/config/mcp_config.json`)
```json
{
  "mcpServers": {
    "browser-bridge": {
      "command": "node",
      "args": ["<PATH_TO_REPO>/mcp-server/index.js"],
      "env": {
        "CHROME_BRIDGE_PORT": "18923",
        "CHROME_BRIDGE_AGENT_NAME": "Antigravity"
      }
    }
  }
}
```

#### Claude Desktop (`claude_desktop_config.json`)
```json
{
  "mcpServers": {
    "browser-bridge": {
      "command": "node",
      "args": ["<PATH_TO_REPO>/mcp-server/index.js"],
      "env": {
        "CHROME_BRIDGE_PORT": "18923",
        "CHROME_BRIDGE_AGENT_NAME": "Claude Desktop"
      }
    }
  }
}
```

#### Claude Code CLI
```bash
claude mcp add browser-bridge -e CHROME_BRIDGE_PORT=18923 -e CHROME_BRIDGE_AGENT_NAME="Claude Code" -- node "<PATH_TO_REPO>/mcp-server/index.js"
```

#### OpenAI Codex CLI (`~/.codex/config.toml`)
```toml
[mcp_servers.browser-bridge]
command = "node"
args = ["<PATH_TO_REPO>/mcp-server/index.js"]
env = { CHROME_BRIDGE_PORT = "18923", CHROME_BRIDGE_AGENT_NAME = "Codex" }
```

#### Cursor / Windsurf (`mcp.json`)
```json
{
  "mcpServers": {
    "browser-bridge": {
      "command": "node",
      "args": ["<PATH_TO_REPO>/mcp-server/index.js"],
      "env": {
        "CHROME_BRIDGE_PORT": "18923",
        "CHROME_BRIDGE_AGENT_NAME": "Cursor"
      }
    }
  }
}
```

---

## Available MCP Tools (14)

| Tool | Permission Group | Description |
| --- | --- | --- |
| `browser_status` | Always | Connection status, connected agents, active tab & permission summary |
| `list_tabs` | Read | List all open tabs across all windows |
| `get_page_content` | Read | Read page text, title, URL & interactive elements with selectors |
| `query_elements` | Read | Query DOM elements by CSS selector |
| `take_screenshot` | Screenshot | Capture PNG screenshot of the visible tab |
| `click_element` | Interact | Click by CSS selector or visible text |
| `type_text` | Interact | Fill inputs/textareas/contenteditable (React/Vue/Angular compatible) |
| `scroll_page` | Interact | Scroll up/down/top/bottom or scroll element into view |
| `wait_for_selector` | Interact | Wait for dynamic elements to appear |
| `open_tab` | Navigate | Open a new tab |
| `switch_tab` | Navigate | Focus a tab and its window |
| `close_tab` | Navigate | Close a tab |
| `navigate` | Navigate | Go to URL, back, forward, or reload |
| `execute_script` | Script | Execute custom JavaScript inside the page |

## Security Model

- WebSocket server binds strictly to `127.0.0.1` (localhost only — unreachable from external networks).
- Banking & payment site guard and sensitive number/password masking are **ON by default** and can be toggled anytime in the Dashboard.
- One-click **Bridge Power** kill-switch immediately halts all agent requests.

## License

MIT

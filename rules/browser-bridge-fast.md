---
trigger: model_decision
description: Decide when to use Antigravity's built-in browser vs. the user's personal browser-bridge MCP extension, and always use lower-tier fast models (flash_lite / flash) with token-efficient workflows for browser-bridge tasks.
---

# Browser Routing & Low-Token Execution Rule

## 1. Built-in Browser vs. `browser-bridge` Extension (Strict Routing)

- **Use Antigravity's built-in `browser` subagent** for any task that does **NOT** need the user's personal logged-in browser:
  - General public website browsing, web research, reading public pages, checking public pricing/docs, or previewing/testing local dev servers (`localhost`) that don't rely on the user's personal browser sessions.
- **Use the `browser-bridge` MCP extension ONLY** when the task needs the user's personal browser or accounts:
  - Logged-in accounts and personal web apps (e.g. **YouTube Studio**, **WhatsApp Web**, **Messenger**, **Telegram Web**, personal admin panels, Notion, Google Drive, social media accounts).
  - Personal browser automations (uploading videos/files from disk, copying from the user's active tab, managing personal downloads, or inspecting tabs the user already has open).

## 2. Fast & Low-Token Execution for `browser-bridge`

Whenever executing tasks via `browser-bridge`:

1. **Always use lower-tier, fast, low-cost models:**
   - Delegate browser automation loops to a subagent (`invoke_subagent` with `TypeName: "self"`, `Role: "Browser Automation Worker"`) using **`Model: "flash_lite"`** for straightforward/repetitive steps (clicking, typing, uploading, copying, tab switching) or **`Model: "flash"`** for multi-step dynamic workflows.
   - Do **not** spend heavy/high-tier model turns on routine browser clicking, scrolling, or form filling.

2. **Use the lowest-token `browser-bridge` tools in this order:**
   - Use `open_tab` or `navigate` (they automatically return the initial compact `page_snapshot`).
   - Use `page_snapshot` (viewport-filtered `[e1]` refs) instead of `get_page_content` or `take_screenshot`. Pass `diffOnly: true` for incremental checks.
   - Use `copy_content` (`selection`, `element`, `page`, `code`, or `url`) to copy text/code directly to the clipboard and read it cleanly.
   - Pass short `ref` IDs (`ref: "e1"`) to `click_element` and `type_text` instead of CSS selectors.
   - Combine sequential steps into a single **`batch_actions`** call (`diffOnly: true`) to minimize LLM turns.
   - Use **`upload_file`** directly with the local disk path (unlimited size via CDP) for YouTube Studio or any upload form, and **`chat_app`** for WhatsApp/Messenger/Telegram.
   - Only call `take_screenshot` (JPEG default) when visual verification is strictly necessary.

---
trigger: model_decision
description: Use lower-tier fast models (flash_lite / flash) and token-efficient workflows whenever controlling the user's browser via the browser-bridge MCP server.
---

# Browser Bridge — Fast & Low-Token Execution Rule

When a user asks to browse, inspect pages, fill forms, upload videos/files, or run multi-step web automations using the `browser-bridge` MCP server:

1. **Always use lower-tier, fast, low-cost models for browser execution:**
   - Delegate browser automation loops to a subagent (e.g., `invoke_subagent` with `TypeName: "self"`, `Role: "Browser Automation Worker"`) using **`Model: "flash_lite"`** for straightforward/repetitive steps (clicking, typing, uploading, tab switching) or **`Model: "flash"`** for multi-step dynamic workflows.
   - Do **not** spend heavy/high-tier model turns on routine browser clicking, scrolling, or form filling.

2. **Use the lowest-token `browser-bridge` tools in this order:**
   - Use `open_tab` or `navigate` (they automatically return the initial compact `page_snapshot`).
   - Use `page_snapshot` (viewport-filtered `[e1]` refs) instead of `get_page_content` or `take_screenshot`. Pass `diffOnly: true` for incremental checks.
   - Pass short `ref` IDs (`ref: "e1"`) to `click_element` and `type_text` instead of CSS selectors.
   - Combine sequential steps (typing multiple fields, clicking checkboxes, clicking Next) into a single **`batch_actions`** call (`diffOnly: true`) to minimize LLM turns.
   - Use **`upload_file`** directly with the local disk path (unlimited size via CDP) for YouTube Studio or any upload form.
   - Only call `take_screenshot` (JPEG default) when visual verification is strictly necessary.

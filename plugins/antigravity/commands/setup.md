---
description: Check whether the local Antigravity CLI is ready and optionally toggle the stop-time review gate
argument-hint: '[--enable-review-gate|--disable-review-gate]'
allowed-tools: Bash(node:*), Bash(curl:*), Bash(powershell:*), AskUserQuestion
---

Run:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/antigravity-companion.mjs" setup --json $ARGUMENTS
```

If the result says Antigravity CLI (`agy`) is unavailable:
- Use `AskUserQuestion` exactly once to ask whether Claude should install Antigravity CLI now.
- Put the install option first and suffix it with `(Recommended)`.
- Use these two options:
  - `Install Antigravity CLI (Recommended)`
  - `Skip for now`
- If the user chooses install:
  - On macOS/Linux, run:
```bash
curl -fsSL https://antigravity.google/cli/install.sh | bash
```
  - On Windows, run:
```powershell
powershell -NoProfile -Command "irm https://antigravity.google/cli/install.ps1 | iex"
```
- Then rerun:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/antigravity-companion.mjs" setup --json $ARGUMENTS
```

If Antigravity CLI is already installed:
- Do not ask about installation.

Output rules:
- Present the final setup output to the user.
- If installation was skipped, present the original setup output.
- If Antigravity CLI is installed but not authenticated, preserve the guidance to run `!agy` to sign in (or configure `GEMINI_API_KEY` with `"modelProvider": "gemini"` in `~/.gemini/antigravity-cli/settings.json`).

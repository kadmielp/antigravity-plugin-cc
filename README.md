# Antigravity plugin for Claude Code

Use Google Antigravity (`agy`) from inside Claude Code for code reviews or to delegate tasks to Antigravity.

This plugin is for Claude Code users who want an easy way to use Antigravity's frontier Gemini 4 models, read-only code reviews, adversarial challenge reviews, and autonomous rescue tasks directly from the Claude Code workflow they already have.

## What You Get

- `/antigravity:review` for a normal read-only Antigravity code review
- `/antigravity:adversarial-review` for a steerable challenge review
- `/antigravity:rescue`, `/antigravity:transfer`, `/antigravity:status`, `/antigravity:result`, and `/antigravity:cancel` to delegate work, hand off sessions, and manage background jobs

## Requirements

- **Google Account (Free, Google AI Pro, or Google AI Ultra), Gemini Enterprise, Gemini API key, or Google Cloud ADC.**
  - Usage counts against your Antigravity account quota or API billing. [Learn more](https://antigravity.google/docs/plans).
- **Node.js 18.18 or later**
- **Antigravity CLI (`agy`)**

## Install

Add the marketplace in Claude Code:

```bash
/plugin marketplace add kadmielp/antigravity-plugin-cc
```

Install the plugin:

```bash
/plugin install antigravity@antigravity
```

Reload plugins:

```bash
/reload-plugins
```

Then run:

```bash
/antigravity:setup
```

`/antigravity:setup` checks whether the `agy` CLI is installed and authenticated. If `agy` is missing, it can offer to install Antigravity CLI for you.

If you prefer to install Antigravity CLI yourself:

**macOS / Linux:**

```bash
curl -fsSL https://antigravity.google/cli/install.sh | bash
```

**Windows (PowerShell):**

```powershell
irm https://antigravity.google/cli/install.ps1 | iex
```

If `agy` is installed but not signed in yet, run:

```bash
!agy
```

After install, you should see:

- the slash commands listed below
- the `antigravity:antigravity-rescue` subagent in `/agents`

One simple first run is:

```bash
/antigravity:review --background
/antigravity:status
/antigravity:result
```

## Usage

### `/antigravity:review`

Runs a normal read-only Antigravity review on your current work.

> [!NOTE]
> Code review especially for multi-file changes might take a while. It's generally recommended to run it in the background.

Use it when you want:

- a review of your current uncommitted changes
- a review of your branch compared to a base branch like `main`

Use `--base <ref>` for branch review. It also supports `--wait` and `--background`. It is not steerable and does not take custom focus text. Use [`/antigravity:adversarial-review`](#antigravityadversarial-review) when you want to challenge a specific decision or risk area.

Examples:

```bash
/antigravity:review
/antigravity:review --base main
/antigravity:review --background
```

This command is read-only and will not perform any changes. When run in the background you can use [`/antigravity:status`](#antigravitystatus) to check on the progress and [`/antigravity:cancel`](#antigravitycancel) to cancel the ongoing task.

### `/antigravity:adversarial-review`

Runs a **steerable** review that questions the chosen implementation and design.

It can be used to pressure-test assumptions, tradeoffs, failure modes, and whether a different approach would have been safer or simpler.

It uses the same review target selection as `/antigravity:review`, including `--base <ref>` for branch review.
It also supports `--wait` and `--background`. Unlike `/antigravity:review`, it can take extra focus text after the flags.

Use it when you want:

- a review before shipping that challenges the direction, not just the code details
- review focused on design choices, tradeoffs, hidden assumptions, and alternative approaches
- pressure-testing around specific risk areas like auth, data loss, rollback, race conditions, or reliability

Examples:

```bash
/antigravity:adversarial-review
/antigravity:adversarial-review --base main challenge whether this was the right caching and retry design
/antigravity:adversarial-review --background look for race conditions and question the chosen approach
```

This command is read-only. It does not fix code.

### `/antigravity:rescue`

Hands a task to Antigravity through the `antigravity:antigravity-rescue` subagent.

Use it when you want Antigravity to:

- investigate a bug
- try a fix
- continue a previous Antigravity task
- take a faster or deeper pass with a specific Gemini 4 or partner model

> [!NOTE]
> Depending on the task and the model you choose these tasks might take a long time and it's generally recommended to force the task to be in the background or move the agent to the background.

It supports `--background`, `--wait`, `--resume`, and `--fresh`. If you omit `--resume` and `--fresh`, the plugin can offer to continue the latest rescue thread for this repo.

Examples:

```bash
/antigravity:rescue investigate why the tests started failing
/antigravity:rescue fix the failing test with the smallest safe patch
/antigravity:rescue --resume apply the top fix from the last run
/antigravity:rescue --model gemini-4-argon-high --effort medium investigate the flaky integration test
/antigravity:rescue --model flash fix the issue quickly
/antigravity:rescue --background investigate the regression
```

You can also just ask for a task to be delegated to Antigravity:

```text
Ask Antigravity to redesign the database connection to be more resilient.
```

**Notes:**

- if you do not pass `--model` or `--effort`, Antigravity chooses its own defaults.
- shorthand aliases map cleanly:
  - `flash` -> `gemini-3.8-flash-high`
  - `neon` -> `gemini-4-neon-high`
  - `argon` -> `gemini-4-argon-high`
  - `hydrogen` -> `gemini-4-hydrogen-high`
  - `carbon` -> `gemini-4-carbon-high`
  - `orchestrator` -> `gemini-pro-orchestrator-neon`
- follow-up rescue requests can continue the latest Antigravity task in the repo

### `/antigravity:transfer`

Creates a persistent Antigravity conversation from the current Claude Code session and prints an `agy --conversation <session-id>` command.

Use it when you started a debugging or implementation conversation in Claude Code and want to continue that same context directly in Antigravity CLI (`agy`).

Examples:

```bash
/antigravity:transfer
/antigravity:transfer --source ~/.claude/projects/-Users-me-repo/<session-id>.jsonl
```

The plugin's existing `SessionStart` hook supplies the current transcript path automatically; `--source` is available as a manual override. The source must be under `~/.claude/projects`.

### `/antigravity:status`

Shows running and recent Antigravity jobs for the current repository.

Examples:

```bash
/antigravity:status
/antigravity:status task-abc123
```

Use it to:

- check progress on background work
- see the latest completed job
- confirm whether a task is still running

### `/antigravity:result`

Shows the final stored Antigravity output for a finished job.
When available, it also includes the Antigravity session ID so you can reopen that run directly in Antigravity with `agy --conversation <session-id>`.

Examples:

```bash
/antigravity:result
/antigravity:result task-abc123
```

### `/antigravity:cancel`

Cancels an active background Antigravity job.

Examples:

```bash
/antigravity:cancel
/antigravity:cancel task-abc123
```

### `/antigravity:setup`

Checks whether Antigravity CLI (`agy`) is installed and authenticated.
If `agy` is missing, it can offer to install Antigravity CLI for you.

You can also use `/antigravity:setup` to manage the optional review gate.

#### Enabling review gate

```bash
/antigravity:setup --enable-review-gate
/antigravity:setup --disable-review-gate
```

When the review gate is enabled, the plugin uses a `Stop` hook to run a targeted Antigravity review based on Claude's response. If that review finds issues, the stop is blocked so Claude can address them first.

> [!WARNING]
> The review gate can create a long-running Claude/Antigravity loop and may drain usage limits quickly. Only enable it when you plan to actively monitor the session.

## Typical Flows

### Review Before Shipping

```bash
/antigravity:review
```

### Hand A Problem To Antigravity

```bash
/antigravity:rescue investigate why the build is failing in CI
```

### Start Something Long-Running

```bash
/antigravity:adversarial-review --background
/antigravity:rescue --background investigate the flaky test
```

Then check in with:

```bash
/antigravity:status
/antigravity:result
```

## Antigravity Integration

The Antigravity plugin wraps the [Antigravity CLI (`agy`)](https://antigravity.google/docs/cli/headless) headless JSON streaming interface (`--input-format stream-json --output-format stream-json`) and reuses a shared session broker so multi-turn work, cancellation, and background jobs stay fast and reliable. It uses the global `agy` binary installed in your environment and picks up your existing `~/.gemini/antigravity-cli/settings.json` configuration.

### Common Configurations

If you want to change the default model or execution settings that get used by `agy`, configure `~/.gemini/antigravity-cli/settings.json`:

```json
{
  "model": "Gemini 4 Neon (High)",
  "agentMode": "auto"
}
```

Or to authenticate directly with a Gemini API key instead of Google Account OAuth:

```json
{
  "modelProvider": "gemini"
}
```

and export `GEMINI_API_KEY` in your shell environment. Check out the [Antigravity CLI reference](https://antigravity.google/docs/cli/reference) for all configuration options.

### Moving The Work Over To Antigravity

Delegated tasks and any stop gate runs can be directly resumed inside Antigravity CLI by running `agy --conversation <session-id>` using the session ID printed by `/antigravity:result` or `/antigravity:status`.

### Timeouts

Each Antigravity turn defaults to a 30-minute timeout (`--print-timeout 1800s`). You can override it via `ANTIGRAVITY_TASK_TIMEOUT_MS`:

```bash
export ANTIGRAVITY_TASK_TIMEOUT_MS=3600000  # 60 minutes
```

## FAQ

### Do I need a separate Antigravity account for this plugin?

If you are already signed into `agy` (or Antigravity App / IDE) on this machine, that account works immediately here too. This plugin uses your local Antigravity CLI authentication.

If you have not signed in yet, run `!agy` in Claude Code (or `agy` in a terminal) to sign in with your Google Account, or configure `GEMINI_API_KEY` with `"modelProvider": "gemini"` in `~/.gemini/antigravity-cli/settings.json`. Run `/antigravity:setup` to verify readiness.

### Does the plugin use a separate Antigravity runtime?

No. This plugin delegates through your local [Antigravity CLI (`agy`)](https://antigravity.google/docs/cli/reference) on the same machine.

That means:

- it uses the same `agy` install you would use directly
- it uses the same local authentication state
- it uses the same repository checkout and machine-local environment

### Will it use the same Antigravity config I already have?

Yes. Because the plugin invokes your local `agy` binary, your existing sign-in method and `~/.gemini/antigravity-cli/settings.json` still apply.

### Can I point Antigravity to a custom Gemini endpoint?

Yes. Set `GOOGLE_GEMINI_BASE_URL` in your environment alongside `"modelProvider": "gemini"` and `GEMINI_API_KEY`, as documented in the [Antigravity authentication guide](https://antigravity.google/docs/install).

### Is it allowed to call `agy` from Claude Code like this?

Yes. The [Google Antigravity FAQ](https://antigravity.google/docs/faq) says that running the unmodified Antigravity CLI in headless mode, including calling it as a tool or subagent from another harness, is permitted under the Antigravity Terms of Service. That is how this plugin works:

- it runs your own, unmodified `agy` binary with its documented flags
- it never reads, copies, or forwards your Antigravity credentials or OAuth tokens
- it sends whole tasks to Antigravity, which runs its own agent loop and tools; it does not use Antigravity as a raw model proxy
- each user runs it with their own account; entitlements are not shared or pooled

The same FAQ says that violations can lead to suspension of Antigravity access. Read it yourself before relying on this summary.

## Disclaimer

This plugin and repository are provided **"as is"**, without warranty of any kind, express or implied. The author is **not responsible** for any excessive token consumption, API charges, quota exhaustion, billing overages, or unexpected costs incurred through your Google Antigravity, Gemini API, or LLM provider accounts when delegating tasks, reviewing code, or running background sessions. Users are advised to monitor their own quota, usage limits, and billing dashboards responsibly.

You are responsible for making sure your own use of Google Antigravity complies with Google's Terms of Service and usage policies. The author is **not responsible** for any violation of those terms, or for any suspension or other action Google takes against your account as a result.

## Acknowledgements

- Adapted from OpenAI's [codex-plugin-cc](https://github.com/openai/codex-plugin-cc.git) using **Google Antigravity** powered by **Gemini 4 Argon**.
- This project was built independently, but thanks to Peter Souter, whose own plugin ([petems/antigravity-plugin-cc](https://github.com/petems/antigravity-plugin-cc)) was a useful reference for `agy` headless print-mode behavior (workspace directory resolution, silent permission auto-denial detection, startup `stderr` filtering, turn timeouts, and aggregate untracked file limits).

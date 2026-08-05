# claude-code-statusline

A four-line status line for [Claude Code](https://claude.com/claude-code). It answers the two questions you actually keep asking mid-session: **how full is my context window**, and **how close am I to my usage limits**.

Pure Node, no dependencies, no install step beyond dropping in one file.

```
Opus │ main ~3 +1 ↑2 +412-87 │ quality │ refactor the auth middleware
Ctx: ▓▓▓▓▓▓▓▓▓▓▓░░░░░░░░░░░░░░ 44% 88.2K/200.0K │ 5h: ████████▎███░░░░░░░░░░░░░ 46% ~2h11m
7dy: ██████████▎░░░░░░░░░░░░░░ 41% ~4d 3h │ Extra: ██░░░░░░░░░░░░░░░░░░ $4.20/$50.00
Son: ███▎░░░░░░░░░░░░░░░░░░░░░ 12% │ Cache: 88% 1.2Mr/34.0Kw │ 1h 12m (API 18m 3s)
```

**Line 1** — the model you're on, then git branch, `~modified` / `+staged` file counts, `↑unpushed` commits, lines added/removed this session, model profile, and your current in-progress todo.

The model badge leads the line and is colour-coded per family — **Opus** magenta, **Sonnet** cyan, **Haiku** green, **Fable** yellow — so you can tell at a glance which model a session is on without reading the word. An unrecognised model falls back to the first word of its name, dimmed.

**Line 2** — context window used, then your 5-hour usage window.

**Line 3** — your 7-day window, plus extra-usage credits if you have them enabled.

**Line 4** — 7-day Sonnet-specific window, cache hit rate, session and API duration.

### The pace marker

The bright `▎` inside each usage bar is where your spend *should* be if you burned the window evenly. Fill to the left of it is normal (green/amber/red by level); fill past it turns **magenta**, which means you're ahead of pace and will hit the limit before the window resets. It's the difference between "41% used" and "41% used with six days still to go".

## Install

Paste this into Claude Code and let it do the work:

```
Install the Claude Code statusline from https://github.com/lucasyhzhu-debug/claude-code-statusline:

1. Check `node --version` — if Node is missing, stop and tell me to install it.
2. Download https://raw.githubusercontent.com/lucasyhzhu-debug/claude-code-statusline/main/statusline-vbw.cjs
   to ~/.claude/statusline-vbw.cjs (create ~/.claude if needed).
3. In ~/.claude/settings.json, add or replace the "statusLine" key with:
   { "type": "command", "command": "node <absolute path to that file, forward slashes>" }
   Merge into the existing file — preserve every other setting.
4. Test it: pipe {"model":{"display_name":"test"},"workspace":{"current_dir":"."},"session_id":"test"}
   into `node ~/.claude/statusline-vbw.cjs` and confirm it exits 0 and prints four lines.
5. Tell me to restart Claude Code.
```

<details>
<summary>Or do it by hand</summary>

```bash
mkdir -p ~/.claude
curl -fsSL https://raw.githubusercontent.com/lucasyhzhu-debug/claude-code-statusline/main/statusline-vbw.cjs \
  -o ~/.claude/statusline-vbw.cjs
```

Then add to `~/.claude/settings.json`, keeping your other settings intact:

```json
{
  "statusLine": {
    "type": "command",
    "command": "node /absolute/path/to/.claude/statusline-vbw.cjs"
  }
}
```

Use forward slashes in the path even on Windows. Restart Claude Code.

</details>

## Requirements

- Node 18+ (uses only built-ins)
- Git on `PATH` for the branch/diff segments — without it those segments are simply omitted
- A Claude subscription login for the usage bars. On an API key there are no usage windows to report, so line 3 reads `Limits: N/A (using API key)` and the bars are hidden.

## How the usage bars work

Claude Code hands the status line a JSON payload on stdin covering context, cost and duration — that's where lines 2 and 4 come from. Usage *limits* aren't in that payload, so the script reads your OAuth token from `~/.claude/.credentials.json` and calls Anthropic's own `api.anthropic.com/api/oauth/usage` endpoint for them.

Worth knowing before you run it:

- The token goes to Anthropic and nowhere else. There is no telemetry in this script and no third-party host.
- That call is cached for 60 seconds; git and project state are cached for 5 seconds. A status line renders on every turn, so caching keeps it cheap.
- If the token is missing or expired, the bars degrade to a message (`auth expired (run /login)`) rather than breaking the line.

## Optional: GSD project awareness

If the current directory has a `.planning/` folder (the layout used by the [GSD](https://github.com/glittercowboy/get-shit-done) workflow), line 1 picks up plan counts, QA state and live build progress from it. If you don't use that workflow you'll never see those segments — the script just shows `no project` alongside your git info.

One caveat if you do: when `.planning/` exists, the script appends per-agent cost deltas to `.planning/.cost-ledger.json` on each render. Add it to your `.gitignore` or it'll show up as an untracked file.

## Known rough edge

The 5-second state cache is stored per-machine, not per-directory. Switch between two repos inside the same 5 seconds and line 1 can briefly show the other repo's branch. It self-corrects on the next render.

## Tests

```bash
npm test        # or: node --test ./test/statusline.test.cjs
```

17 tests covering the render paths (no project / git only / `.planning` / active build), model badge colours, separator hygiene, context and cache math, and malformed-stdin handling. They're hermetic: each case gets its own temp `TMPDIR` and a pre-seeded cache, so no test touches the network or your real config.

## Credit

Ported to plain Node from the VBW dashboard status line. MIT licensed — fork it and change the layout to whatever you actually want to look at.

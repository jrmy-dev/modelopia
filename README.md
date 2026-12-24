# Modelopia

<p align="center"><img src="assets/brand/logo.png" alt="Modelopia" width="600" /></p>

A tiny 3D world of floating islands where your AI coding agents live while they work.

Every coding session gets its own island, named after its project. The agent running it walks
between stations as it reads, edits, runs commands or searches the web, and the helpers it spawns
parachute in to lend a hand. A central islet shows how much of each subscription is left.

**[Try the live demo](https://modelopia.byjrmy.dev/demo/)**: it runs in your browser with simulated
sessions, no install needed. More on [modelopia.byjrmy.dev](https://modelopia.byjrmy.dev).

<p align="center"><a href="https://modelopia.byjrmy.dev/demo/"><img src="assets/brand/demo.gif" alt="Sessions as islands, sub-agents parachuting in, and a yellow ! when an agent needs you" width="720" /></a></p>

Supported CLIs: **Claude Code** (terminal and desktop app), **Codex CLI**, **Antigravity**,
**GitHub Copilot** (the `copilot` CLI and VS Code agent mode) and **OpenCode** (sessions and agents only, no usage gauge).

## How it works

```
CLI hook ──► hooks/hook.mjs ──POST──► server (127.0.0.1:4517) ──WebSocket──► browser (three.js)
```

- Each CLI calls `hooks/hook.mjs` on its lifecycle events (OpenCode loads the `hooks/opencode.js`
  plugin instead). The relay has no dependencies, never writes to stdout (except the neutral reply
  Antigravity expects) and gives up after a few hundred milliseconds, so it cannot slow down or
  break the CLI.
- The server normalizes those events into agent states and pushes them to every open page.
- Hook events stay on your machine: the server only listens on `127.0.0.1`, unless you opt into
  [watching from another device](#watching-from-another-device).

### Privacy

- The hooks send the local server what the world needs to draw: event names, session and agent
  ids, the sub-agent type name, the id of the session that launched this one (if any), the CLI's
  process id, the project folder name, the tool name, the model, the kind of notification (such as
  a permission prompt), a few flags (failed, interrupted, whether someone is attending the session),
  and a short target (a file name without its folders, a command name without its arguments, a
  URL's host). No prompts, file contents, full paths or command arguments. The exact list is in
  `sanitize()` in `hooks/hook.mjs` and `send()` in `hooks/opencode.js`.
- Modelopia has no account, no telemetry and no analytics. The page loads nothing from the
  internet: fonts, icons and models are bundled.
- To fill the usage dock, the server runs CLIs you are already signed into, every five minutes:
  `agy usage --json` and `gh api copilot_internal/user`. Those CLIs reach their own services
  (Antigravity's, GitHub's) with your own credentials. The Claude probe is off unless you turn it
  on (see [where usage numbers come from](#where-usage-numbers-come-from)).

## What you see

![Coding sessions, each on its own island, with the usage dock at the bottom](assets/brand/archipelago.jpg)

| On screen | Meaning |
| --- | --- |
| Island and its flag | One session, named after its project and coloured by the CLI that runs it |
| Body colour | The CLI: Claude Code, Codex, Antigravity, Copilot or OpenCode |
| Head shape | Who made the model (Claude, GPT, Gemini, other) |
| Accessory | The model line: wizard hat for Fable, wreath for Opus, beret for Sonnet, sprout for Haiku, crown for GPT, headphones for Codex models, propeller for mini and nano, Saturn ring for Gemini Pro, bolt for Flash, neon rings for Neon |
| Library, workshop, console, observatory | Reading, editing, running a shell command, browsing the web |
| Dots over the head | Thinking |
| Yellow `!` | The agent is waiting for you |
| Puff of smoke | A tool call just failed |
| Small parachuting characters | Sub-agents; they jump into the campfire when done |
| Jars on the central islet | Remaining plan usage per subscription |
| A character in another CLI's colour | A session launched by another agent, shown as a guest on its host's island |

A session leaves the map after 30 minutes without any event (10 minutes for an idle OpenCode
session, since OpenCode has no event for closing one).

The chips at the bottom show what is left of each plan. Hover or click one for each window: what
is left, when it resets and, once it has seen ten minutes of your pace, roughly when it will run
out ("empty in ~2h10"). The gear at the end of the dock picks and orders the chips.

When an agent needs you, or finishes a turn that took more than a minute, the page plays a chime,
shows a desktop notification if the tab is in the background (allow notifications when asked) and
puts the number of waiting agents in the tab title. Clicking the notification follows that agent.

## Requirements

- Node.js 24 or later (the server runs TypeScript directly)
- Blender 4.2 or later, only to rebuild the 3D models

## Getting started

```sh
npm install
npm run hooks install   # register the hooks, see below
npm run dev             # http://127.0.0.1:4517
```

To try it without any CLI, run `npm run simulate` while the server is up (add `--swarm 50` for a
large workflow).

For everyday use, build once and run the production server:

```sh
npm run build
npm start
```

Click an island or a character to follow it and see what that agent did since the page opened.
Keys: `1`–`9` follow a session, `R` or `Esc` shows everything, `M` mutes alerts. `Esc` first
closes an open agent card or usage popover. `Enter` or `Space` on a session in the list follows it
and opens its lead agent's card, and `Tab` also reaches the usage chips and the gear. The gear in the
top-left panel holds the settings (sky, latitude, quality, chime volume, labels, animations).

Add `?compact=1` to the address for a small window, a picture-in-picture or an editor side panel:
only the world, the status badge and the usage chips remain.

### What `npm run hooks install` changes

It edits your user-level CLI configs, keeping a `.modelopia.bak` copy of each file the first time:

- `~/.claude/settings.json`: hooks for Claude Code events, and a status line wrapper (Claude Code
  only shares plan limits with its status line command). Your own status line keeps running behind
  it; the previous setting is saved in `~/.modelopia/statusline-previous.json`. The `Interrupt`
  hook, which ends the turn when you press Esc, needs Claude Code 2.1.335 or later: with an older
  version the installer skips it, so run the install again after updating.
- `~/.codex/hooks.json` (or under `$CODEX_HOME`): hooks for Codex CLI events.
- `~/.gemini/config/hooks.json`: a `modelopia` entry for Antigravity.
- `~/.copilot/hooks/modelopia.json` (or under `$COPILOT_HOME`): a file of its own for the Copilot
  CLI and VS Code agent mode, deleted on uninstall. Copilot has no hook for permission prompts, so
  its sessions never show the yellow `!`.
- `~/.config/opencode/plugins/modelopia.js` (or under `$XDG_CONFIG_HOME`): a one-line plugin
  that loads `hooks/opencode.js` from this repository, deleted on uninstall. OpenCode runs plugins
  in its background service: if sessions do not show up, run `opencode service restart`.

Preview with `npm run hooks install -- --dry-run`, check with `npm run hooks status`, and undo
everything with `npm run hooks uninstall`.

### Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `MODELOPIA_PORT` | `4517` | Port shared by the server, the hooks and the simulator |
| `MODELOPIA_IGNORE` | `observer-sessions` | Comma-separated project names whose sessions are ignored |
| `MODELOPIA_LAN` | off | Set to `on` (or start with `npm run start:lan`) to open the page from other devices on your network |
| `MODELOPIA_CLAUDE_POLL` | off | Set to `on` to enable the Claude usage probe (see below) |
| `AGY_BIN` | `agy` on the `PATH` | Path to the Antigravity CLI, used to read its quotas |

### Watching from another device

`npm run start:lan` makes the server listen on your network, so a phone or a TV on the same
wifi can open the address it prints (also shown in the page's settings). Those devices only
watch: events and usage are still accepted from this computer alone. There is no password, so
anyone on that network can see your project names and agent activity: use it on trusted
networks only. Windows asks once whether Node may accept connections on private networks.
Open it by IP address or by this computer's name (`desktop`, `desktop.local`, `desktop.lan`…):
the live feed refuses other host names, which keeps DNS-rebinding pages out.

### Where usage numbers come from

- **Claude**: from the status line wrapper, so only Claude Code terminal sessions update it;
  desktop app sessions still appear in the world, but do not report usage. With
  `MODELOPIA_CLAUDE_POLL=on`, when no terminal session has reported for five minutes and a
  Modelopia page is open, the server sends a one-word prompt to Haiku with `claude -p` to read the
  limits returned with the reply. This uses a small amount of your plan.
- **Codex**: from the newest session logs in `~/.codex/sessions` (or under `$CODEX_HOME`).
- **Antigravity**: from `agy usage --json`.
- **GitHub Copilot**: from `gh api copilot_internal/user`, if the GitHub CLI is signed in.
- **OpenCode**: none. It runs models from many providers, so there is no single plan to show.

The last known numbers are kept in `~/.modelopia/usage.json`.

### Other files read

- `~/.claude.json`: only the plan name (`planDisplayName`), to label the Claude chip.
- Claude Code session transcripts: the hook reads the tail of the transcript Claude Code points it
  to, only to find which model is answering.
- `~/.copilot/session-state/<session>/events.jsonl` (or under `$COPILOT_HOME`): the tail of the
  Copilot session log, to find the model and to notice a cancelled run, which fires no hook.

Nothing is written outside `~/.modelopia/` and the CLI configs listed above.

## Project layout

```
assets/   Blender script that builds every model into web/public/models.glb
hooks/    Hook relay, status line wrapper and OpenCode plugin
scripts/  Hook installer and session simulator
server/   HTTP + WebSocket server, event normalization, usage tracking
shared/   Protocol types shared by the server and the page
web/      three.js client (also builds the in-browser demo)
site/     Landing page and privacy page (modelopia.byjrmy.dev)
tests/    Node test runner suites
```

## Development

```sh
npm run typecheck
npm test
npm run build:site   # landing page, with the demo under site/dist/demo
```

Rebuild the models after changing `assets/build_assets.py`:

```sh
blender --background --factory-startup --python-exit-code 1 --python assets/build_assets.py               # writes web/public/models.glb
blender --background --factory-startup --python-exit-code 1 --python assets/build_assets.py -- --preview  # also renders assets/preview/ and saves assets/modelopia.blend
```

`--python-exit-code 1` makes a failing script exit non-zero, and `--factory-startup` keeps your own
add-ons out of the build.

## License

[MIT](LICENSE)

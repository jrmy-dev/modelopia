# Changelog

All notable changes to this project are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.1.0] - 2026-12-24

### Added

- Far islands and clouds fade into the colour of the sky behind them, and characters, trees and
  clouds get a thin edge light tinted by the hour, so silhouettes stay readable at night.
- A golden hour after sunrise and before sunset, cooler daytime shadows, a warm glow around the
  low sun and clouds that blush at dusk. Stars are no longer drawn by day.
- Lamps, lit windows and crystals glow after dusk and read as off by day; lanterns get a warm
  halo at night.
- Island particles are soft dots: petals, leaves and snow tumble, meadow and oasis motes become
  fireflies at night, and embers rise from every campfire.
- Tree crowns sway in a slow breeze, the island pennant flutters, and new islands land with a
  small springy overshoot.
- Characters ease from one pose to the next, a main agent hops when its turn ends, and a session
  left idle for a few minutes (less at night) dozes off with a drifting "z".
- On Low quality, characters standing on the ground get a soft contact shadow, and the parachute
  landing marker is a soft smudge.
- The usage jars' liquid tilts gently, shows a lighter level line and has small rising bubbles.
- Characters' eyes have highlights, the campfire has side flames, and the flag is a swallowtail
  pennant.
- Island undersides have hanging roots, vines and grass drips, and the rock darkens toward the tip.
- Round trees carry fruit or blossoms in the biome colour, and the pond has cattails and a lily.
- Rocks, foliage and trunks have a subtle hand-painted facet shading.
- The lantern has an iron cage, the library's book has two pages and a ribbon, the console shows
  lines of code, and the observatory door has a knob.
- Each usage chip shows a thin green, amber or red bar of what is left, dimmed when the reading is
  more than 15 minutes old.
- The agent card shows its CLI mark and colour, and its history is a timeline: solid dots for
  tools, hollow ones for thinking or idle, amber for waiting. Only the history scrolls.
- A session that starts waiting for you pulses its badge a few times.
- While the islands load, a "Gathering the islands…" hint appears, then the world fades in.
- On Android the browser bar follows the sky, and the favicon shows how many sessions are waiting
  when there are two or more.

### Changed

- The panels share a frosted glass with a thin lit edge, and their controls (slider, checkbox,
  menus, scrollbars) follow day and night. On Low quality they drop the background blur.
- Session rows highlight under the cursor, the followed island's row gets a bar in its CLI colour,
  and idle sessions are quieter.
- Buttons and chips respond to hover and press, and popovers, settings and the agent card fade in.
  All instant with reduced animations, which also stops the sway, flutter, bubbles and embers.

- New Claude Code hooks (`PermissionRequest`, `StopFailure`, and `Interrupt` on Claude Code
  2.1.335 or later): run `npm run hooks install` again to pick them up. The `!` and chime for a
  permission prompt now appear at once instead of about six seconds later.
- The usage dock works from the keyboard: Tab reaches each plan's details and the gear, Escape
  closes them, and focus stays put when the dock refreshes. Enter on a session in the list opens
  its lead agent's card, and closing the card returns focus to that session.
- Screen readers hear connection changes, the "Waiting for you" badge and what the shown agent is
  doing, without the whole card being read again every few seconds.
- The page says "Server unreachable, reconnecting…" and dims its panels when the server has been
  gone for a few seconds, and stops showing a stale waiting count in the tab.
- Amber and red quota numbers and the "Waiting for you" line are darker on the light day panels.
- The bell's tooltip says when the browser blocks notifications and only the chime will play.
- On phones the agent card opens below the panel header instead of covering its buttons.
- Reduced animations also stills the islands' bob, the campfire flicker, clouds, particles, the
  usage islet and the stars' twinkle. Characters still move.
- Pumpkins have ribbed lobes, and the sun's puffs alternate big and small all the way round.
- Models are drawn single-sided (except glass), which lightens rendering and reduces shadow
  speckles.
- Static files are cached: hashed build assets for a year, everything else revalidated on each
  load. Fonts get the right MIME type.
- The site's legend shows the fourth head shape (other makers such as DeepSeek or Kimi) and the
  Neon rings accessory, and its names, CLI colours and Copilot wording match the app. The privacy
  notes list every field the hooks send.
- The demo page has a description and a preview image for link previews.

### Fixed

- Claude Code agents no longer stay thinking after Esc or an API error.
- A malformed request such as `GET //` no longer stops the server.
- A tool's short target never shows a command argument or part of a quoted value, and a quoted
  program path shows the program's file name instead of a folder name.
- On Windows, the status line wrapper runs your previous status line through Git Bash (or
  PowerShell without it), like Claude Code does, instead of cmd.exe.
- `npm run hooks` recognises its own entries in a checkout whose folder is not named `modelopia`,
  keeps your own handlers that share a hook group with Modelopia's, skips a config file it cannot
  use instead of stopping halfway, and writes the Codex hooks under `$CODEX_HOME` when it is set.
- `MODELOPIA_IGNORE` applies to Antigravity sessions too, and accepts spaces after the commas.
- A cancelled Copilot run launched by another agent leaves its host's island, and a sub-agent or
  guest silent for 30 minutes leaves even while its host keeps working.
- A session that ended no longer comes back as a ghost island when another session of its desktop
  conversation reports.
- Codex usage shows its real age instead of always looking fresh, and Codex sessions are read from
  `$CODEX_HOME` when it is set.
- The opt-in Claude usage probe waits five minutes after a failed attempt instead of retrying
  every minute.
- The stored usage file is written at most every few seconds and atomically, so an interrupted
  write can no longer lose the saved Claude numbers.
- Starting a second server on a port already in use prints a clear message instead of a stack
  trace.
- The view drops to its low idle frame rate when nothing happens, even while the camera frames the
  islands on its own, and stays sharp after a browser zoom or a move to another screen.
- Reflections come back after the graphics context is lost and restored (GPU reset, sleep).
- When the followed island sinks away, the lone island left shows its helpers' labels again; a
  helper that comes back before its fade-out ends no longer goes missing; small helpers cast and
  receive shadows.
- The page no longer stays blank, and settings still apply, when the browser blocks site storage.
- A notification failure on Android Chrome can no longer freeze the session list.
- Pressing M on the demo no longer turns on chimes and a notification prompt for simulated agents.
- Ending a session in the demo or the simulator while its helpers work no longer leaves an empty
  island, and ending the demo's first Claude session no longer brings it back with a Codex guest.
- The Sonnet beret covers the Claude head's tufts, the Haiku sprout shows its stem, the Flash bolt
  is a zigzag beside the gem's sparkle, the observatory door and windows sit on flat faces, and
  flat tops of round parts are no longer shaded like domes.
- The site's Copy buttons only say "Copied" when the copy worked, the hidden "Back to top" button
  is out of the Tab order, the privacy page uses the code font, and the header loads a small logo.

### Security

- The live WebSocket feed only opens for loopback names, IP addresses and, in LAN mode, this
  computer's own name, which keeps DNS-rebinding pages out. Incoming WebSocket messages are capped
  and refused.

## [1.0.0] - 2026-12-16

First public release.

### Added

- A 3D archipelago in the browser: one island per coding session, named after its project, with
  characters that walk between stations as the agent reads, edits, runs commands or browses.
- Hooks for Claude Code, Codex CLI, Antigravity, GitHub Copilot (CLI and VS Code agent mode) and
  OpenCode, installed with `npm run hooks install`.
- Sub-agents that parachute in, guest sessions launched by another agent, a `!` when an agent
  waits for you and a puff of smoke when a tool call fails.
- A look per model: body colour for the CLI, head shape for the maker, an accessory for the line.
- Usage dock with what is left of each plan, reset times and a forecast of when it runs out, with
  a gear to pick and order the chips.
- Click a character for its card and recent steps; click a session in the list to fly to it.
- Chime, desktop notification and tab title count when an agent needs you or ends a long turn.
- A sky that follows your local time (or stays on day or night), and settings for latitude, chime
  volume, labels and animations, kept in the browser.
- Opt-in LAN mode to watch from another device.
- A session simulator (`npm run simulate`) and a playable demo that runs in the browser.

[Unreleased]: https://github.com/jrmy-dev/modelopia/compare/v1.1.0...HEAD
[1.1.0]: https://github.com/jrmy-dev/modelopia/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/jrmy-dev/modelopia/releases/tag/v1.0.0

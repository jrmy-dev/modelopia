# Changelog

All notable changes to this project are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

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

[Unreleased]: https://github.com/jrmy-dev/modelopia/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/jrmy-dev/modelopia/releases/tag/v1.0.0

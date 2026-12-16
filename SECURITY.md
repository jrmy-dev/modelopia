# Security policy

## Reporting a vulnerability

Please do not open a public issue for a security problem.

- Preferred: open a private report from the repository's **Security** tab (**Report a vulnerability**).
- Or email **contact@byjrmy.dev** with "Modelopia security" in the subject.

Include what you found, how to reproduce it and what an attacker could do with it. You should get an answer within a week.

## Scope

Modelopia runs locally, so the areas that matter most are:

- The HTTP and WebSocket server, which listens on `127.0.0.1` only. With `MODELOPIA_LAN=on` other devices on the network may open the page, but events and usage must still be accepted from this computer alone.
- The hook installer (`npm run hooks install`), which edits the configuration files of Claude Code, Codex, Antigravity, GitHub Copilot and OpenCode.
- The hook relay and usage tracking, which handle data from your CLI sessions.

## Supported versions

Only the latest version on `main` receives fixes.

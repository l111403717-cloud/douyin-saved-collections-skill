---
name: douyin-saved-collections
description: Sync named Douyin saved-collection folders with a local Chrome login profile and write durable JSON state. Use when Codex needs to set up a one-time Douyin login, fetch saved folders such as 实习 or cc插件, schedule repeatable local collection syncs, inspect sync status, or safely hand new collection IDs to an optional local processing pipeline.
---

# Douyin Saved Collections

Use this skill to keep selected Douyin saved folders in a local JSON store. First authenticate interactively in a dedicated Chrome profile, then run headless syncs or install a Windows scheduled task.

## Safety Rules

- Keep `profile_dir`, `data_dir`, login cookies, reports, collection manifests, and notification targets outside this repository.
- Do not use `-RetryFailed` unless the user explicitly requests retries for failed items.
- Do not run a second sync when `scripts/status.ps1` reports a live process or lock.
- Treat `pipeline_command` as an opt-in local command. It can process private data or send notifications; never enable or publish it without explicit user approval.

## Setup

1. Install Node.js 20+ and run `npm ci` in the skill directory.
2. Run `pwsh -File scripts/setup.ps1 -ConfigPath <outside-repo-config>` to create a local configuration file from `config.example.json`.
3. Edit the local configuration. Set a dedicated `profile_dir` and a `data_dir` outside the repository. Keep the default folders `实习` and `cc插件`, or replace them.
4. Run `pwsh -File scripts/login.ps1 -ConfigPath <local-config>`. Sign in in the visible browser, then press Enter in the terminal to save the session.
5. Run `pwsh -File scripts/sync.ps1 -ConfigPath <local-config>` once and inspect `pwsh -File scripts/status.ps1 -ConfigPath <local-config>`.

Read [references/configuration.md](references/configuration.md) before configuring an optional pipeline command or scheduled task.

## Scheduled Sync

After one successful manual sync, install a local task:

```powershell
pwsh -File scripts/install-scheduled-task.ps1 `
  -ConfigPath <local-config> `
  -TaskName 'Douyin Saved Collections' `
  -EveryHours 24
```

The task runs the same synchronous script and skips when another run holds the lock. It does not send messages unless `pipeline_command` is intentionally configured in the local config.

## Result Contract

`runtime/saved-collections-sync.json` is written outside the repository. It records `running`, `completed`, `partial`, or `failed`, the current stage, per-folder added IDs, and the optional pipeline result. A `partial` result means the page count was unavailable or did not match the fetched count; the pipeline is skipped and historical items are not marked removed. Failures save a screenshot, HTML snapshot, and error JSON under `runtime/failures/`.

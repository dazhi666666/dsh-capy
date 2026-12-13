# Capy for DeepSeek Harness · 0.2.0

<p align="center">
  <a href="https://linux.do" alt="LINUX DO">
    <img src="https://img.shields.io/badge/LINUX-DO-FFB003.svg?logo=data:image/svg%2bxml;base64,DQo8c3ZnIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyIgd2lkdGg9IjEwMCIgaGVpZ2h0PSIxMDAiPjxwYXRoIGQ9Ik00Ni44Mi0uMDU1aDYuMjVxMjMuOTY5IDIuMDYyIDM4IDIxLjQyNmM1LjI1OCA3LjY3NiA4LjIxNSAxNi4xNTYgOC44NzUgMjUuNDV2Ni4yNXEtMi4wNjQgMjMuOTY4LTIxLjQzIDM4LTExLjUxMiA3Ljg4NS0yNS40NDUgOC44NzRoLTYuMjVxLTIzLjk3LTIuMDY0LTM4LjAwNC0yMS40M1EuOTcxIDY3LjA1Ni0uMDU0IDUzLjE4di02LjQ3M0MxLjM2MiAzMC43ODEgOC41MDMgMTguMTQ4IDIxLjM3IDguODE3IDI5LjA0NyAzLjU2MiAzNy41MjcuNjA0IDQ2LjgyMS0uMDU2IiBzdHlsZT0ic3Ryb2tlOm5vbmU7ZmlsbC1ydWxlOmV2ZW5vZGQ7ZmlsbDojZWNlY2VjO2ZpbGwtb3BhY2l0eToxIi8+PHBhdGggZD0iTTQ3LjI2NiAyLjk1N3EyMi41My0uNjUgMzcuNzc3IDE1LjczOGE0OS43IDQ5LjcgMCAwIDEgNi44NjcgMTAuMTU3cS00MS45NjQuMjIyLTgzLjkzIDAgOS43NS0xOC42MTYgMzAuMDI0LTI0LjM4N2E2MSA2MSAwIDAgMSA5LjI2Mi0xLjUwOCIgc3R5bGU9InN0cm9rZTpub25lO2ZpbGwtcnVsZTpldmVub2RkO2ZpbGw6IzE5MTkxOTtmaWxsLW9wYWNpdHk6MSIvPjxwYXRoIGQ9Ik03Ljk4IDcwLjkyNmMyNy45NzctLjAzNSA1NS45NTQgMCA4My45My4xMTNRODMuNDI2IDg3LjQ3MyA2Ni4xMyA5NC4wODZxLTE4LjgxIDYuNTQ0LTM2LjgzMi0xLjg5OC0xNC4yMDMtNy4wOS0yMS4zMTctMjEuMjYyIiBzdHlsZT0ic3Ryb2tlOm5vbmU7ZmlsbC1ydWxlOmV2ZW5vZGQ7ZmlsbDojZjlhZjAwO2ZpbGwtb3BhY2l0eToxIi8+PC9zdmc+" />
  </a>
</p>

**English** | [中文](README.zh-CN.md)

> This project links to and recognizes the [LINUX DO](https://linux.do) community.

## Desktop quick start

**[Download Capy 0.2.0 (local-dsh-capy-0.2.0.tgz)](https://github.com/dazhi666666/dsh-capy/releases/download/v0.2.0/local-dsh-capy-0.2.0.tgz)**

Use the `.tgz` file as downloaded. There's nothing to extract, build, or install separately. Capy uses your existing DeepSeek Harness (DSH) model settings and leaves your default agent unchanged. No extra API key is required.

### 1. Install and enable the plugin

1. Open DeepSeek Harness Desktop and go to **Plugins → Add plugin**. If prompted to choose a method, select **Install a third-party plugin**.
2. In **Package name or address**, paste the **absolute path to the downloaded file**, not the download URL. For example, use `D:\Downloads\local-dsh-capy-0.2.0.tgz` if that's where you saved it.
3. Click **Install → Enable now**. You can keep the app open while installing through the UI. If prompted to restart, fully quit and reopen Desktop. Keep the archive for recovery.

### 2. Select Capy Captain

Start a blank session and select **Capy Captain** from the agent presets before sending your first message. The other two presets, **Capy Crew** and **Capy Subagent**, are assigned automatically. You don't need to select them yourself.

### 3. Verify the installation

Enter this in the **Capy Captain chat**, not in a terminal:

```text
/capy status
```

A task status response confirms the plugin has loaded. An empty task list is normal on first use. If the preset or command is missing, check that `@local/dsh-capy/host` is active in the plugin list, then start a new session.

## Assign your first task

The **Captain** stays in the chat to discuss the plan, assign tasks, and review results. Each **Crew** owns one task from investigation through implementation and verification. You can follow up with the same Crew, which can delegate independent subtasks to a **Subagent** when needed. Each role runs in a separate DSH session with its own preset and tools.

Describe a task in plain language or try `/capy start Add a --dry-run flag to the sample CLI and cover it with tests`. The first assignment initializes Team mode for this root session only. If you turn it off, you'll need to turn it back on manually. In the **Subagents** panel, expand a named Crew to inspect its work, ask a follow-up question, or stop it.

## Command-line installation (optional)

Use the CLI that belongs to the **target runtime**. Run these PowerShell examples from the repository root and adjust the installation paths to match your machine.

**Windows desktop:** Launch the desktop app once to initialize the `desktop` profile, then exit it completely before installing.

```powershell
& 'D:\DeepSeek Harness 桌面版\resources\runtime\cli\bin\dsh.cmd' plugin --profile desktop add "file:$((Resolve-Path .\dist\local-dsh-capy-0.2.0.tgz).Path)" --offline --ignore-scripts
```

**Web:** Use the CLI from your target DSH build.

```powershell
node 'D:\deepseek-harness\apps\cli\lib\bin.js' plugin --profile web add "file:$((Resolve-Path .\dist\local-dsh-capy-0.2.0.tgz).Path)" --offline --ignore-scripts
```

Capy targets DSH **0.2.3-alpha.4** and desktop **0.2.2-rc.5**. The desktop app uses its bundled Host, regardless of the project directory. The npm CLI's `web` profile is separate from the app's `desktop` profile. You don't need to replace `app.asar`, change model endpoints, or provide a separate API key.

## Captain commands

Enter these in the **Capy Captain chat**, not in PowerShell.

| Command | What it does |
|---|---|
| `/capy start <task>` | Start coordination in this root session and pass the task to the Captain verbatim. Plain language also works. |
| `/capy status` or `/capy status <key>` | Show owners, task states, and pending decisions. Include a key to see the brief, report, and recorded tool results without waking the worker. |
| `/capy revisit <key> <follow-up>` | Continue with the original Crew. A follow-up can't substitute for a human decision. |
| `/capy stop` or `/capy stop <key>` | Stop all Capy work in this root session or just the selected task and its descendants. Sessions, reports, and workspace files are preserved. |
| `/capy resume` | Allow assignments again. Nothing restarts automatically. Use `revisit` to continue a specific task. |
| `/capy export <key> [report\|handoff]` | Create a Markdown file under `.dsh/capy/reports/` or `.dsh/capy/handoffs/` through the DSH file sandbox. Existing files are never overwritten. Without a writable sandbox, use `status` to read the report. |

Workers use `working` to record progress, `needs_you` to raise a blocker with their direct parent, and `final` to submit a report. **A task becomes `done` only after its parent checks the brief and recorded evidence and accepts the work.**

When a decision requires your input, the Captain asks through DSH's native question interface in the root session. A skipped, declined, or timed-out question isn't approval. Neither is a model's claim that you approved. Capy doesn't commit, push, publish, or merge on your behalf.

## Coordinating work in 0.2.0

Try this in **Capy Captain**:

> Record a team rule to write this task's documentation in Chinese. Have two Crews update `docs/web/` and `docs/api/` in parallel. Ask each Crew to read back its changes, then verify everything together after both finish.

The Captain and workers use the following tools. You don't need to call them manually.

- **`capy_notes`** — Only the Captain can read or replace notes. The default `scope: "captain"` keeps notes private to the Captain. Use `scope: "crew"` for team rules sent with future assignments and follow-ups. Omit `note` to read it, supply up to 6,000 characters to replace it, or pass an empty string to clear it. Notes belong to one root session and never grant approval. Clearing them doesn't erase message history. Don't store secrets.
- **`capy_wait`** — Wait for new input or a direct child to finish. The default is 120 seconds; `seconds` accepts integers from 1 to 3,600. If no child is running, the tool returns immediately. User input, a stop request, cancellation, or plugin unload also ends the wait. Waiting doesn't consume messages, retry tasks, or accept work.
- **`capy_dispatch`** — A `mode: "write"` brief can specify `write_scopes: ["docs/web"]`. Provide 1–24 literal file or directory paths relative to the task's working directory. Absolute paths, globs, `..`, and `.git` are not allowed. For read-only work, use `mode: "read"` and omit `write_scopes`. An empty array doesn't grant write access.

### Parallel writes

Writers can share a checkout only when they declare non-overlapping scopes. Capy checks each `write`, `edit`, and patch target, including move destinations. Scoped writers have no shell access, so they use `read` to verify their changes.

A scoped writer with delegation rights can assign part of its scope to a child. The parent can't write to that part until it accepts the child's work or stops the child. For command-based verification, wait for the parallel writers to finish, then assign an exclusive write task without `write_scopes`. An unrelated successful command can't clear a failed check.

## Capabilities and limits

- **Ownership and capacity.** Each stable `key` identifies one brief, one primary owner, and one native Team task. A batch can contain up to 10 briefs. Capy reports which were accepted and why others were rejected. Tasks that exceed capacity aren't silently queued. The default maximum delegation depth is 3. The DSH Host controls how many workers can run at once.
- **Workspaces.** Child sessions normally inherit the working directory and sandbox. Readers can run concurrently. A writer without `write_scopes` gets exclusive access to the checkout, even across root sessions on the same Host. The Captain can set `worktree` to a branch that **DSH created for this session and still has registered locally**. Capy doesn't accept an arbitrary `cwd` or copy uncommitted files. `paths` is advisory. Capy can't lock out external editors or a second DSH process.
- **Tool access.** Native file edits must stay inside the assigned checkout. Capy rejects symbolic links, Git metadata, and nested repositories. Foreground shell checks require a DSH sandbox whose write boundaries fit the assignment. If workers can't run a check, they must say so rather than claim it passed. Read-only roles have no shell, write, or general-purpose delegation tools.
- **Evidence.** Reports retain child session IDs, event sequence numbers, tool results, artifact references, and blockers. A write task normally requires a recorded edit followed by a read-back or successful verification. If no edit was necessary, the worker can report `outcome: no-change` with evidence. The Captain still needs to check the result against the acceptance criteria.
- **Pull requests.** PR verification requires a configured DSH Forge provider, a `targetBase` set in the original brief, and current checks, reviews, and conflict status for the reported head commit. Missing credentials, incomplete data, or stale results leave the PR unverified. Capy doesn't install Forge or trigger reviews or CI.
- **Recovery.** After a restart, Capy reconciles existing tasks without replaying them. If it can't confirm the session or its owner, the task becomes `uncertain`. Inspect the original Crew and workspace before retrying. SDK and headless setups need the same presets, Team mode, resumable child sessions, and persistent storage. Don't assume the SDK interprets custom slash commands automatically.

## Uninstall

Disable or remove Capy from the **same profile** where you installed it. Restart the Host if prompted. Restoring a saved Capy session requires its preset. Uninstalling doesn't delete your history, exported files, or Git branches. Capy doesn't modify DSH source files.

## Development and testing

Use Node.js 24 and run the following from the repository root. Skip these steps if you're installing the prebuilt package.

```powershell
npm install --legacy-peer-deps --no-package-lock --ignore-scripts --no-audit
```

```powershell
npm run package
```

`npm run package` runs `npm test` first. If the tests pass, it creates `dist/local-dsh-capy-0.2.0.tgz` and prints its SHA-256 checksum.

The following checks use isolated temporary profiles. The first installs the package offline through the desktop CLI, loads the Host entry point, and uninstalls it. The second runs the coordination and export tests against the real desktop Host.

```powershell
node tests/integration/install.mjs 'D:\DeepSeek Harness 桌面版' .\dist\local-dsh-capy-0.2.0.tgz
```

```powershell
node tests/integration/run.mjs --desktop 'D:\DeepSeek Harness 桌面版' --package .\dist\local-dsh-capy-0.2.0.tgz --check-export
```

`npm test` rebuilds the ES modules and runs the offline state and permission tests. The build uses Node's TypeScript type stripping. DSH itself has separate Node and pnpm requirements. At runtime, the same DSH Host must supply `dsh-scope`, `dsh-tools`, and `dsh-llm`. Don't bundle private copies of these packages.

The [integration tests](tests/integration/) exercise the real Loader and Host on both supported versions, including desktop. Only the model responses are scripted. See the [behavior mapping (Chinese)](docs/parity.md) for details.

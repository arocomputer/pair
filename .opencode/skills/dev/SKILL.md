---
name: dev
description: "Use when interactively running, debugging or verifying Mini in this repository: starting the checkout with `./x run`, using `./x demo`, connecting to or starting OpenCode's server, tracing a session, or checking a UI change in a terminal."
---

# Working on Mini

Mini is a client. OpenCode's server owns models, tools, sessions, permissions and history; Mini draws the interface and sends requests. A bug can sit in Mini, in the server, or in the boundary between them.

Read `src/README.md` for the layer map and `src/runtime/runtime.ts` for the run from start to exit.

## Fast checks

- `./x demo` is the primary visual check. It runs this checkout with the real OpenCode server and tools, a fake model, a temporary project copy and a temporary home. Nothing reaches your accounts, sessions or checkout. Use it before a live model.
  - `-m demo/writer` uses `write` and `edit` instead of the patch tool.
  - `-m demo/coder` uses code-mode scripts, including background jobs.
  - `MINI_BIN=dist/mini ./x demo` runs a built binary instead of this checkout.
  - The scripted story is built from the current working tree. If it cannot find its files it stops and names them instead of showing stale paths.
- `./x run [args]` runs this checkout in the current directory. `./x run -c` continues the last session; `./x run --standalone` uses a private server.
- `./x build` builds `dist/mini` and prints its version.
- `./x run doctor` (or `mini doctor`) reports OpenCode, the server, `cli.json`, the theme and the terminal without changing anything. It omits passwords and the server address, so it is safe to paste into a bug report.

## Server modes

- **Default:** Mini finds the background service that the user's `opencode` shares and starts it if it is missing. Mini must never stop or replace a running service, whatever its version.
- **`--standalone`:** Mini starts a private `opencode serve --stdio --port 0` child with a random password. The child ends when Mini ends. Use it for isolated manual checks.
- **`--server URL`:** Mini connects to an existing server. Its password comes from `OPENCODE_PASSWORD` or `OPENCODE_SERVER_PASSWORD`. It cannot be combined with `--standalone`.
- Other flags include `--continue`, `--session ID`, `--fork`, `--model provider/model`, `--agent NAME`, `--prompt TEXT`, `--no-fullscreen`, `--no-replay` and `--replay-limit N`. `docs/commands.md` has the full list.

## Driving the interface

Run a live check in a real PTY, not a pipe. `tmux` works; `termctrl` is useful when it is installed. Use a dedicated session name and wait for visible text before sending keys.

```sh
tmux new-session -d -s minicheck -x 120 -y 40 './x run --standalone'
tmux capture-pane -t minicheck -p
tmux send-keys -t minicheck 'show me this change' Enter
tmux send-keys -t minicheck C-c
```

Check a narrow width as well as a wide one when layout changes. Capture the visible screen after each meaningful interaction. Restart Mini after changing its source; a `--standalone` server follows Mini, so there is no shared service to disturb.

## Traces and logs

- `OPENCODE_DIRECT_TRACE=1 ./x run ...` writes Mini's direct trace and `latest.json` under `~/.local/share/opencode/log/direct/` (the path comes from `Global.Path.log`; see `src/cli/host.ts`). Use it to see what Mini sent and which events it received.
- `OPENCODE_SHOW_TTFD=1` shows time to first draw.
- OpenCode's server log is under the `opencode-logs` reference (`~/.local/share/opencode/log`). Read `opencode.log` for an installed server, or `opencode-local.log` for a local development channel. Each line carries `role=client|server` and a per-process `run=` id.
- `opencode service status` shows the shared service. `opencode api get /api/info` (and the other `opencode api` calls) can inspect the server and session state directly. Use those instead of opening `opencode.db` or `service.json`; `service.json` holds the server password, and `opencode.db` and the rest of `~/.local/share/opencode` hold private session data. For server-side behavior, read the `opencode` reference or its checkout rather than guessing.

## Verification

- `./x check` before handing work on.
- `./x demo` for a visible change; add a step to `scripts/demo.ts` when the demo does not reach it.
- For layout changes, check full screen and `--no-fullscreen`, and a narrow and wide terminal.
- Clean up any temporary PTY session; the demo removes its own temporary home and project.

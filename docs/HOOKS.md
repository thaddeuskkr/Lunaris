# Shared drive events

To run a program after successful shared-drive changes, set `LUNARIS_EVENT_HOOK` in the service environment and restart Lunaris. Hooks are off by default.

```sh
export LUNARIS_EVENT_HOOK=/usr/local/libexec/lunaris-events
```

Use an absolute path to an executable file outside the data directory and every drive. Keep the program and its parent directories under trusted owner control. Group or world writable executables are rejected. After replacing the executable, verify it and restart Lunaris. The running server skips changed executables.

Lunaris runs the program directly with no arguments, no shell expansion and one JSON line on standard input. It runs as the server’s OS user with working directory `/`, `PATH=/usr/bin:/bin` and `LANG=C`. Standard output and error are discarded. The executable has the server account’s filesystem access. Treat all event fields as untrusted data. Parse JSON with a library and never evaluate filenames as commands.

A move within one shared drive produces an event like this.

```json
{
  "time": 1781510400,
  "volume": "volume-id",
  "actor": "user-id",
  "operation": "move",
  "path": "Drafts/report.pdf",
  "destination": "Reports/report.pdf"
}
```

- `time` is Unix time in seconds. `volume` and `actor` are IDs. A guest action has an empty actor. Paths are relative to the drive root. Lunaris omits `destination` when empty.
- `mkdir`, `create`, `upload` and `delete` identify their target in `path`. Saving a text edit emits `upload`.
- `rename`, `move` and same-drive `copy` identify the source in `path` and final name in `destination`. A batch emits an event for each completed change.
- `extract` identifies the original archive in `path` and the new folder in `destination`. One event covers the entire extraction.
- `restore` includes the original path and the restored destination, which can differ after a name conflict.
- Across drives, a shared destination receives `copy` with its own new path. A move also emits `delete` on a shared source once its original is removed. Each event is limited to one shared drive. No private drive or staging paths are emitted.

One worker processes events in order with a ten-second timeout per invocation. A full queue (128 waiting events) drops new events. Shutdown can discard pending events. Lunaris logs failures without retrying or undoing file changes. Reconcile against storage if you need a complete record, including changes made outside Lunaris.

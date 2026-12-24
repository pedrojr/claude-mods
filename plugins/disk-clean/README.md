# disk-clean

Frees disk space from inside Claude Code. It ports the file rules of wclear, the Windows cleanup app in my-tools: old AI sessions, temporary files, crash dumps, and browser, app and developer caches.

Open it with `/clean`. The pane scans the machine, lists each item with the space it would free, and deletes the checked items after you confirm.

![disk-clean pane after a scan](../../docs/images/disk-clean.png)

The names and numbers in the picture are made up for the example.

## Use

| Command | What it does |
| --- | --- |
| `/clean` | Opens the pane and scans. |
| `/clean 30` | Sets the age of AI sessions to delete (1 to 365 days) and scans again. |
| `/clean run` | Deletes the checked items of the last scan, after a confirmation. |

In the pane:

- `r` scans again.
- `-` and `+` change the age of AI sessions. The default is 15 days, and a change scans again.
- `d` shows or hides the folders each item covers.
- A click on an item, a group title or "Check all" checks or unchecks it.
- `x` deletes the checked items. Files do not go to the Recycle Bin.

After a delete, each item shows what it freed. Two cases show in orange:

- "in use or locked": a running program held the file. Close it and scan again.
- "changed after the scan": the file was written after the scan, so it was kept.

Where no pane can be drawn, `/clean` answers with the list as text.

## What is cleaned

| Group | Items |
| --- | --- |
| AI sessions (on, older than 15 days) | Claude Code (`~/.claude`: session transcripts and folders in `projects`, `file-history`, `session-env`, `todos`, `shell-snapshots`, `debug`, `paste-cache`, scratchpads in `%TEMP%/claude`; `memory` is kept), the Claude app's session scratch folders, Codex, Gemini CLI, Qwen Code, GitHub Copilot CLI (open sessions are skipped), VS Code Chat, Cursor, Windsurf, Cline, Roo Code and Kilo Code tasks, Continue, OpenCode, Goose and Factory Droid. |
| System | `%TEMP%` files older than 1 day, program crash dumps, user error reports, certificate cache, Windows shell and Store app temporary files, notification images, extracted graphics driver installers. Off by default: `Windows\Temp` and Windows logs (both need administrator rights) and the graphics shader cache. |
| Browsers | Cache only of Chrome, Edge, Brave, Vivaldi, Chromium, Opera, Opera GX and Firefox. Cookies, history and passwords stay. |
| Apps | Cache and logs of Claude, Cursor, Windsurf, VS Code, Discord, Slack, Teams, Notion, Postman, Obsidian, WhatsApp, Spotify and Steam. |
| Developer tools (off) | Package caches of npm, Yarn, pnpm, Bun, pip, uv, NuGet, Go, Cargo, Gradle and TypeScript, and old JetBrains logs. They are downloaded again on the next build. |

wclear also runs the Windows Disk Cleanup handlers, removes leftovers of uninstalled programs and cleans the registry. A mod cannot reach those, so they are not here.

## Safety

- Symbolic links and junctions are never followed or deleted.
- A drive root, `C:\Windows`, the user profile, Documents, Downloads and the AI tools' own root folders are never walked whole.
- A file found by two items is counted and deleted once.
- A session folder holding a lock of a running session is skipped.
- Anything written after the scan started is kept. A session folder with a new file in it is kept whole.

## Settings

The age of AI sessions and the boxes you changed are kept across sessions in the mod's store.

## Files

- `hooks/register.tsx`: command, pane, scan and delete.
- `hooks/engine.ts`: folder walk, age filter, safety checks and delete.
- `hooks/rules.ts`: the items and their folders.
- `hooks/i18n.ts`: English and Portuguese texts, chosen from the system language.
- `tests/engine.test.ts`: tests against an in-memory file system. Run `claude plugin test plugins/disk-clean`.

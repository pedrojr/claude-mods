# workspace

A side pane titled **Sessions** (**Sessões** on a Portuguese system) that lists the sessions, agents and subagents running on the machine, and shows how they talk to each other. Clicking one opens its chat.

![Sessions pane with three sessions and their agents as a tree](../../docs/images/workspace.png)

## What it lists

- Sessions from every surface on the machine (desktop app, terminal, VS Code), with their agents and subagents nested under them. They come from the registry Claude Code keeps in `~/.claude/sessions/`.
- Every session that is running or whose prompt cache is still warm is listed, the most recent first. A session's time is its last write or its agents' last write, and one that is running counts as now. Sessions whose prompt cache has expired (1 hour after their last write) are not listed.
- Agents that are running are listed under their session. One that has written nothing for an hour no longer counts as running. Idle ones (finished, prompt cache still warm) are hidden behind `+N idle` on the top line; click it to list them, and `hide idle` to hide them again.
- Each session is a card, green-edged while it or one of its agents runs. Its title row says where it runs; under a running session, `↳` shows what it is doing: its latest tool call (`Bash: Run tests`), the first line of its last reply, or its last prompt.
- Its agents hang under it as a tree, with `├─`, `└─` and `│` connectors like a file tree, so a subagent sits under the agent that spawned it.
- Each agent row has a mark (`●` running, `✓` done, `✗` failed or stopped), its description, its type and model, and on the right when it started (while it runs) or how long it took, plus how many tools it called.
- Under an agent, the detail lines show the conversation around it, as the VS Code extension's agent cards do:
  - `↓ asked` the prompt its parent sent it;
  - `⚙` its last three tool calls, while it runs;
  - `✉ to <name>:` messages it sent to other agents;
  - `↑ answered` the first line of what it handed back, once done.
- Detail lines are open for running agents and closed for finished ones. `▾`/`▸` on the row opens or closes them.
- The top line sums up: how many items run, sessions, agents and agents done.

## What a click opens

- **This session** goes back to its main conversation.
- **An agent of this session** puts its transcript in the main view. `← Main` (or `m`) on the top line goes back.
- **A session in the desktop app** opens that chat in the app through its link `claude://code/continue?session=local_<id>`. The app follows the link only while you are signed in.
- **A session in VS Code** focuses the VS Code window of its folder (`code <folder>`), then opens the session through `vscode://anthropic.claude-code/open?session=<id>`. If `code` is not on the PATH, a toast says where the session runs.
- **A session in the terminal** cannot be brought to the front by a mod, so a toast says where it runs.
- **An agent of another session** opens the session it belongs to.

## When it updates

Every 3 seconds the pane reads the session registry again, plus the transcripts that changed. It also reads them when an agent is spawned and at the end of every turn.

## Opening it

- **Desktop app (and other app surfaces):** the pane opens by itself when the session starts and whenever an agent is spawned.
- **Terminal:** the pane opens only when you ask. With the transcript in fullscreen mode it docks on the right; otherwise it sits above the prompt.
- **`/workspace`** opens it on any surface. It also runs mid-turn, while agents are working. The command keeps the mod's name because Claude Code already has a built-in `/agents`.
- **`● 1 other session active · 2 agents running [Sessions]`**: while the pane is closed and something else runs, this one-line chip sits above the prompt, and its button opens the pane.

Once you close the pane, it stops opening by itself for the rest of that session. The chip and `/workspace` still bring it back.

## Cost

No model tokens: the mod runs outside the conversation. The only footprint in the conversation is the `/workspace` entry in the command list.

## Settings

None. The pane follows the operating system's language: Portuguese or English. The constants are at the top of the files: `POLL_MS` and `DOCK_COLUMNS` in `hooks/register.tsx`, and `CACHE_TTL_MS` in `hooks/agents.ts` (set it to 5 minutes if your prompt cache lives 5 minutes).

## Limits

The session registry and transcript layout under `~/.claude` are Claude Code internals, not a public format. A future version may change them and empty the list until the mod is updated.

## Privacy

The mod reads local files under your Claude Code config folder (`CLAUDE_CONFIG_DIR`, or `~/.claude`). Nothing leaves the machine. Opening a desktop session runs the OS's URL opener (`rundll32 url.dll,FileProtocolHandler` on Windows, `open` on macOS, `xdg-open` on Linux) with the app's `claude://` link. Opening a VS Code session runs the `code` command.

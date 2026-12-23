# git-changes

A side pane with the repository's pending changes, laid out like VS Code's Source Control view. Open it with `/changes`.

![git-changes pane with staged files, changes and an open diff](../../docs/images/git-changes.png)

## What it shows

- The branch, and how many commits it is ahead of and behind its upstream.
- A commit message box (two lines) and a commit button.
- Up to three sections, each with a file count:
  - **Conflicts**: files left unmerged. `/conflicts` resolves them.
  - **Staged**: what the next commit takes.
  - **Changes**: edits in the working tree and untracked files.
- Each file shows its name, its folder in gray, and VS Code's letter: `M` modified, `A` added, `D` deleted, `R` renamed, `U` untracked.

A click on a file opens its diff under it, one block per hunk, with `+added -removed` on the row.

## What it does

| Where | Action | git |
| --- | --- | --- |
| File row | `+` stages the file | `git add -A -- <file>` |
| File row | `−` unstages it | `git restore --staged -- <file>` |
| File row | `↺` discards its changes, after a confirmation (an untracked file is deleted) | `git restore --worktree` or `git clean -f` |
| Hunk | `+ stage hunk` | `git apply --cached` with that hunk |
| Hunk | `− unstage hunk` | `git apply --cached -R` |
| Hunk | `↺ discard hunk`, after a confirmation | `git apply -R` |
| Section title | `+ all`, `− all`, `↺ all` | the same, for every file in the section |
| Commit | Commits what is staged. With nothing staged it asks whether to stage everything first. Enter in the message box does the same. | `git commit -F -` |

`r` reads the repository again. Section titles fold and unfold.

Line endings are kept: hunk patches go to git byte for byte, so CRLF files stage cleanly.

## When it updates

Every 4 seconds while the pane is open, after each tool call that can write files (Edit, Write, Bash and the like), and at the end of each turn. A read that finds nothing new draws nothing.

## Limits

- Repository hooks do not run on commits made from the pane: Claude Code runs git with hooks off. Commit from a terminal when you need `pre-commit` or `commit-msg`.
- Diffs over 12,000 characters per hunk are cut short in the pane.
- Push, pull and branch switching are not here.

## Cost

No model tokens. The only footprint in the conversation is `/changes` in the command list.

## Language

The pane follows the operating system's language: Portuguese or English.

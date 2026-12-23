# git-stash

A side pane to manage git stashes, in the spirit of the Git Stash extension for VS Code. Open it with `/stash`.

![git-stash pane with three stashes, one of them open](../../docs/images/git-stash.png)

## New stash

- A label field. The label is the stash message (`git stash push -m`). Left empty, git names the stash after the last commit.
- The pending files, all checked at first. A click checks or unchecks one; "Pick all" toggles them all.
- "Keep what is staged" adds `--keep-index`.
- The button stashes the checked files. Untracked files among them are included (`--include-untracked`) without a separate switch. Enter in the label field does the same.

## Stashes

Each stash shows its label, `stash@{n}`, the branch it was made on and its age. On the right:

| Button | What it does |
| --- | --- |
| `Apply` | `git stash apply --index`: puts the changes back and keeps the stash. If the staged part cannot be restored, it applies without `--index`. |
| `Pop` | The same, then drops the stash. |
| `🗑` | Drops the stash, after a confirmation. |

When the stash touches files that have pending changes, the pane asks before applying. If applying ends in conflicts, a toast says so, the stash stays in the list, and `/conflicts` resolves them.

A click on a stash lists its files, untracked ones included. A click on a file shows its diff. Under the files, the branch field creates a branch from the stash (`git stash branch <name>`).

## When it updates

Every 5 seconds while the pane is open, after each tool call that can write files, and at the end of each turn.

## Cost

No model tokens. The only footprint in the conversation is `/stash` in the command list.

## Language

The pane follows the operating system's language: Portuguese or English.

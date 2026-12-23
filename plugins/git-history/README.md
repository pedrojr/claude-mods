# git-history

A side pane with git history and blame, after the Git History and Git Graph extensions for VS Code. Open it with `/history`.

![git-history pane on the History tab](../../docs/images/git-history.png)

## Use

| Command | What it opens |
| --- | --- |
| `/history` | The repository's log with its branch graph |
| `/history src/app.ts` | That file's commits, following renames |
| `/history src/app.ts 10-40` | The history of lines 10 to 40 of that file |

In the pane, the top field takes a file path (absolute, or relative to the session's folder). Below it, **Recent** lists the files Claude read or edited in this session, plus `Whole repository`.

## Tabs

**History.** One row per commit: the short hash, the subject, branch and tag names, then the author and age. For the whole repository, `git log --graph --all` draws the branch lines on the left. A click on a commit opens its full message and the files it changed; a click on a file shows its diff in that commit, and `blame` jumps to the file's blame. With a file picked, the list holds that file's commits only.

**Blame.** The file in runs of lines from one commit, each run under a header with the short hash, author, age and subject. The color of the hash and the bar shows age, as VS Code's blame heat does: orange this week, yellow this month, blue this half-year, gray older. Lines not yet committed are marked as such. A click on a header opens that commit. Long files go 250 lines a page, with `◀` and `▶`.

![git-history pane on the Blame tab](../../docs/images/git-history-blame.png)

**Lines.** The history of a range of lines (`git log -L`): each commit that changed them, with the diff of just those lines. The field takes `10-40`, `10,40`, `25` or `10+5`.

## When it updates

When the target changes, and at the end of each turn while the pane is open. Blame ignores whitespace-only changes (`-w`).

## Limits

The log shows the 150 most recent commits; line history shows 40.

## Cost

No model tokens. The only footprint in the conversation is `/history` in the command list.

## Language

The pane follows the operating system's language: Portuguese or English.

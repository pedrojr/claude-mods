# git-conflicts

A side pane to resolve merge conflicts by hand when Claude cannot, block by block, like VS Code's inline merge actions. Open it with `/conflicts`.

![git-conflicts pane with one conflict block](../../docs/images/git-conflicts.png)

## When it shows up

While files are in conflict and the pane is closed, a line sits above the prompt: `⚠ 2 files in conflict [Resolve] ×`. `Resolve` opens the pane; `×` hides the line until the set of conflicted files changes.

The repository is read again at session start, after each tool call that can write files (Edit, Write, Bash and the like), at the end of each turn, and every 4 seconds while the pane is open.

## The pane

- The top line names the operation in progress (merge, rebase, cherry-pick or revert) and how many files are left. `Abort` cancels the operation after a confirmation. Once no file is left, `Continue` finishes it (`git <op> --continue`, with git's default message).
- The conflicted files. A click picks one.
- File actions: `All current` (`git checkout --ours`), `All incoming` (`git checkout --theirs`) and `Mark as resolved` (`git add`), which asks first while conflict markers are left in the file.
- Each conflict block of the picked file, with two lines of context around it:
  - **Current** in a green box, with the marker's label (`HEAD`) and line numbers.
  - **Base** in a gray box, when the file was merged with `merge.conflictStyle=diff3` or `zdiff3`.
  - **Incoming** in a blue box, with the marker's label (the branch merged in).

Under each block:

| Button | Result |
| --- | --- |
| `✓ Current` | keeps the current side |
| `✓ Incoming` | keeps the incoming side |
| `✓ Both` | current, then incoming |
| `✓ Both (incoming first)` | incoming, then current |
| `✓ Base` | the common ancestor (diff3 only) |
| `✎ Edit` | opens a text box with both sides to combine by hand; Enter writes the result |

A choice writes the file at once, and the resolved block leaves the list. With more than one block, buttons at the bottom take the same side for every block. The file keeps its line endings (LF or CRLF). If the file changed on disk since the pane read it, nothing is written and the pane reads it again. A file that is not UTF-8 is left alone.

A file deleted on one side has no markers. The pane then offers `Keep file` (`git add`) or `Delete file` (`git rm`).

Files over 400,000 characters are left to an editor.

## Cost

No model tokens. The only footprint in the conversation is `/conflicts` in the command list.

## Language

The pane follows the operating system's language: Portuguese or English.

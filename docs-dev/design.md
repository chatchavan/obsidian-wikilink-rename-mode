# Design

## Spec (agreed 2026-11-30)

- Rename mode is per tab (a CodeMirror state field). It is toggled by a command or a view-header icon and turns off in Reading view. The visual cues are a red left bar (`.cm-editor.wrm-active::before`) and a floating label inside `.cm-editor`, at the bottom-left.
- The rename triggers when the cursor leaves the edited link or Enter is pressed (also when the mode is turned off with an edit pending). It never triggers live, on each keystroke.
- Only the file-name part of the link is editable. The folder, extension, `#heading` and `|alias` are ordinary text.
- Conflicting, empty or invalid names are refused, and the old text is restored.
- Undo and redo reverse and reapply the rename.
- Desktop only.

Prior art checked: Smart Rename (mnaoumov) and F2 Quick Rename both rename the link under the cursor through a prompt, not inline, and neither has a mode.

## Batch mode (added 2026-11-30)

- The three-state mode is chosen from a header-icon menu or commands. The red bar is shared, and the label reads `RENAME MODE (LIVE)` or `RENAME MODE (BATCH) · N changes · M problems` with Commit and Discard buttons.
- Edited links are tracked as entries, re-anchored after every change like the live pending edit. Their typing stays out of history. They are tinted yellow, or red with a reason, and the tint covers the whole link because Live Preview hides an aliased link's name. The tooltip reads `Old → New[: problem]`.
- `planItems` checks the batch as a whole:
  - edited links to one file must agree on the new name
  - new names must be valid
  - a destination must be free unless its file is renamed away in the same batch
  - no two files may get the same destination (compared ignoring case)
  Any problem blocks the commit.
- `applyRenames` repeatedly renames an item whose destination is free. When only a cycle is left, it moves one file to `<name>.wrm-<timestamp>` first.
- A commit is one history event carrying `renameEffect([...pairs])`. Undo replays the inverted pairs through the same executor.
- Leaving with uncommitted edits:
  - Mode switch: Commit / Discard / Cancel.
  - Reading view: switches back to editing, then asks Commit / Discard / Cancel. In Reading view, `MarkdownView.save()` writes the view's stored data, not the editor's text, so a discard there was lost.
  - Tab closed or another note opened: the batch view plugin's `destroy` hands the edits over as an orphan. The user picks Commit or Discard, and it is applied on disk (`vault.process`, then `applyRenames(app, null, …)`). There is no undo.
  - Plugin unload: Obsidian removes editor extensions before `onunload`, so the state fields are already gone there. The `destroy` hook resets the edits in the editor directly.

## Notices and debug log (added 2026-11-30)

- Obsidian shows "Updated N links in M files." after every `fileManager.renameFile`. Its `Notice` constructor builds the DOM directly (no `setMessage` call to patch). So while each rename runs, a `MutationObserver` on `document.body` removes new `.notice` elements whose text contains a digit, and sums their link counts. Renames to temporary names aren't counted. The plugin then shows one notice per live rename, per batch, and per undo or redo. Risk: an unrelated notice with a number that appears during the few ms of a rename is hidden too.
- The debug log is on by default with 1-day retention, so the first occurrence of a bug is already recorded. It holds note text (the line at the cursor), which is why Show log warns before you copy it into a public issue.

## How a rename is applied

Obsidian's link updater (`fileManager.renameFile` with "Automatically update internal links") rewrites links at the positions in the metadata cache. In an open editor it dispatches a minimal-diff transaction with `userEvent: "set"`, and **that transaction is added to undo history** (verified with Obsidian 1.14.4).

So the plugin works like this:

1. While the mode is on, typing inside a link's name (whose target resolves) is marked `addToHistory: false`, and the link is tracked as `pending` (with its original name, the target path and the source path).
2. On commit, the plugin puts the original name back (no history), always saves the note, and waits (up to 2 s) until every cached link position matches the editor text. Then it calls `renameFile`. The updater writes the new name into this editor and every other note. Afterwards the plugin waits (up to 1.5 s) for the editor to equal the disk content. If it doesn't, the plugin applies the disk content itself as one minimal, history-free change.
3. While the rename is in flight, `set` transactions in this editor are kept out of history.
4. The plugin then dispatches an effects-only transaction that carries `renameEffect {from, to}`. That transaction is the undo step.

## Undo

`invertedEffects` (from `@codemirror/commands`) stores the swapped `renameEffect` in history. Undoing the marker dispatches `{from: new, to: old}` with `userEvent: "undo"`. An update listener performs that rename through the same in-flight path, so the updater's `set` transaction does not clear the redo stack. Redo applies the inverse of the inverse.

## Pitfalls hit

- `getLeavesOfType("markdown")` returns deferred (not yet loaded) views without `getMode()`. Check `leaf.view instanceof MarkdownView`.
- Several view updates can queue a commit before the first commit clears `pending`. A stale range then ate the text after the link. Queued commits re-read the current `pending` field.
- When a tab opens another note, Obsidian swaps the editor state. The `pending` range then maps into the new document, so commit checks the source path.
- **Obsidian's link suggester** (it opens while typing inside `[[…]]`, but only for real keystrokes, not for dispatched transactions) takes Enter before CodeMirror keymaps see it. Accepting a suggestion replaces the whole link (`[[Test 2x]]`, brackets included) and puts the cursor after `]]`. With a plain mapped range, the brackets became part of the "name". The rename was then refused, and restoring the old name over that range wiped out the brackets. Fixes:
  - After every change, the pending edit is re-anchored to the link's parsed name range (`mapPending`), and dropped if no link is left.
  - Any change within the pending link's brackets stays out of history.
  - Enter is caught by a window capture-phase `keydown` listener (target inside this editor's `contentDOM`), not a CodeMirror keymap.
  - The suggester is closed while a link edit is pending (its suggestions point at other files, so they are never a rename).
- To reproduce real-key behaviour, the plugin keeps a debug log, `app.plugins.plugins['wikilink-rename-mode'].debugLog`. It records transactions, key presses (with whether a suggester was open) and commit decisions while Rename mode is on. Scripted keystrokes through System Events are blocked on this machine (no Accessibility permission).
- **A real-typing failure, seen once:** two renames of the same file a few seconds apart (`Test 2` → `Test 2x`, then deleting the `x`). The second rename updated the file but not the open editor (no `set` transaction arrived), and the editor's autosave then wrote the old link back to disk. The likely cause is that Obsidian doesn't reload an editor that has unsaved changes. Dispatched-transaction tests never reproduced it. Fixes: save unconditionally before renaming, wait for the cache to match, and verify, then apply the disk content afterwards. The `rename.pre` / `rename.post` debug entries show whether the cache synced and whether the editor caught up on its own.
- **A second real-typing failure:** the file was renamed, but Obsidian's updater didn't touch the edited note at all (neither disk nor editor changed). The root cause is unconfirmed. The suspect is a stale link index: the note's link had pointed to nothing shortly before, and link resolution is queued (`metadataCache.resolveLinks`, internal). Faking a stale `resolvedLinks` entry didn't reproduce it. Mitigations: before renaming, if `resolvedLinks[note][target]` is missing, call `resolveLinks(note)` and wait. After renaming, `fixupLinks` rewrites any link in the edited note that still has the old name, no longer resolves, and would resolve to the renamed file with the new name (debug entry `rename.fixup`). This fallback covers only the edited note, not other notes that the updater also missed. It was tested by swapping `fileManager.renameFile` for `vault.rename` (no link updates).

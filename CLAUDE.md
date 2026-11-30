# Wikilink Rename Mode

An Obsidian plugin (TypeScript, esbuild): a per-tab Rename mode in which editing a wikilink's file name renames the linked file. User docs are in `README.md`. The spec, the rename and undo mechanism, and the pitfalls are in `docs-dev/design.md`; read it before changing `src/rename.ts` or `src/undo.ts`.

## Layout

- `src/main.ts`: plugin, command, view-header icon, turning the mode off in Reading view.
- `src/mode.ts`: the Rename mode state field, the editor class for the red bar, and the label.
- `src/links.ts`: wikilink parsing and the file-name range.
- `src/rename.ts`: the pending edit, the history filter, commit on leave or Enter, and `renameFile` (save, rename, in-flight).
- `src/undo.ts`: `invertedEffects` and replaying renames on undo and redo.
- `src/debug.ts`: a ring-buffer debug log of transactions and key presses in Rename mode.

## Build and test

- `npm run build && npm run install-local` installs into `~/local_git/obsidian-playground/Test Vault` (override with `VAULT=`), then run `obsidian vault="Test Vault" plugin:reload id=wikilink-rename-mode`. `Ω build Wikilink Rename Mode into Test Vault.command` does all three.
- Test through `obsidian vault="Test Vault" eval code="…"`. Simulate typing with `cm.dispatch({changes, selection, userEvent: 'input.type'})` (deleting uses `delete.backward`), and leave the link with `cm.dispatch({selection:{anchor:0}})`. A synthetic `keydown` Enter on `cm.contentDOM` reaches the keymap. `editor.undo()` / `editor.redo()` exercise history.
- Test notes live in `Test Vault/Rename tests/` (`RT Source`, `RT Other`, `RT Target A`, `Sub/RT Target B`, `Sub/Existing`). Before testing, take a snapshot of the Test Vault with `~/local_git/obsidian-playground/Ω Infrastructure/scripts/snapshot-vault.sh`.
- Dispatched transactions don't open Obsidian's link suggester, so real-key bugs need the user to reproduce them. Read `app.plugins.plugins['wikilink-rename-mode'].debugLog` afterwards (from `src/debug.ts`).
- To see what Obsidian dispatches into an editor, wrap `cm.update` in `eval` and log each transaction's `userEvent` and `changes.toJSON()`.

## Conventions

- Conventional commits. Local commits are fine. Push only when asked.
- GitHub: `chatchavan/obsidian-wikilink-rename-mode`.

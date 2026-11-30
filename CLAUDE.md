# Wikilink Rename Mode

An Obsidian plugin (TypeScript, esbuild): per-tab Rename modes (live and batch) in which editing a wikilink's file name renames the linked file. User docs are in `README.md`. The spec, the rename and undo mechanism, and the pitfalls are in `docs-dev/design.md`; read it before changing `src/rename.ts` or `src/undo.ts`.

## Layout

- `src/main.ts`: plugin, commands, the header-icon menu (off / live / batch), leave prompts (switching mode, Reading view, orphaned batches).
- `src/mode.ts`: the three-state mode field and the editor classes (`wrm-active wrm-live|wrm-batch`).
- `src/links.ts`: wikilink parsing (whole-link and file-name ranges).
- `src/executor.ts`: `applyRenames` (save, cache sync, index check, ordered renames with temporary names for cycles, editor catch-up, `fixupLinks`). Also `renameEffect` and the in-flight history filter.
- `src/live.ts`: live mode (the pending edit, the history filter, commit on leave or Enter). It also exports `remap`, `editedLink` and `closeSuggest`, which batch mode reuses.
- `src/batch.ts`: batch entries, `planItems` validation, tint decorations, commit and discard, and orphaned batches (the editor closed or switched note, so the batch is applied on disk).
- `src/ui.ts`: the label (with Commit and Discard in batch mode) and the leave modal.
- `src/undo.ts`: `invertedEffects` and replaying renames (a list of pairs) on undo and redo.
- `src/debug.ts`: the debug log of transactions, key presses and rename decisions in Rename mode. It is persisted to `debug-log.jsonl` in the plugin folder (flushed 2 s after the last entry and on unload) and trimmed by age (setting) and to 5000 entries.
- `src/settings.ts`: the settings tab (record log, retention, Show log modal with copy, Clear log, GitHub Issues link).

## Build and test

- `npm run build && npm run install-local` installs into `~/local_git/obsidian-playground/Test Vault` (override with `VAULT=`), then run `obsidian vault="Test Vault" plugin:reload id=wikilink-rename-mode`. `Ω build Wikilink Rename Mode into Test Vault.command` does all three.
- Test through `obsidian vault="Test Vault" eval code="…"`. Simulate typing with `cm.dispatch({changes, selection, userEvent: 'input.type'})` (deleting uses `delete.backward`), and leave the link with `cm.dispatch({selection:{anchor:0}})`. A synthetic `keydown` Enter on `cm.contentDOM` reaches the keymap. `editor.undo()` / `editor.redo()` exercise history.
- Test notes live in `Test Vault/Rename tests/` (`RT Source`, `RT Other`, `RT Target A`, `Sub/RT Target B`, `Sub/Existing`). Batch tests rebuild `Rename tests/Batch/` (`Note`, `Other`, `A`, `B`, `S1`, `S2`, `Taken`).
- Modals open in Obsidian's *active* window (`activeDocument`), which can be a different window from the one `eval` runs in, so query `activeDocument`, not `document`.
- Leave prompts are Obsidian modals. Drive them with `document.querySelector('.modal-container .modal')` and click its buttons by text. Before testing, take a snapshot of the Test Vault with `~/local_git/obsidian-playground/Ω Infrastructure/scripts/snapshot-vault.sh`.
- Dispatched transactions don't open Obsidian's link suggester, so real-key bugs need the user to reproduce them. Read `app.plugins.plugins['wikilink-rename-mode'].debugLog` afterwards: an array of `[epoch ms, type, data]`.
- To see what Obsidian dispatches into an editor, wrap `cm.update` in `eval` and log each transaction's `userEvent` and `changes.toJSON()`.

## Conventions

- Conventional commits. Local commits are fine. Push only when asked.
- GitHub: `chatchavan/obsidian-wikilink-rename-mode`.

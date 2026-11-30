# Wikilink Rename Mode

An Obsidian plugin (proof of concept, desktop only) that renames files by editing their wikilinks. It adds two per-tab Rename modes:

- **Live:** each edited link renames its file as soon as you leave the link.
- **Batch:** you edit any number of links, review them, and rename all the files at once.

Obsidian then updates every link to the renamed files across the vault.

## Turning a mode on

Click the text-cursor icon in the tab header and choose **Rename mode (live)**, **Rename mode (batch)** or **Rename mode off**. You can also use these commands (they have no default hotkeys):

- **Toggle Rename mode (live)**
- **Toggle Rename mode (batch)**
- **Commit batch renames**
- **Discard batch renames**

While a mode is on, a red bar runs down the editor's left edge and a red label sits at the bottom-left.

## Live mode

1. Edit the name inside a link, for example `[[Meeting notes]]` → `[[Meeting notes 2026]]`. The name under edit gets a wavy red underline.
2. Move the cursor out of the link, or press **Enter**. The file is renamed.
3. **Cmd+Z** undoes the rename and **Cmd+Shift+Z** redoes it.

If the new name is refused (see the rules below), a notice explains why and the old text comes back.

## Batch mode

1. Edit the names of as many links as you like. Each edited link gets a yellow tint. Hover over it to see `Old → New`.
2. A link turns red when its new name has a problem. The hover text says what's wrong. Problems include:
   - two links to the same file with different new names
   - a name that already exists
   - two files renamed to the same name
   - an invalid name
3. The label shows `RENAME MODE (BATCH) · N changes · M problems`, with **Commit** and **Discard** buttons.
4. **Commit** checks the whole batch first. If anything has a problem, nothing is renamed. Otherwise every file is renamed together. Chains and swaps (`A → B` together with `B → A`) work: the plugin uses a temporary name where needed.
5. One **Cmd+Z** undoes the whole batch, and **Cmd+Shift+Z** redoes it.
6. **Discard** puts the original names back.

Leaving batch mode with uncommitted edits asks first:
- Switching the mode or going to Reading view offers **Commit**, **Discard** or **Cancel**.
- Closing the tab or opening another note in it offers **Commit** or **Discard**. That choice is applied to the note on disk, and it can't be undone.

Each live rename shows one notice, for example `Renamed "Old" → "New" · updated 3 links`. A batch shows one notice in total, for example `Renamed 4 files · updated 9 links`.

## Settings and bug reports

**Settings → Wikilink Rename Mode** has:

- **Record debug log** (on by default). While a Rename mode is on, records editor changes, key presses and rename decisions. The log is kept in the plugin folder as `debug-log.jsonl`. It contains lines of your notes around the edited links.
- **Keep entries for:** 1 day (default), 7 days or 30 days. Older entries are deleted.
- **Show log** opens the log with **Copy to clipboard** and **Open GitHub Issues** buttons. **Clear log** empties it.
- **Report a bug** links to the [GitHub Issues page](https://github.com/chatchavan/obsidian-wikilink-rename-mode/issues). Describe what you did and paste the copied log, after checking it for anything private.

## Rules (both modes)

- Only the file name counts. For `[[folder/Name.png#Heading|alias]]`, you edit `Name`. The folder, extension, heading and alias edit like normal text, and the file stays in its folder.
- Works with `[[…]]` and `![[…]]`, for notes and attachments. A link that points to no file edits like normal text.
- A new name is refused when it already exists in that folder (ignoring case), is empty, has leading or trailing spaces, or contains `\ / : # ^ [ ] | * " < > ?`.
- No alias is added for the old name.
- Typing inside a link name isn't an undo step of its own. Cmd+Z undoes whole renames, not the letters you typed in a name. To undo uncommitted batch edits, use **Discard**.
- Obsidian's link suggestions are closed while you edit a link name.
- Obsidian rewrites links following your **Files and links → New link format** setting. With "Shortest path", `[[Sub/Old]]` can become `[[New]]`.
- Reading view, opening another note in the tab, or closing it turns the mode off.

## Known limitations

- Live mode: if you open another note in the tab before leaving an edited link, nothing is renamed, and the link keeps the new, unresolved name.
- Undo works only in the tab where the rename happened, and only while that tab keeps its history (the history is lost when the tab opens another note). Undo is refused if a name has been taken in the meantime.
- If Obsidian's link updater misses a link, the plugin repairs it in the edited note only, not in other notes.
- Each commit takes a moment (up to about 1 s) because the note is saved first.

## Build and install

```bash
npm install
npm run build
npm run install-local                       # copies into ~/local_git/obsidian-playground/Test Vault
VAULT="/path/to/vault" npm run install-local
```

Or double-click `Ω build Wikilink Rename Mode into Test Vault.command`. It builds the plugin, installs it and reloads it in Obsidian.

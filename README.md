# Wikilink Rename Mode

An Obsidian plugin (proof of concept, desktop only). It adds a per-tab **Rename mode**. While the mode is on, editing the file-name part of a wikilink renames the linked file, and Obsidian updates every link to it.

## Usage

1. Turn Rename mode on in a note. Use the command **Wikilink Rename Mode: Toggle Rename mode** (it has no default hotkey) or the text-cursor icon in the tab header. A red bar appears on the editor's left edge, and a red **RENAME MODE** label appears at the bottom-left.
2. Edit the name inside a link, for example `[[Meeting notes]]` → `[[Meeting notes 2026]]`. The name under edit gets a wavy red underline.
3. Move the cursor out of the link, or press **Enter**. The file is renamed.
4. Undo the rename with **Cmd+Z** and redo it with **Cmd+Shift+Z**.

Other text edits normally while the mode is on.

## Rules

- Only the file name counts. For `[[folder/Name.png#Heading|alias]]`, you edit `Name`. The folder, extension, heading and alias edit like normal text, and the file stays in its folder.
- Works with `[[…]]` and `![[…]]`, for notes and attachments.
- A link that points to no file edits like normal text.
- A rename is refused (with a notice, and the old text comes back) when the new name already exists in that folder, is empty, has leading or trailing spaces, or contains `\ / : # ^ [ ] | * " < > ?`.
- No alias is added for the old name.
- The mode turns off when the tab switches to Reading view, opens another note, or closes.
- Obsidian rewrites links after a rename following your **Files and links → New link format** setting. With "Shortest path", `[[Sub/Old]]` can become `[[New]]`.

## Known limitations

- If you switch the tab to another note before leaving an edited link, nothing is renamed and the link keeps the new, unresolved name.
- Undo works only in the tab where the rename happened, and only while that tab keeps its history (it is lost when the tab opens another note).
- Undo is refused if the original name has been taken in the meantime.
- Each rename takes a moment (up to about 1 s) because the note is saved first.

## Build and install

```bash
npm install
npm run build
npm run install-local                       # copies into ~/local_git/obsidian-playground/Test Vault
VAULT="/path/to/vault" npm run install-local
```

Or double-click `Ω build Wikilink Rename Mode into Test Vault.command`. It builds the plugin, installs it and reloads it in Obsidian.

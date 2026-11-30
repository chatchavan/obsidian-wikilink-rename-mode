#!/bin/zsh
# Build the Wikilink Rename Mode plugin and install it into the Test Vault.
set -e
cd "${0:A:h}"
[ -d node_modules ] || npm install
npm run build
npm run install-local
command -v obsidian >/dev/null && obsidian vault="Test Vault" plugin:reload id=wikilink-rename-mode || true

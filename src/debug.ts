import { Extension } from "@codemirror/state";
import { EditorView, ViewPlugin, ViewUpdate } from "@codemirror/view";
import { App } from "obsidian";
import { isRenameMode, renameModeField } from "./mode";

/** Ring buffer of recent events, read from `obsidian eval` as `app.plugins.plugins['wikilink-rename-mode'].debugLog`. */
export const debugLog: unknown[] = [];

export function dlog(...entry: unknown[]) {
	debugLog.push([Date.now() % 100000, ...entry]);
	if (debugLog.length > 300) debugLog.splice(0, debugLog.length - 300);
}

const EVENTS = ["input", "delete", "undo", "redo", "set", "select", "move"];

/** Logs transactions and key presses while Rename mode is on. */
export function debugExtension(app: App, pendingOf: (v: EditorView) => unknown): Extension {
	const plugin = ViewPlugin.fromClass(
		class {
			update(u: ViewUpdate) {
				const on = u.state.field(renameModeField, false) || u.startState.field(renameModeField, false);
				if (!on) return;
				for (const tr of u.transactions) {
					dlog("tr", {
						ev: EVENTS.filter((e) => tr.isUserEvent(e)).join(","),
						changes: tr.changes.empty ? null : tr.changes.toJSON(),
						effects: tr.effects.length,
						sel: [tr.selection?.main.from, tr.selection?.main.to],
					});
				}
				if (u.docChanged || u.selectionSet) {
					const line = u.state.doc.lineAt(u.state.selection.main.head);
					dlog("state", { line: line.text, head: u.state.selection.main.head - line.from, pending: pendingOf(u.view) });
				}
			}
		},
		{
			eventHandlers: {
				keydown(e, view) {
					if (!isRenameMode(view)) return;
					// eslint-disable-next-line @typescript-eslint/no-explicit-any
					const suggest = (app.workspace as any).editorSuggest?.currentSuggest;
					dlog("key", { key: e.key, suggestOpen: !!suggest, suggest: suggest?.constructor?.name });
				},
			},
		}
	);
	return plugin;
}

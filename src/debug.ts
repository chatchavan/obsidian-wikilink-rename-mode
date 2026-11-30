import { Extension } from "@codemirror/state";
import { EditorView, ViewPlugin, ViewUpdate } from "@codemirror/view";
import { App, apiVersion, normalizePath } from "obsidian";
import { isRenameMode, renameModeField } from "./mode";

/** One log entry: [time in ms since epoch, type, data]. */
export type LogEntry = [number, string, unknown];

const MAX_ENTRIES = 5000;
const DAY = 24 * 60 * 60 * 1000;

/**
 * The debug log: transactions, key presses and rename decisions while a Rename mode is on.
 * Kept in memory and in `debug-log.jsonl` in the plugin folder, trimmed by age. Read it from
 * `obsidian eval` as `app.plugins.plugins['wikilink-rename-mode'].debugLog`.
 */
class DebugLog {
	entries: LogEntry[] = [];
	enabled = true;
	retentionDays = 1;
	private app: App | null = null;
	private path = "";
	private timer: number | null = null;
	private header = "";

	async init(app: App, pluginDir: string, header: string) {
		this.app = app;
		this.path = normalizePath(`${pluginDir}/debug-log.jsonl`);
		this.header = header;
		try {
			if (await app.vault.adapter.exists(this.path)) {
				const text = await app.vault.adapter.read(this.path);
				const loaded: LogEntry[] = [];
				for (const line of text.split("\n")) {
					if (!line.trim()) continue;
					try {
						loaded.push(JSON.parse(line) as LogEntry);
					} catch {
						// Skip a damaged line.
					}
				}
				this.entries = [...loaded, ...this.entries];
			}
		} catch {
			// No log yet, or unreadable: start empty.
		}
		this.trim();
	}

	push(type: string, data: unknown) {
		if (!this.enabled) return;
		this.entries.push([Date.now(), type, data]);
		if (this.entries.length > MAX_ENTRIES * 1.2) this.trim();
		this.schedule();
	}

	/** Drops entries older than the retention period, and the oldest beyond the size cap. */
	trim() {
		const cutoff = Date.now() - this.retentionDays * DAY;
		this.entries = this.entries.filter((e) => e[0] >= cutoff).slice(-MAX_ENTRIES);
	}

	private schedule() {
		if (this.timer !== null) return;
		this.timer = window.setTimeout(() => {
			this.timer = null;
			void this.flush();
		}, 2000);
	}

	async flush() {
		if (this.timer !== null) {
			window.clearTimeout(this.timer);
			this.timer = null;
		}
		if (!this.app || !this.path) return;
		this.trim();
		const text = this.entries.map((e) => JSON.stringify(e)).join("\n");
		await this.app.vault.adapter.write(this.path, text ? text + "\n" : "");
	}

	async clear() {
		this.entries = [];
		await this.flush();
	}

	/** The log as text for a bug report. */
	format(): string {
		const lines = this.entries.map((e) => {
			const t = new Date(e[0]).toISOString().replace("T", " ").replace("Z", "");
			return `${t} ${e[1]} ${JSON.stringify(e[2])}`;
		});
		return [this.header, `Entries: ${this.entries.length} (kept ${this.retentionDays} day${this.retentionDays === 1 ? "" : "s"})`, "", ...lines].join("\n");
	}
}

export const debugLog = new DebugLog();

export function dlog(type: string, data?: unknown) {
	debugLog.push(type, data);
}

export function logHeader(pluginVersion: string): string {
	return `Wikilink Rename Mode ${pluginVersion} · Obsidian ${apiVersion} · ${navigator.platform}`;
}

const EVENTS = ["input", "delete", "undo", "redo", "set", "select", "move"];

/** Logs transactions and key presses while Rename mode is on. */
export function debugExtension(app: App, pendingOf: (v: EditorView) => unknown): Extension {
	return ViewPlugin.fromClass(
		class {
			update(u: ViewUpdate) {
				if (!debugLog.enabled) return;
				const on = u.state.field(renameModeField, false) !== "off" || u.startState.field(renameModeField, false) !== "off";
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
					if (!debugLog.enabled || !isRenameMode(view)) return;
					// eslint-disable-next-line @typescript-eslint/no-explicit-any
					const suggest = (app.workspace as any).editorSuggest?.currentSuggest;
					dlog("key", { key: e.key, suggestOpen: !!suggest, suggest: suggest?.constructor?.name });
				},
			},
		}
	);
}

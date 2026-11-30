import { MarkdownView, Menu, Plugin } from "obsidian";
import { EditorView } from "@codemirror/view";
import { Mode, modeExtension, modeOf, setRenameMode } from "./mode";
import { executorExtension } from "./executor";
import { commitOnEnter, liveExtension, pendingField } from "./live";
import { batchExtension, batchField, commitBatch, discardBatch, hasBatchChanges, plan, resetInView, resolveOrphan } from "./batch";
import { askLeave, labelExtension } from "./ui";
import { undoExtension } from "./undo";
import { debugExtension, debugLog, logHeader } from "./debug";
import { DEFAULT_SETTINGS, RenameModeSettingTab, Settings } from "./settings";

const ICON = "text-cursor-input";

export default class WikilinkRenameModePlugin extends Plugin {
	private actions = new WeakMap<MarkdownView, HTMLElement>();
	/** Views with a leave prompt open, so layout changes don't ask twice. */
	private asking = new WeakSet<EditorView>();
	private unloading = false;
	settings: Settings = { ...DEFAULT_SETTINGS };

	/** The debug log entries, for `obsidian eval`. */
	get debugLog() {
		return debugLog.entries;
	}

	async onload() {
		this.settings = { ...DEFAULT_SETTINGS, ...((await this.loadData()) as Partial<Settings> | null) };
		debugLog.enabled = this.settings.debugLog;
		debugLog.retentionDays = this.settings.logRetentionDays;
		await debugLog.init(this.app, this.manifest.dir ?? "", logHeader(this.manifest.version));
		this.addSettingTab(new RenameModeSettingTab(this.app, this));

		this.registerEditorExtension([
			modeExtension,
			executorExtension,
			liveExtension(this.app),
			batchExtension(this.app, (orphan, view) => {
				// Unloading: the extensions are removed before onunload, so reset the editor here.
				if (this.unloading) {
					if (!resetInView(view, orphan)) void resolveOrphan(this.app, orphan, false);
					return;
				}
				void (async () => {
					const choice = await askLeave(this.app, orphan.edits.length, false);
					await resolveOrphan(this.app, orphan, choice === "commit");
				})();
			}),
			labelExtension(this.app, {
				commit: (view) => void commitBatch(this.app, view),
				discard: (view) => discardBatch(view),
			}),
			undoExtension(this.app),
			debugExtension(this.app, (v) => v.state.field(pendingField, false) ?? v.state.field(batchField, false)),
		]);

		this.addCommand({
			id: "toggle-rename-mode",
			name: "Toggle Rename mode (live)",
			icon: ICON,
			checkCallback: (checking) =>
				this.withView(checking, (v, cm) => this.setMode(v, cm && modeOf(cm) === "live" ? "off" : "live")),
		});
		this.addCommand({
			id: "toggle-rename-mode-batch",
			name: "Toggle Rename mode (batch)",
			icon: ICON,
			checkCallback: (checking) =>
				this.withView(checking, (v, cm) => this.setMode(v, cm && modeOf(cm) === "batch" ? "off" : "batch")),
		});
		this.addCommand({
			id: "commit-batch",
			name: "Commit batch renames",
			checkCallback: (checking) => this.withBatch(checking, (cm) => void commitBatch(this.app, cm)),
		});
		this.addCommand({
			id: "discard-batch",
			name: "Discard batch renames",
			checkCallback: (checking) => this.withBatch(checking, (cm) => discardBatch(cm)),
		});

		// Enter commits a live edit; Obsidian's link suggester would take it before CodeMirror.
		this.registerDomEvent(
			window,
			"keydown",
			(e) => {
				if (e.key !== "Enter" || e.isComposing || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
				const view = this.app.workspace.getActiveViewOfType(MarkdownView);
				const cm = view && cmOf(view);
				if (!cm || !(e.target instanceof Node) || !cm.contentDOM.contains(e.target)) return;
				if (commitOnEnter(this.app, cm)) {
					e.preventDefault();
					e.stopImmediatePropagation();
				}
			},
			{ capture: true }
		);

		this.registerEvent(this.app.workspace.on("layout-change", () => this.syncViews()));
		this.app.workspace.onLayoutReady(() => this.syncViews());
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}

	onunload() {
		this.unloading = true;
		void debugLog.flush();
		for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
			if (!(leaf.view instanceof MarkdownView)) continue;
			this.actions.get(leaf.view)?.remove();
			const cm = cmOf(leaf.view);
			// Uncommitted batch edits are reset by the batch view plugin's destroy hook: the editor
			// extensions are already removed when onunload runs.
			if (cm && modeOf(cm) !== "off") cm.dispatch({ effects: setRenameMode.of("off") });
		}
	}

	private withView(checking: boolean, run: (v: MarkdownView, cm: EditorView | null) => unknown) {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!view) return false;
		if (!checking) void run(view, cmOf(view));
		return true;
	}

	private withBatch(checking: boolean, run: (cm: EditorView) => unknown) {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		const cm = view && cmOf(view);
		if (!cm || modeOf(cm) !== "batch") return false;
		if (!checking) void run(cm);
		return true;
	}

	/**
	 * Switches a view's Rename mode. From Reading view, switches to editing first. Leaving batch
	 * mode with uncommitted renames asks first; returns false when the switch was cancelled.
	 */
	async setMode(view: MarkdownView, mode: Mode): Promise<boolean> {
		if (mode !== "off" && view.getMode() === "preview") await setPreview(view, false);
		const cm = cmOf(view);
		if (!cm) return false;
		if (modeOf(cm) === mode) return true;
		if (!(await this.settleBatch(cm, mode))) return false;
		cm.dispatch({ effects: setRenameMode.of(mode) });
		this.actions.get(view)?.toggleClass("wrm-action-on", mode !== "off");
		return true;
	}

	/** Before leaving batch mode: commit, discard or cancel uncommitted renames. */
	private async settleBatch(cm: EditorView, next: Mode): Promise<boolean> {
		if (modeOf(cm) !== "batch" || next === "batch" || !hasBatchChanges(cm.state)) return true;
		if (this.asking.has(cm)) return false;
		this.asking.add(cm);
		try {
			const choice = await askLeave(this.app, plan(this.app, cm.state).changed, true);
			if (choice === "cancel") return false;
			if (choice === "discard") {
				discardBatch(cm);
				return true;
			}
			return await commitBatch(this.app, cm);
		} finally {
			this.asking.delete(cm);
		}
	}

	private showMenu(view: MarkdownView, evt: MouseEvent) {
		const cm = cmOf(view);
		const cur = cm ? modeOf(cm) : "off";
		const menu = new Menu();
		const items: [Mode, string][] = [
			["off", "Rename mode off"],
			["live", "Rename mode (live)"],
			["batch", "Rename mode (batch)"],
		];
		for (const [mode, title] of items) {
			menu.addItem((i) => i.setTitle(title).setChecked(cur === mode).onClick(() => void this.setMode(view, mode)));
		}
		menu.showAtMouseEvent(evt);
	}

	/** Adds the header icon to new views; leaves Rename mode in views now in Reading view. */
	syncViews() {
		for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
			if (!(leaf.view instanceof MarkdownView)) continue;
			const view = leaf.view;
			if (!this.actions.has(view)) {
				const el = view.addAction(ICON, "Rename mode", (evt) => this.showMenu(view, evt));
				this.actions.set(view, el);
			}
			const cm = cmOf(view);
			if (!cm) continue;
			this.actions.get(view)?.toggleClass("wrm-action-on", modeOf(cm) !== "off");
			if (view.getMode() === "preview" && modeOf(cm) !== "off" && !this.asking.has(cm)) {
				void this.leavePreview(view, cm);
			}
		}
	}

	/**
	 * Reading view turns Rename mode off. Uncommitted batch renames are settled in editing view
	 * first (Reading view doesn't save the editor's text); on Cancel the view stays in editing.
	 */
	private async leavePreview(view: MarkdownView, cm: EditorView) {
		if (hasBatchChanges(cm.state)) {
			this.asking.add(cm);
			await setPreview(view, false);
			this.asking.delete(cm);
			if (!(await this.settleBatch(cm, "off"))) return;
			cm.dispatch({ effects: setRenameMode.of("off") });
			this.actions.get(view)?.toggleClass("wrm-action-on", false);
			await setPreview(view, true);
			return;
		}
		cm.dispatch({ effects: setRenameMode.of("off") });
		this.actions.get(view)?.toggleClass("wrm-action-on", false);
	}
}

async function setPreview(view: MarkdownView, preview: boolean) {
	const state = view.leaf.getViewState();
	await view.leaf.setViewState({ ...state, state: { ...state.state, mode: preview ? "preview" : "source" } });
}

export function cmOf(view: MarkdownView): EditorView | null {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	return ((view.editor as any)?.cm as EditorView) ?? null;
}

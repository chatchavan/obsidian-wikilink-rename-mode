import { MarkdownView, Plugin } from "obsidian";
import { EditorView } from "@codemirror/view";
import { isRenameMode, modeExtension, setRenameMode } from "./mode";
import { commitOnEnter, pendingField, renameExtension } from "./rename";
import { debugExtension, debugLog } from "./debug";
import { undoExtension } from "./undo";

const ICON = "text-cursor-input";

export default class WikilinkRenameModePlugin extends Plugin {
	private actions = new WeakMap<MarkdownView, HTMLElement>();
	debugLog = debugLog;

	async onload() {
		this.registerEditorExtension([modeExtension, renameExtension(this.app), undoExtension(this.app), debugExtension(this.app, (v) => v.state.field(pendingField, false))]);

		this.addCommand({
			id: "toggle-rename-mode",
			name: "Toggle Rename mode",
			icon: ICON,
			checkCallback: (checking) => {
				const view = this.app.workspace.getActiveViewOfType(MarkdownView);
				if (!view) return false;
				if (!checking) void this.toggle(view);
				return true;
			},
		});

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

	onunload() {
		for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
			if (!(leaf.view instanceof MarkdownView)) continue;
			const view = leaf.view;
			this.actions.get(view)?.remove();
			const cm = cmOf(view);
			if (cm && isRenameMode(cm)) cm.dispatch({ effects: setRenameMode.of(false) });
		}
	}

	/** Toggles Rename mode in a view. From Reading view, it switches to editing first. */
	async toggle(view: MarkdownView) {
		if (view.getMode() === "preview") {
			const state = view.leaf.getViewState();
			await view.leaf.setViewState({ ...state, state: { ...state.state, mode: "source" } });
			this.setMode(view, true);
			return;
		}
		const cm = cmOf(view);
		if (cm) this.setMode(view, !isRenameMode(cm));
	}

	setMode(view: MarkdownView, on: boolean) {
		const cm = cmOf(view);
		if (!cm || isRenameMode(cm) === on) return;
		cm.dispatch({ effects: setRenameMode.of(on) });
		this.actions.get(view)?.toggleClass("wrm-action-on", on);
	}

	/** Adds the header icon to new views and turns the mode off in views now in Reading view. */
	syncViews() {
		for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
			if (!(leaf.view instanceof MarkdownView)) continue;
			const view = leaf.view;
			if (!this.actions.has(view)) {
				const el = view.addAction(ICON, "Toggle Rename mode", () => void this.toggle(view));
				this.actions.set(view, el);
			}
			const cm = cmOf(view);
			if (view.getMode() === "preview" && cm && isRenameMode(cm)) this.setMode(view, false);
		}
	}
}

export function cmOf(view: MarkdownView): EditorView | null {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	return ((view.editor as any)?.cm as EditorView) ?? null;
}

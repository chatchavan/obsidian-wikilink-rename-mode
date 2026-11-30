import { StateEffect, StateField, Extension } from "@codemirror/state";
import { EditorView, ViewPlugin, ViewUpdate } from "@codemirror/view";

/** Turns Rename mode on (true) or off (false) for one editor. */
export const setRenameMode = StateEffect.define<boolean>();

/** Whether Rename mode is on in this editor. Lives in the editor's state, so it is per tab. */
export const renameModeField = StateField.define<boolean>({
	create: () => false,
	update(value, tr) {
		for (const e of tr.effects) if (e.is(setRenameMode)) value = e.value;
		return value;
	},
	provide: (field) =>
		EditorView.editorAttributes.from(field, (on) =>
			on ? { class: "wrm-active" } : ({} as Record<string, string>)
		),
});

export function isRenameMode(view: EditorView): boolean {
	return view.state.field(renameModeField, false) ?? false;
}

/** The persistent red label at the bottom-left of the editor. */
const labelPlugin = ViewPlugin.fromClass(
	class {
		label: HTMLElement | null = null;
		constructor(readonly view: EditorView) {
			this.sync();
		}
		update(u: ViewUpdate) {
			if (u.startState.field(renameModeField, false) !== u.state.field(renameModeField, false))
				this.sync();
		}
		sync() {
			const on = isRenameMode(this.view);
			if (on && !this.label) {
				this.label = this.view.dom.createDiv({ cls: "wrm-label", text: "RENAME MODE" });
			} else if (!on && this.label) {
				this.label.remove();
				this.label = null;
			}
		}
		destroy() {
			this.label?.remove();
		}
	}
);

export const modeExtension: Extension = [renameModeField, labelPlugin];

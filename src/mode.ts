import { StateEffect, StateField, Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

export type Mode = "off" | "live" | "batch";

/** Sets the Rename mode of one editor. */
export const setRenameMode = StateEffect.define<Mode>();

/** The Rename mode of this editor. Lives in the editor's state, so it is per tab. */
export const renameModeField = StateField.define<Mode>({
	create: () => "off",
	update(value, tr) {
		for (const e of tr.effects) if (e.is(setRenameMode)) value = e.value;
		return value;
	},
	provide: (field) =>
		EditorView.editorAttributes.from(field, (m) =>
			m === "off" ? ({} as Record<string, string>) : { class: `wrm-active wrm-${m}` }
		),
});

export function modeOf(view: EditorView): Mode {
	return view.state.field(renameModeField, false) ?? "off";
}

export function isRenameMode(view: EditorView): boolean {
	return modeOf(view) !== "off";
}

export const modeExtension: Extension = [renameModeField];

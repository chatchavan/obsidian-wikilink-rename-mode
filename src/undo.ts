import { Extension } from "@codemirror/state";
import { invertedEffects } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { App, Notice, TFile } from "obsidian";
import { renameEffect, renameFile } from "./rename";

/**
 * Makes renames part of the editor's undo history. The rename's history entry carries a
 * `renameEffect`; undoing it yields the inverse effect (and redoing, the original), which
 * this extension carries out as a real rename.
 */
export function undoExtension(app: App): Extension {
	const inverse = invertedEffects.of((tr) =>
		tr.effects
			.filter((e) => e.is(renameEffect))
			.map((e) => renameEffect.of({ from: e.value.to, to: e.value.from }))
	);

	const listener = EditorView.updateListener.of((u) => {
		for (const tr of u.transactions) {
			if (!tr.isUserEvent("undo") && !tr.isUserEvent("redo")) continue;
			for (const e of tr.effects) {
				if (!e.is(renameEffect)) continue;
				const { from, to } = e.value;
				window.setTimeout(() => void replay(app, u.view, from, to), 0);
			}
		}
	});

	return [inverse, listener];
}

async function replay(app: App, view: EditorView, from: string, to: string) {
	const file = app.vault.getAbstractFileByPath(from);
	if (!(file instanceof TFile)) {
		new Notice(`Cannot undo rename: "${from}" no longer exists.`);
		return;
	}
	if (app.vault.getAbstractFileByPath(to)) {
		new Notice(`Cannot undo rename: "${to}" already exists.`);
		return;
	}
	const before = file.basename;
	if (await renameFile(app, view, file, to)) {
		new Notice(`Renamed "${before}" → "${file.basename}"`);
	}
}

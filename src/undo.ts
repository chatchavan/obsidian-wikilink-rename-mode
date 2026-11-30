import { Extension } from "@codemirror/state";
import { invertedEffects } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { App, Notice } from "obsidian";
import { RenamePair, applyRenames, renameEffect } from "./executor";

/**
 * Makes renames part of the editor's undo history. A commit's history entry carries a
 * `renameEffect` with its pairs; undoing it yields the inverse pairs (and redoing, the
 * original ones), which this extension carries out as real renames.
 */
export function undoExtension(app: App): Extension {
	const inverse = invertedEffects.of((tr) =>
		tr.effects
			.filter((e) => e.is(renameEffect))
			.map((e) => renameEffect.of((e.value as RenamePair[]).map((p) => ({ from: p.to, to: p.from }))))
	);

	const listener = EditorView.updateListener.of((u) => {
		for (const tr of u.transactions) {
			if (!tr.isUserEvent("undo") && !tr.isUserEvent("redo")) continue;
			for (const e of tr.effects) {
				if (!e.is(renameEffect)) continue;
				const pairs = e.value;
				window.setTimeout(() => void replay(app, u.view, pairs), 0);
			}
		}
	});

	return [inverse, listener];
}

async function replay(app: App, view: EditorView, pairs: RenamePair[]) {
	const done = await applyRenames(app, view, pairs);
	if (!done) return;
	const names = done.map((p) => `"${base(p.from)}" → "${base(p.to)}"`);
	new Notice(`Renamed ${names.join(", ")}`);
}

function base(path: string) {
	return path.split("/").pop()?.replace(/\.[^.]+$/, "") ?? path;
}

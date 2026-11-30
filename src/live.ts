import { EditorState, Extension, StateEffect, StateField, Transaction } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, ViewUpdate } from "@codemirror/view";
import { App, Notice, TFile } from "obsidian";
import { linkAround, linkOverlapping } from "./links";
import { modeOf, renameModeField, setRenameMode } from "./mode";
import {
	applyRenames,
	nameProblem,
	noHistory,
	occupant,
	ours,
	pathWithName,
	renameEffect,
	replaceRanges,
	sourcePath,
} from "./executor";
import { dlog } from "./debug";

/** A link whose file name is being edited in live mode, not yet applied. */
interface Pending {
	nameFrom: number;
	nameTo: number;
	/** File name as it was before the edit. */
	original: string;
	/** Vault path of the file the link pointed to. */
	targetPath: string;
	/** Note being edited; a pending edit is dropped if the tab now shows another note. */
	sourcePath: string;
}

/** Sets (in start-state coordinates) or clears the pending edit. */
const setPending = StateEffect.define<Pending | null>();

export const pendingField = StateField.define<Pending | null>({
	create: () => null,
	update(value, tr) {
		if (value) value = mapPending(value, tr);
		for (const e of tr.effects) {
			if (e.is(setPending)) value = e.value && mapPending(e.value, tr);
			if (e.is(setRenameMode) && e.value !== "live") value = null;
		}
		return value;
	},
	provide: (field) =>
		EditorView.decorations.from(field, (p) =>
			p && p.nameTo > p.nameFrom
				? Decoration.set([Decoration.mark({ class: "wrm-pending" }).range(p.nameFrom, p.nameTo)])
				: Decoration.none
		),
});

/**
 * Maps a tracked link through a transaction and re-anchors it to the link's current name, so a
 * change that rewrites the whole link (e.g. accepting a link suggestion) cannot make the
 * brackets part of the name. Returns null when no link is left there.
 */
export function remap<T extends { nameFrom: number; nameTo: number }>(p: T, tr: Transaction): T | null {
	if (tr.changes.empty) return p;
	const from = tr.changes.mapPos(p.nameFrom, -1);
	const to = Math.max(from, tr.changes.mapPos(p.nameTo, 1));
	const link = linkOverlapping(tr.newDoc, from, to);
	if (!link) return null;
	return { ...p, nameFrom: link.nameFrom, nameTo: link.nameTo };
}
const mapPending = remap<Pending>;

/** The changed ranges of a transaction, in start-state coordinates. */
export function changedRanges(tr: Transaction): [number, number][] {
	const ranges: [number, number][] = [];
	tr.changes.iterChangedRanges((fromA, toA) => ranges.push([fromA, toA]));
	return ranges;
}

/**
 * For an edit that falls inside one link's file name: that link and the file it points to.
 * The link path must resolve.
 */
export function editedLink(app: App, st: EditorState, tr: Transaction) {
	const ranges = changedRanges(tr);
	const first = ranges[0];
	if (!first) return null;
	const link = linkAround(st, first[0], first[1]);
	if (!link || !link.linkpath.trim()) return null;
	if (!ranges.every(([a, b]) => a >= link.nameFrom && b <= link.nameTo)) return null;
	const target = app.metadataCache.getFirstLinkpathDest(link.linkpath, sourcePath(st));
	return target ? { link, target } : null;
}

export function liveExtension(app: App): Extension {
	/**
	 * Keeps link-name typing out of undo history, so that the rename itself is one undo step,
	 * and starts tracking a link when its name is edited.
	 */
	const filter = EditorState.transactionFilter.of((tr) => {
		const st = tr.startState;
		if (!tr.docChanged || tr.annotation(ours)) return tr;
		if (st.field(renameModeField, false) !== "live") return tr;
		if (!tr.isUserEvent("input") && !tr.isUserEvent("delete")) return tr;

		const pending = st.field(pendingField, false);
		if (pending) {
			// Any edit within the pending link (brackets included) stays out of history.
			const link = linkOverlapping(st.doc, pending.nameFrom, pending.nameTo);
			const inside = link && changedRanges(tr).every(([a, b]) => a >= link.from && b <= link.to);
			return inside ? [tr, { annotations: noHistory }] : tr;
		}
		const hit = editedLink(app, st, tr);
		if (!hit) return tr;
		return [
			tr,
			{
				annotations: noHistory,
				effects: setPending.of({
					nameFrom: hit.link.nameFrom,
					nameTo: hit.link.nameTo,
					original: st.sliceDoc(hit.link.nameFrom, hit.link.nameTo),
					targetPath: hit.target.path,
					sourcePath: sourcePath(st),
				}),
			},
		];
	});

	/** Commits when the cursor leaves the pending link or live mode is turned off. */
	const watcher = ViewPlugin.fromClass(
		class {
			update(u: ViewUpdate) {
				const before = u.startState.field(pendingField, false);
				const p = u.state.field(pendingField, false);
				const left = u.transactions.some((t) =>
					t.effects.some((e) => e.is(setRenameMode) && e.value !== "live")
				);
				if (before && left) {
					// The field already dropped it; commit the mapped copy.
					const nameFrom = u.changes.mapPos(before.nameFrom, -1);
					const nameTo = u.changes.mapPos(before.nameTo, 1);
					queue(() => commit(app, u.view, { ...before, nameFrom, nameTo }));
					return;
				}
				if (!p) return;
				// Link suggestions point at other files, which is never a rename; hide them.
				if (u.docChanged) queue(() => closeSuggest(app));
				const outside = u.state.selection.ranges.some((r) => r.from < p.nameFrom || r.to > p.nameTo);
				if (outside) {
					const view = u.view;
					// Re-read on run: several updates can queue before the first commit clears it.
					queue(() => {
						const cur = view.state.field(pendingField, false);
						if (cur) void commit(app, view, cur);
					});
				}
			}
		}
	);

	return [pendingField, filter, watcher];
}

/**
 * Enter inside the pending link commits instead of inserting a line break. Called from a
 * window capture-phase listener, because Obsidian's link suggester takes Enter before
 * CodeMirror's keymaps see it. Returns true when it handled the key.
 */
export function commitOnEnter(app: App, view: EditorView): boolean {
	const p = view.state.field(pendingField, false);
	if (!p || modeOf(view) !== "live") return false;
	const sel = view.state.selection.main;
	if (sel.from < p.nameFrom || sel.to > p.nameTo) return false;
	closeSuggest(app);
	void commit(app, view, p);
	return true;
}

export function closeSuggest(app: App) {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	(app.workspace as any).editorSuggest?.currentSuggest?.close?.();
}

function queue(fn: () => unknown) {
	setTimeout(fn, 0);
}

/** Applies (or refuses) the pending edit. */
async function commit(app: App, view: EditorView, p: Pending) {
	// Clear first so a second trigger does nothing.
	if (view.state.field(pendingField, false)) {
		view.dispatch({ effects: setPending.of(null), annotations: ours.of(true) });
	}
	if (sourcePath(view.state) !== p.sourcePath) return;
	const name = view.state.sliceDoc(p.nameFrom, p.nameTo);
	dlog("commit", { p, name });
	if (name === p.original) return;

	const restore = (msg: string) => {
		new Notice(`Rename refused: ${msg}.`);
		if (view.state.sliceDoc(p.nameFrom, p.nameTo) === name) {
			replaceRanges(view, [{ from: p.nameFrom, to: p.nameTo, insert: p.original }]);
		}
	};

	const file = app.vault.getAbstractFileByPath(p.targetPath);
	if (!(file instanceof TFile)) return restore(`"${p.targetPath}" no longer exists`);
	const problem = nameProblem(name);
	if (problem) return restore(problem);
	const newPath = pathWithName(file, name);
	const existing = occupant(app, newPath);
	if (existing && existing !== file) return restore(`"${newPath}" already exists`);

	// Put the old name back so the editor matches what Obsidian's link updater expects,
	// then let the rename rewrite this link along with every other link to the file.
	replaceRanges(view, [{ from: p.nameFrom, to: p.nameTo, insert: p.original }]);
	const done = await applyRenames(app, view, [{ from: p.targetPath, to: newPath }]);
	if (!done) return;
	view.dispatch({
		effects: renameEffect.of(done),
		annotations: [ours.of(true), Transaction.userEvent.of("wrm.rename")],
	});
	new Notice(`Renamed "${p.original}" → "${name}"`);
}

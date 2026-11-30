import {
	Annotation,
	EditorState,
	Extension,
	Prec,
	StateEffect,
	StateField,
	Transaction,
} from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, ViewUpdate, keymap } from "@codemirror/view";
import { App, MarkdownView, Notice, TFile, editorInfoField } from "obsidian";
import { INVALID_NAME_RE, linkAround } from "./links";
import { isRenameMode, renameModeField, setRenameMode } from "./mode";

/** A link whose file name is being edited, not yet applied. */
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
		if (value) {
			const nameFrom = tr.changes.mapPos(value.nameFrom, -1);
			const nameTo = tr.changes.mapPos(value.nameTo, 1);
			value = { ...value, nameFrom, nameTo: Math.max(nameFrom, nameTo) };
		}
		for (const e of tr.effects) {
			if (e.is(setPending)) {
				value = e.value && {
					...e.value,
					nameFrom: tr.changes.mapPos(e.value.nameFrom, -1),
					nameTo: tr.changes.mapPos(e.value.nameTo, 1),
				};
			}
			if (e.is(setRenameMode) && !e.value) value = null;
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

/** True while this editor waits for Obsidian to rewrite its link after a rename. */
const setInFlight = StateEffect.define<boolean>();
const inFlightField = StateField.define<boolean>({
	create: () => false,
	update(value, tr) {
		for (const e of tr.effects) if (e.is(setInFlight)) value = e.value;
		return value;
	},
});

/** Marks transactions made by this plugin. */
const ours = Annotation.define<boolean>();

/** A rename applied from this editor. Recorded in undo history (see undo.ts). */
export interface RenameRecord {
	from: string;
	to: string;
}
export const renameEffect = StateEffect.define<RenameRecord>();

const noHistory = Transaction.addToHistory.of(false);

function sourcePath(state: EditorState): string {
	return state.field(editorInfoField, false)?.file?.path ?? "";
}

export function renameExtension(app: App): Extension {
	/**
	 * Keeps link-name typing and Obsidian's own link rewrite out of undo history, so that
	 * the rename itself is one undo step, and starts tracking a link when its name is edited.
	 */
	const filter = EditorState.transactionFilter.of((tr) => {
		const st = tr.startState;
		if (!tr.docChanged || tr.annotation(ours)) return tr;
		if (st.field(inFlightField, false) && tr.isUserEvent("set")) {
			return [tr, { annotations: noHistory }];
		}
		if (!st.field(renameModeField, false)) return tr;
		if (!tr.isUserEvent("input") && !tr.isUserEvent("delete")) return tr;

		const ranges: [number, number][] = [];
		tr.changes.iterChangedRanges((fromA, toA) => ranges.push([fromA, toA]));
		const pending = st.field(pendingField, false);
		if (pending) {
			const inside = ranges.every(([a, b]) => a >= pending.nameFrom && b <= pending.nameTo);
			return inside ? [tr, { annotations: noHistory }] : tr;
		}
		const first = ranges[0];
		if (!first) return tr;
		const link = linkAround(st, first[0], first[1]);
		if (!link || !ranges.every(([a, b]) => a >= link.nameFrom && b <= link.nameTo)) return tr;
		const target = app.metadataCache.getFirstLinkpathDest(link.linkpath, sourcePath(st));
		if (!target) return tr;
		return [
			tr,
			{
				annotations: noHistory,
				effects: setPending.of({
					nameFrom: link.nameFrom,
					nameTo: link.nameTo,
					original: st.sliceDoc(link.nameFrom, link.nameTo),
					targetPath: target.path,
					sourcePath: sourcePath(st),
				}),
			},
		];
	});

	/** Commits when the cursor leaves the pending link or Rename mode is turned off. */
	const watcher = ViewPlugin.fromClass(
		class {
			update(u: ViewUpdate) {
				const before = u.startState.field(pendingField, false);
				const p = u.state.field(pendingField, false);
				const modeOff = u.transactions.some((t) =>
					t.effects.some((e) => e.is(setRenameMode) && !e.value)
				);
				if (before && modeOff) {
					// The field already dropped it; commit the mapped copy.
					const nameFrom = u.changes.mapPos(before.nameFrom, -1);
					const nameTo = u.changes.mapPos(before.nameTo, 1);
					queue(() => commit(app, u.view, { ...before, nameFrom, nameTo }));
					return;
				}
				if (!p) return;
				const outside = u.state.selection.ranges.some(
					(r) => r.from < p.nameFrom || r.to > p.nameTo
				);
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

	/** Enter inside the pending link commits instead of inserting a line break. */
	const enter = Prec.highest(
		keymap.of([
			{
				key: "Enter",
				run: (view) => {
					const p = view.state.field(pendingField, false);
					if (!p || !isRenameMode(view)) return false;
					const sel = view.state.selection.main;
					if (sel.from < p.nameFrom || sel.to > p.nameTo) return false;
					void commit(app, view, p);
					return true;
				},
			},
		])
	);

	return [pendingField, inFlightField, filter, watcher, enter];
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
	if (name === p.original) return;

	const restore = (msg: string) => {
		new Notice(`Rename refused: ${msg}`);
		if (view.state.sliceDoc(p.nameFrom, p.nameTo) === name) {
			view.dispatch({
				changes: { from: p.nameFrom, to: p.nameTo, insert: p.original },
				annotations: [ours.of(true), noHistory],
			});
		}
	};

	const file = app.vault.getAbstractFileByPath(p.targetPath);
	if (!(file instanceof TFile)) return restore(`"${p.targetPath}" no longer exists.`);
	if (!name.trim() || name !== name.trim()) return restore("the name is empty or has leading/trailing spaces.");
	if (INVALID_NAME_RE.test(name)) return restore(`"${name}" contains a character not allowed in file names.`);
	const dir = file.parent && !file.parent.isRoot() ? file.parent.path + "/" : "";
	const newPath = `${dir}${name}.${file.extension}`;
	const existing = app.vault.getAbstractFileByPath(newPath);
	if (existing && existing !== file) return restore(`"${newPath}" already exists.`);

	// Put the old name back so the editor matches what Obsidian's link updater expects,
	// then let the rename rewrite this link along with every other link to the file.
	view.dispatch({
		changes: { from: p.nameFrom, to: p.nameTo, insert: p.original },
		annotations: [ours.of(true), noHistory],
	});
	const ok = await renameFile(app, view, file, newPath);
	if (!ok) return;
	view.dispatch({
		effects: renameEffect.of({ from: p.targetPath, to: newPath }),
		annotations: [ours.of(true), Transaction.userEvent.of("wrm.rename")],
	});
	new Notice(`Renamed "${p.original}" → "${name}"`);
}

/**
 * Renames `file` to `newPath` while keeping Obsidian's rewrite of this editor's links out of
 * undo history. Saves first so the metadata cache positions match the editor.
 */
export async function renameFile(app: App, view: EditorView, file: TFile, newPath: string) {
	const md = view.state.field(editorInfoField, false);
	const own = md?.file;
	view.dispatch({ effects: setInFlight.of(true), annotations: ours.of(true) });
	try {
		if (md instanceof MarkdownView && own) {
			const onDisk = await app.vault.read(own);
			if (onDisk !== view.state.doc.toString()) {
				const changed = waitForCacheChange(app, own, 1000);
				await md.save();
				await changed;
			}
		}
		await app.fileManager.renameFile(file, newPath);
		// The editor is rewritten asynchronously; give it a moment to arrive.
		await sleep(300);
		return true;
	} catch (e) {
		new Notice(`Rename failed: ${e instanceof Error ? e.message : String(e)}`);
		return false;
	} finally {
		view.dispatch({ effects: setInFlight.of(false), annotations: ours.of(true) });
	}
}

function waitForCacheChange(app: App, file: TFile, timeout: number): Promise<void> {
	return new Promise((resolve) => {
		const ref = app.metadataCache.on("changed", (f) => {
			if (f.path === file.path) done();
		});
		const timer = window.setTimeout(done, timeout);
		function done() {
			app.metadataCache.offref(ref);
			window.clearTimeout(timer);
			resolve();
		}
	});
}

function sleep(ms: number) {
	return new Promise((r) => window.setTimeout(r, ms));
}

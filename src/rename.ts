import {
	Annotation,
	EditorState,
	Extension,
	StateEffect,
	StateField,
	Transaction,
} from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, ViewUpdate } from "@codemirror/view";
import { App, MarkdownView, Notice, TFile, editorInfoField } from "obsidian";
import { INVALID_NAME_RE, linkAround, linkOverlapping, linksOnLine } from "./links";
import { isRenameMode, renameModeField, setRenameMode } from "./mode";
import { dlog } from "./debug";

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
		if (value) value = mapPending(value, tr);
		for (const e of tr.effects) {
			if (e.is(setPending)) value = e.value && mapPending(e.value, tr);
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

/**
 * Maps a pending edit through a transaction and re-anchors it to the link's current name,
 * so a change that rewrites the whole link (e.g. accepting a link suggestion) cannot make
 * the brackets part of the name. Dropped when no link is left there.
 */
function mapPending(p: Pending, tr: Transaction): Pending | null {
	if (tr.changes.empty) return p;
	const from = tr.changes.mapPos(p.nameFrom, -1);
	const to = Math.max(from, tr.changes.mapPos(p.nameTo, 1));
	const link = linkOverlapping(tr.newDoc, from, to);
	if (!link) return null;
	return { ...p, nameFrom: link.nameFrom, nameTo: link.nameTo };
}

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
			// Any edit within the pending link (brackets included) stays out of history.
			const link = linkOverlapping(st.doc, pending.nameFrom, pending.nameTo);
			const inside =
				link && ranges.every(([a, b]) => a >= link.from && b <= link.to);
			return inside ? [tr, { annotations: noHistory }] : tr;
		}
		const first = ranges[0];
		if (!first) return tr;
		const link = linkAround(st, first[0], first[1]);
		if (!link || !link.linkpath.trim()) return tr;
		if (!ranges.every(([a, b]) => a >= link.nameFrom && b <= link.nameTo)) return tr;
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
				// Link suggestions point at other files, which is never a rename; hide them.
				if (u.docChanged) queue(() => closeSuggest(app));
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

	return [pendingField, inFlightField, filter, watcher];
}

/**
 * Enter inside the pending link commits instead of inserting a line break. Called from a
 * window capture-phase listener, because Obsidian's link suggester takes Enter before
 * CodeMirror's keymaps see it. Returns true when it handled the key.
 */
export function commitOnEnter(app: App, view: EditorView): boolean {
	const p = view.state.field(pendingField, false);
	if (!p || !isRenameMode(view)) return false;
	const sel = view.state.selection.main;
	if (sel.from < p.nameFrom || sel.to > p.nameTo) return false;
	closeSuggest(app);
	void commit(app, view, p);
	return true;
}

function closeSuggest(app: App) {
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
 * undo history.
 *
 * Obsidian's link updater edits the note on disk using the metadata cache's positions, and
 * reloads an open editor only when it has no unsaved changes. So: save first, wait until the
 * cache's link positions match the editor, rename, then make sure the editor picked up the
 * new disk content (and apply it here if Obsidian did not).
 */
export async function renameFile(app: App, view: EditorView, file: TFile, newPath: string) {
	const md = view.state.field(editorInfoField, false);
	const own = md instanceof MarkdownView ? md.file : null;
	view.dispatch({ effects: setInFlight.of(true), annotations: ours.of(true) });
	try {
		if (md instanceof MarkdownView && own) {
			await md.save();
			const synced = await until(() => cacheMatches(app, own, view.state.doc.toString()), 2000);
			// The updater only rewrites notes the index lists as linking to `file`. Link
			// resolution is queued, so a link that pointed nowhere earlier can still be listed
			// as unresolved; ask for it to be resolved again and wait.
			let indexed = linksTo(app, own, file);
			if (!indexed) {
				// eslint-disable-next-line @typescript-eslint/no-explicit-any
				(app.metadataCache as any).resolveLinks?.(own.path);
				indexed = await until(() => linksTo(app, own, file), 1000);
			}
			dlog("rename.pre", { synced, indexed });
		}
		const oldBase = file.basename;
		await app.fileManager.renameFile(file, newPath);
		if (own) {
			let disk = "";
			const caughtUp = await until(async () => {
				disk = await app.vault.read(own);
				return disk === view.state.doc.toString();
			}, 1500);
			dlog("rename.post", { caughtUp });
			if (!caughtUp) applyText(view, disk);
			const fixed = fixupLinks(app, view, own.path, oldBase, file);
			if (fixed) {
				dlog("rename.fixup", { fixed });
				if (md instanceof MarkdownView) await md.save();
			}
		}
		return true;
	} catch (e) {
		new Notice(`Rename failed: ${e instanceof Error ? e.message : String(e)}`);
		return false;
	} finally {
		view.dispatch({ effects: setInFlight.of(false), annotations: ours.of(true) });
	}
}

/** True when the index lists `source` as linking to `target`. */
function linksTo(app: App, source: TFile, target: TFile): boolean {
	return !!app.metadataCache.resolvedLinks[source.path]?.[target.path];
}

/**
 * Fallback for links Obsidian's updater missed: every link in the editor whose file name is
 * `oldBase`, that no longer resolves, and that resolves to `file` with the new name, gets
 * the new name. Returns how many were changed.
 */
function fixupLinks(app: App, view: EditorView, source: string, oldBase: string, file: TFile): number {
	const doc = view.state.doc;
	const changes: { from: number; to: number; insert: string }[] = [];
	for (let n = 1; n <= doc.lines; n++) {
		const line = doc.line(n);
		if (!line.text.includes("[[")) continue;
		for (const l of linksOnLine(doc, line.from)) {
			if (doc.sliceString(l.nameFrom, l.nameTo) !== oldBase) continue;
			if (app.metadataCache.getFirstLinkpathDest(l.linkpath, source)) continue;
			const prefix = doc.sliceString(l.from + 2, l.nameFrom);
			const suffix = doc.sliceString(l.nameTo, l.from + 2 + l.linkpath.length);
			if (app.metadataCache.getFirstLinkpathDest(prefix + file.basename + suffix, source) !== file) continue;
			changes.push({ from: l.nameFrom, to: l.nameTo, insert: file.basename });
		}
	}
	if (changes.length) view.dispatch({ changes, annotations: [ours.of(true), noHistory] });
	return changes.length;
}

/** True when every cached link of `file` sits at the same text in `text`. */
function cacheMatches(app: App, file: TFile, text: string): boolean {
	const cache = app.metadataCache.getFileCache(file);
	if (!cache) return false;
	const refs = [...(cache.links ?? []), ...(cache.embeds ?? [])];
	return refs.every((r) => text.slice(r.position.start.offset, r.position.end.offset) === r.original);
}

/** Replaces the editor content with `text` as one minimal, history-free change. */
function applyText(view: EditorView, text: string) {
	const cur = view.state.doc.toString();
	let a = 0;
	while (a < cur.length && a < text.length && cur[a] === text[a]) a++;
	let b = 0;
	while (b < cur.length - a && b < text.length - a && cur[cur.length - 1 - b] === text[text.length - 1 - b]) b++;
	view.dispatch({
		changes: { from: a, to: cur.length - b, insert: text.slice(a, text.length - b) },
		annotations: [ours.of(true), noHistory],
	});
}

async function until(test: () => boolean | Promise<boolean>, timeout: number): Promise<boolean> {
	const end = Date.now() + timeout;
	for (;;) {
		if (await test()) return true;
		if (Date.now() > end) return false;
		await sleep(50);
	}
}

function sleep(ms: number) {
	return new Promise((r) => window.setTimeout(r, ms));
}

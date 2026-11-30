import { EditorState, Extension, RangeSetBuilder, StateEffect, StateField, Transaction } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate } from "@codemirror/view";
import { App, MarkdownView, Notice, TFile, editorInfoField } from "obsidian";
import { linkOverlapping } from "./links";
import { renameModeField, setRenameMode } from "./mode";
import { changedRanges, closeSuggest, editedLink, remap } from "./live";
import {
	RenamePair,
	applyRenames,
	nameProblem,
	noHistory,
	occupant,
	ours,
	patchText,
	pathWithName,
	renameEffect,
	replaceRanges,
	sourcePath,
} from "./executor";
import { dlog } from "./debug";

/** A link whose file name was edited in batch mode. */
interface Entry {
	nameFrom: number;
	nameTo: number;
	/** File name before the edit. */
	original: string;
	/** Vault path of the file the link pointed to. */
	targetPath: string;
}

const addEntry = StateEffect.define<Entry>();
const clearBatch = StateEffect.define<null>();

export const batchField = StateField.define<Entry[]>({
	create: () => [],
	update(entries, tr) {
		if (!tr.changes.empty) entries = entries.map((e) => remap(e, tr)).filter((e): e is Entry => !!e);
		for (const e of tr.effects) {
			if (e.is(addEntry)) {
				const added = remap(e.value, tr);
				if (added) entries = [...entries, added];
			}
			if (e.is(clearBatch) || (e.is(setRenameMode) && e.value !== "batch")) entries = [];
		}
		return entries;
	},
});

/** One edited link, as checked before a commit. */
export interface Item {
	original: string;
	name: string;
	targetPath: string;
	/** Present when the link is actually changed. */
	status?: "ok" | "error";
	message?: string;
	newPath?: string;
}

/** Checks a set of edited links as one batch. */
export function planItems(app: App, raw: Omit<Item, "status" | "message" | "newPath">[]) {
	const items: Item[] = raw.map((r) => ({ ...r }));
	const changed = items.filter((i) => i.name !== i.original);
	const fail = (i: Item, msg: string) => {
		i.status = "error";
		i.message ??= msg;
	};

	for (const i of changed) {
		i.status = "ok";
		const file = app.vault.getAbstractFileByPath(i.targetPath);
		if (!(file instanceof TFile)) {
			fail(i, `"${i.targetPath}" no longer exists`);
			continue;
		}
		const problem = nameProblem(i.name);
		if (problem) fail(i, problem);
		else i.newPath = pathWithName(file, i.name);
	}

	// Edited links to one file must agree on the new name.
	const byTarget = new Map<string, Item[]>();
	for (const i of changed) byTarget.set(i.targetPath, [...(byTarget.get(i.targetPath) ?? []), i]);
	for (const group of byTarget.values()) {
		if (new Set(group.map((i) => i.name)).size > 1) {
			for (const i of group) fail(i, "links to the same file have different new names");
		}
	}

	// Destinations must be free, unless their file is renamed away in this batch.
	const moving = new Set(changed.filter((i) => i.status === "ok").map((i) => i.targetPath));
	const dest = new Map<string, string>();
	for (const i of changed) {
		if (i.status !== "ok" || !i.newPath) continue;
		const key = i.newPath.toLowerCase();
		const other = dest.get(key);
		if (other && other !== i.targetPath) {
			fail(i, `another file in this batch is also renamed to "${i.name}"`);
			for (const j of changed) if (j.targetPath === other) fail(j, `another file in this batch is also renamed to "${i.name}"`);
			continue;
		}
		dest.set(key, i.targetPath);
		const occ = occupant(app, i.newPath);
		if (occ && occ.path !== i.targetPath && !moving.has(occ.path)) fail(i, `"${i.newPath}" already exists`);
	}

	const pairs: RenamePair[] = [];
	const seen = new Set<string>();
	for (const i of changed) {
		if (i.status !== "ok" || !i.newPath || seen.has(i.targetPath)) continue;
		seen.add(i.targetPath);
		pairs.push({ from: i.targetPath, to: i.newPath });
	}
	const problems = changed.filter((i) => i.status === "error").length;
	return { items, changed: changed.length, problems, pairs };
}

/** The batch of an editor, checked. */
export function plan(app: App, state: EditorState) {
	const entries = state.field(batchField, false) ?? [];
	const res = planItems(
		app,
		entries.map((e) => ({ original: e.original, name: state.sliceDoc(e.nameFrom, e.nameTo), targetPath: e.targetPath }))
	);
	return { ...res, entries };
}

export function hasBatchChanges(state: EditorState): boolean {
	return (state.field(batchField, false) ?? []).some((e) => state.sliceDoc(e.nameFrom, e.nameTo) !== e.original);
}

/** Puts the original names back and forgets the batch. */
export function discardBatch(view: EditorView) {
	const st = view.state;
	const edits = (st.field(batchField, false) ?? [])
		.filter((e) => st.sliceDoc(e.nameFrom, e.nameTo) !== e.original)
		.map((e) => ({ from: e.nameFrom, to: e.nameTo, insert: e.original }));
	replaceRanges(view, edits);
	view.dispatch({ effects: clearBatch.of(null), annotations: ours.of(true) });
	// Save now: in Reading view the editor isn't autosaved, and going back to editing would
	// reload the edited names from disk.
	const md = st.field(editorInfoField, false);
	if (edits.length && md instanceof MarkdownView) void md.save();
}

/** Renames every file of the batch, or nothing when any edit has a problem. */
export async function commitBatch(app: App, view: EditorView): Promise<boolean> {
	const p = plan(app, view.state);
	dlog("batch.commit", { changed: p.changed, problems: p.problems, pairs: p.pairs });
	if (p.problems) {
		new Notice(`${p.problems} problem${p.problems > 1 ? "s" : ""} in the batch; nothing was renamed. Hover over the red links for details.`);
		return false;
	}
	if (!p.changed) {
		view.dispatch({ effects: clearBatch.of(null), annotations: ours.of(true) });
		return true;
	}
	// Put the old names back so the editor matches what Obsidian's link updater expects.
	discardBatch(view);
	const done = await applyRenames(app, view, p.pairs);
	if (!done) return false;
	view.dispatch({
		effects: renameEffect.of(done),
		annotations: [ours.of(true), Transaction.userEvent.of("wrm.rename")],
	});
	new Notice(`Renamed ${done.length} file${done.length > 1 ? "s" : ""}.`);
	return true;
}

/** A batch left behind by an editor that closed or switched to another note. */
export interface OrphanBatch {
	sourcePath: string;
	edits: { nameFrom: number; nameTo: number; original: string; name: string; targetPath: string }[];
}

/** Applies or discards an orphaned batch on disk (there is no editor to undo in). */
export async function resolveOrphan(app: App, orphan: OrphanBatch, commit: boolean): Promise<boolean> {
	const file = app.vault.getAbstractFileByPath(orphan.sourcePath);
	if (commit) {
		const p = planItems(app, orphan.edits);
		if (p.problems) {
			const first = p.items.find((i) => i.status === "error");
			new Notice(`Batch not committed (${first?.original} → ${first?.name}: ${first?.message}). The edited links were reset.`);
			commit = false;
		} else {
			if (file instanceof TFile) await resetOnDisk(app, file, orphan);
			const done = await applyRenames(app, null, p.pairs);
			if (done) new Notice(`Renamed ${done.length} file${done.length > 1 ? "s" : ""}.`);
			return !!done;
		}
	}
	if (file instanceof TFile) await resetOnDisk(app, file, orphan);
	return true;
}

/** Puts an orphaned batch's original names back in an editor that still shows the note. */
export function resetInView(view: EditorView, orphan: OrphanBatch): boolean {
	if (sourcePath(view.state) !== orphan.sourcePath) return false;
	const edits = orphan.edits
		.filter((e) => view.state.sliceDoc(e.nameFrom, e.nameTo) === e.name)
		.map((e) => ({ from: e.nameFrom, to: e.nameTo, insert: e.original }));
	view.dispatch({ changes: edits });
	const md = view.state.field(editorInfoField, false);
	if (md instanceof MarkdownView) void md.save();
	return true;
}

async function resetOnDisk(app: App, file: TFile, orphan: OrphanBatch) {
	await app.vault.process(file, (text) =>
		patchText(
			text,
			orphan.edits.map((e) => ({ from: e.nameFrom, to: e.nameTo, expect: e.name, insert: e.original }))
		)
	);
}

export function batchExtension(app: App, onOrphan: (orphan: OrphanBatch, view: EditorView) => void): Extension {
	/** Tracks edited link names; their typing stays out of history (the commit is the undo step). */
	const filter = EditorState.transactionFilter.of((tr) => {
		const st = tr.startState;
		if (!tr.docChanged || tr.annotation(ours)) return tr;
		if (st.field(renameModeField, false) !== "batch") return tr;
		if (!tr.isUserEvent("input") && !tr.isUserEvent("delete")) return tr;
		const ranges = changedRanges(tr);
		for (const e of st.field(batchField, false) ?? []) {
			const link = linkOverlapping(st.doc, e.nameFrom, e.nameTo);
			if (link && ranges.every(([a, b]) => a >= link.from && b <= link.to)) {
				return [tr, { annotations: noHistory }];
			}
		}
		const hit = editedLink(app, st, tr);
		if (!hit) return tr;
		const entry: Entry = {
			nameFrom: hit.link.nameFrom,
			nameTo: hit.link.nameTo,
			original: st.sliceDoc(hit.link.nameFrom, hit.link.nameTo),
			targetPath: hit.target.path,
		};
		return [tr, { annotations: noHistory, effects: addEntry.of(entry) }];
	});

	/** Tints edited links (red when they have a problem), and notices an editor going away. */
	const view = ViewPlugin.fromClass(
		class {
			decorations: DecorationSet = Decoration.none;
			last: OrphanBatch | null = null;
			constructor(readonly view: EditorView) {
				this.build(view.state);
			}
			update(u: ViewUpdate) {
				const changed =
					u.docChanged ||
					u.startState.field(batchField, false) !== u.state.field(batchField, false) ||
					u.startState.field(renameModeField, false) !== u.state.field(renameModeField, false);
				if (!changed) return;
				this.build(u.state);
				if (u.docChanged && (u.state.field(batchField, false) ?? []).length) setTimeout(() => closeSuggest(app), 0);
			}
			build(state: EditorState) {
				const p = plan(app, state);
				const b = new RangeSetBuilder<Decoration>();
				const marks = p.entries
					.map((e, i) => ({ e, item: p.items[i] }))
					.filter((x) => x.item?.status && x.e.nameTo > x.e.nameFrom)
					.sort((a, b) => a.e.nameFrom - b.e.nameFrom);
				for (const { e, item } of marks) {
					if (!item) continue;
					const title = `${item.original} → ${item.name}${item.message ? `: ${item.message}` : ""}`;
					const cls = item.status === "error" ? "wrm-batch-error" : "wrm-batch-changed";
					// Tint the whole link: Live Preview hides the name of an aliased link.
					const link = linkOverlapping(state.doc, e.nameFrom, e.nameTo);
					b.add(link?.from ?? e.nameFrom, link?.to ?? e.nameTo, Decoration.mark({ class: cls, attributes: { title } }));
				}
				this.decorations = b.finish();
				const src = sourcePath(state);
				this.last = hasBatchChanges(state)
					? {
							sourcePath: src,
							edits: p.entries
								.map((e) => ({ ...e, name: state.sliceDoc(e.nameFrom, e.nameTo) }))
								.filter((e) => e.name !== e.original),
					  }
					: null;
			}
			destroy() {
				// The tab closed or now shows another note: the editor's state is gone.
				const orphan = this.last;
				if (!orphan) return;
				const v = this.view;
				setTimeout(() => {
					// Still there with the same batch (e.g. the editor was only reconfigured)?
					if (sourcePath(v.state) === orphan.sourcePath && hasBatchChanges(v.state)) return;
					onOrphan(orphan, v);
				}, 0);
			}
		},
		{ decorations: (v) => v.decorations }
	);

	return [batchField, filter, view];
}

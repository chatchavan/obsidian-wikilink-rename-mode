import {
	Annotation,
	EditorState,
	Extension,
	StateEffect,
	StateField,
	Transaction,
} from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { App, MarkdownView, Notice, TFile, editorInfoField } from "obsidian";
import { INVALID_NAME_RE, linksOnLine } from "./links";
import { dlog } from "./debug";

/** Marks transactions made by this plugin. */
export const ours = Annotation.define<boolean>();
export const noHistory = Transaction.addToHistory.of(false);

/** One file rename, as vault paths. */
export interface RenamePair {
	from: string;
	to: string;
}

/**
 * Renames applied from an editor, recorded in its undo history (see undo.ts). One effect per
 * commit: one pair in live mode, several in batch mode.
 */
export const renameEffect = StateEffect.define<RenamePair[]>();

/** True while this editor waits for Obsidian to rewrite its links after a rename. */
const setInFlight = StateEffect.define<boolean>();
const inFlightField = StateField.define<boolean>({
	create: () => false,
	update(value, tr) {
		for (const e of tr.effects) if (e.is(setInFlight)) value = e.value;
		return value;
	},
});

/** Obsidian's rewrite of an open editor arrives as a `set` transaction; keep it out of history. */
const inFlightFilter = EditorState.transactionFilter.of((tr) => {
	if (tr.docChanged && !tr.annotation(ours) && tr.startState.field(inFlightField, false) && tr.isUserEvent("set")) {
		return [tr, { annotations: noHistory }];
	}
	return tr;
});

export const executorExtension: Extension = [inFlightField, inFlightFilter];

export function sourcePath(state: EditorState): string {
	return state.field(editorInfoField, false)?.file?.path ?? "";
}

/** Why `name` can't be a file name, or null when it can. */
export function nameProblem(name: string): string | null {
	if (!name.trim() || name !== name.trim()) return "the name is empty or has leading/trailing spaces";
	if (INVALID_NAME_RE.test(name)) return `"${name}" contains a character not allowed in file names`;
	return null;
}

/** `file` renamed to `name`, same folder and extension. */
export function pathWithName(file: TFile, name: string): string {
	const dir = file.parent && !file.parent.isRoot() ? file.parent.path + "/" : "";
	return `${dir}${name}.${file.extension}`;
}

/** The file or folder at `path`, ignoring case (macOS file systems are case-insensitive). */
export function occupant(app: App, path: string) {
	const exact = app.vault.getAbstractFileByPath(path);
	if (exact) return exact;
	const lower = path.toLowerCase();
	return app.vault.getAllLoadedFiles().find((f) => f.path.toLowerCase() === lower) ?? null;
}

/** Puts `text` at each range (current document coordinates), with no history. */
export function replaceRanges(view: EditorView, edits: { from: number; to: number; insert: string }[]) {
	if (!edits.length) return;
	view.dispatch({ changes: edits, annotations: [ours.of(true), noHistory] });
}

/**
 * Renames several files at once, in an order that works for chains and swaps.
 *
 * Obsidian's link updater edits notes using the metadata cache's positions and reloads an open
 * editor only when it has no unsaved changes. With an editor: save first, wait until the cache
 * matches it, make sure the index lists its links, rename, then check the editor picked up the
 * new disk content (and fix it here otherwise). Returns the pairs renamed, or null on failure.
 */
export async function applyRenames(
	app: App,
	view: EditorView | null,
	pairs: RenamePair[]
): Promise<RenameResult | null> {
	const items: { file: TFile; to: string; oldBase: string; from: string }[] = [];
	for (const p of pairs) {
		const file = app.vault.getAbstractFileByPath(p.from);
		if (!(file instanceof TFile)) {
			new Notice(`Rename failed: "${p.from}" no longer exists.`);
			return null;
		}
		items.push({ file, to: p.to, oldBase: file.basename, from: p.from });
	}
	const moving = new Set(items.map((i) => i.file));
	for (const i of items) {
		const occ = occupant(app, i.to);
		if (occ && !moving.has(occ as TFile)) {
			new Notice(`Rename failed: "${i.to}" already exists.`);
			return null;
		}
	}

	const md = view?.state.field(editorInfoField, false);
	const own = md instanceof MarkdownView ? md.file : null;
	view?.dispatch({ effects: setInFlight.of(true), annotations: ours.of(true) });
	try {
		if (view && md instanceof MarkdownView && own) {
			await md.save();
			const synced = await until(() => cacheMatches(app, own, view.state.doc.toString()), 2000);
			// The updater only rewrites notes the index lists as linking to a file. Link resolution
			// is queued, so a link that pointed nowhere shortly before can still be unresolved.
			let indexed = items.every((i) => linksTo(app, own, i.file));
			if (!indexed) {
				// eslint-disable-next-line @typescript-eslint/no-explicit-any
				(app.metadataCache as any).resolveLinks?.(own.path);
				indexed = await until(() => items.every((i) => linksTo(app, own, i.file)), 1000);
			}
			dlog("rename.pre", { synced, indexed });
		}

		// Rename whatever has a free destination; break cycles through a temporary name.
		// Obsidian's own "Updated N links" notices are folded into the caller's single notice;
		// links touched by a temporary rename are counted once, at the final rename.
		let links: number | null = null;
		const step = async (file: TFile, to: string, counted: boolean) => {
			const stop = captureNotices();
			try {
				await app.fileManager.renameFile(file, to);
			} finally {
				const n = sumOf(await stop(), /(\d+)\s+links?\b/i);
				if (counted && n !== null) links = (links ?? 0) + n;
			}
		};
		const todo = [...items];
		while (todo.length) {
			const idx = todo.findIndex((i) => {
				const occ = occupant(app, i.to);
				return !occ || occ === i.file;
			});
			if (idx >= 0) {
				const [i] = todo.splice(idx, 1);
				if (i && i.file.path !== i.to) await step(i.file, i.to, true);
				continue;
			}
			const first = todo[0];
			if (!first) break;
			const tmp = pathWithName(first.file, `${first.file.basename}.wrm-${Date.now()}`);
			dlog("rename.tmp", { from: first.file.path, tmp });
			await step(first.file, tmp, false);
		}

		if (view && own) {
			let disk = "";
			const caughtUp = await until(async () => {
				disk = await app.vault.read(own);
				return disk === view.state.doc.toString();
			}, 1500);
			dlog("rename.post", { caughtUp });
			if (!caughtUp) applyText(view, disk);
			let fixed = 0;
			for (const i of items) fixed += fixupLinks(app, view, own.path, i.oldBase, i.file);
			if (fixed) {
				dlog("rename.fixup", { fixed });
				if (md instanceof MarkdownView) await md.save();
			}
		}
		return { pairs: items.map((i) => ({ from: i.from, to: i.file.path })), links };
	} catch (e) {
		new Notice(`Rename failed: ${e instanceof Error ? e.message : String(e)}`);
		return null;
	} finally {
		view?.dispatch({ effects: setInFlight.of(false), annotations: ours.of(true) });
	}
}

export interface RenameResult {
	pairs: RenamePair[];
	/** Links Obsidian reported updating (null when its notices couldn't be read). */
	links: number | null;
}

/** One notice text for a finished rename (or batch). */
export function summary(res: RenameResult, verb = "Renamed"): string {
	const base = (p: string) => p.split("/").pop()?.replace(/\.[^.]+$/, "") ?? p;
	const first = res.pairs[0];
	let text =
		res.pairs.length === 1 && first
			? `${verb} "${base(first.from)}" → "${base(first.to)}"`
			: `${verb} ${res.pairs.length} files`;
	if (res.links !== null) text += ` · updated ${res.links} link${res.links === 1 ? "" : "s"}`;
	return text;
}

/**
 * Hides every notice that appears until the returned function is called, and returns their
 * texts. Obsidian shows "Updated N links in M files." after each rename; the plugin shows one
 * notice of its own instead.
 */
function captureNotices(): () => Promise<string[]> {
	const texts: string[] = [];
	const grab = (n: Node) => {
		if (!(n instanceof HTMLElement)) return;
		const notices = n.matches(".notice") ? [n] : Array.from(n.querySelectorAll<HTMLElement>(".notice"));
		for (const el of notices) {
			// Obsidian's link-update notices always carry counts; leave anything else alone.
			const text = el.textContent ?? "";
			if (!/\d/.test(text)) continue;
			texts.push(text);
			el.remove();
		}
	};
	const obs = new MutationObserver((records) => records.forEach((r) => r.addedNodes.forEach(grab)));
	obs.observe(document.body, { childList: true, subtree: true });
	return async () => {
		await sleep(30);
		obs.takeRecords().forEach((r) => r.addedNodes.forEach(grab));
		obs.disconnect();
		dlog("notices", { texts });
		return texts;
	};
}

function sumOf(texts: string[], re: RegExp): number | null {
	let sum: number | null = null;
	for (const t of texts) {
		const m = t.match(re);
		if (m?.[1]) sum = (sum ?? 0) + Number(m[1]);
	}
	return sum;
}

/** True when the index lists `source` as linking to `target`. */
function linksTo(app: App, source: TFile, target: TFile): boolean {
	return !!app.metadataCache.resolvedLinks[source.path]?.[target.path];
}

/**
 * Fallback for links Obsidian's updater missed: every link in the editor whose file name is
 * `oldBase`, that no longer resolves, and that resolves to `file` with the new name, gets the
 * new name. Returns how many were changed.
 */
function fixupLinks(app: App, view: EditorView, source: string, oldBase: string, file: TFile): number {
	const doc = view.state.doc;
	const changes: { from: number; to: number; insert: string }[] = [];
	if (oldBase === file.basename) return 0;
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
	replaceRanges(view, changes);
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
	replaceRanges(view, [{ from: a, to: cur.length - b, insert: text.slice(a, text.length - b) }]);
}

/** Puts `insert` at each range of `text`, checking each range still holds `expect`. */
export function patchText(text: string, edits: { from: number; to: number; expect: string; insert: string }[]) {
	let out = text;
	for (const e of [...edits].sort((a, b) => b.from - a.from)) {
		if (out.slice(e.from, e.to) !== e.expect) continue;
		out = out.slice(0, e.from) + e.insert + out.slice(e.to);
	}
	return out;
}

export async function until(test: () => boolean | Promise<boolean>, timeout: number): Promise<boolean> {
	const end = Date.now() + timeout;
	for (;;) {
		if (await test()) return true;
		if (Date.now() > end) return false;
		await sleep(30);
	}
}

function sleep(ms: number) {
	return new Promise((r) => window.setTimeout(r, ms));
}

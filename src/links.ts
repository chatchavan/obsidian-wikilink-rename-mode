import { EditorState, Text } from "@codemirror/state";

/** A wikilink or embed in the document, with the range of its file-name part. */
export interface WikiLink {
	/** Range of the whole link, `[[` to `]]` inclusive. */
	from: number;
	to: number;
	/** Link path as written, e.g. `Sub/Note` or `image.png` (no `#heading` or `|alias`). */
	linkpath: string;
	/** Document range of the editable file name: no folder part and no extension. */
	nameFrom: number;
	nameTo: number;
}

const LINK_RE = /\[\[([^\[\]\n]*?)\]\]/g;
const EXT_RE = /\.[A-Za-z0-9]{1,8}$/;

/** All wikilinks on the line that contains `pos`. */
export function linksOnLine(doc: Text, pos: number): WikiLink[] {
	const line = doc.lineAt(Math.min(Math.max(pos, 0), doc.length));
	const out: WikiLink[] = [];
	for (const m of line.text.matchAll(LINK_RE)) {
		const inner = m[1] ?? "";
		const from = line.from + (m.index ?? 0);
		const innerFrom = from + 2;
		const cut = inner.search(/[#|]/);
		const pathLen = cut === -1 ? inner.length : cut;
		const linkpath = inner.slice(0, pathLen);
		const slash = linkpath.lastIndexOf("/");
		const ext = linkpath.match(EXT_RE);
		const nameFrom = innerFrom + slash + 1;
		const nameTo = innerFrom + pathLen - (ext ? ext[0].length : 0);
		if (nameTo < nameFrom) continue;
		out.push({ from, to: from + m[0].length, linkpath, nameFrom, nameTo });
	}
	return out;
}

/** The link whose file-name range contains [from, to] (edges count as inside). */
export function linkAround(state: EditorState, from: number, to: number): WikiLink | null {
	if (state.doc.lineAt(from).number !== state.doc.lineAt(to).number) return null;
	return linksOnLine(state.doc, from).find((l) => from >= l.nameFrom && to <= l.nameTo) ?? null;
}

/** The link on that line that overlaps [from, to], if any. */
export function linkOverlapping(doc: Text, from: number, to: number): WikiLink | null {
	return linksOnLine(doc, from).find((l) => l.from <= to && l.to >= from) ?? null;
}

/** Characters Obsidian does not allow in file names (plus ones that break links). */
export const INVALID_NAME_RE = /[\\/:#^\[\]|*"<>?]/;

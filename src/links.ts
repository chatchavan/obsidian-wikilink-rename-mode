import { EditorState } from "@codemirror/state";

/** A wikilink or embed in the document, with the range of its file-name part. */
export interface WikiLink {
	/** Link path as written, e.g. `Sub/Note` or `image.png` (no `#heading` or `|alias`). */
	linkpath: string;
	/** Document range of the editable file name: no folder part and no extension. */
	nameFrom: number;
	nameTo: number;
}

const LINK_RE = /\[\[([^\[\]\n]*?)\]\]/g;
const EXT_RE = /\.[A-Za-z0-9]{1,8}$/;

/** All wikilinks on the line that contains `pos`. */
export function linksOnLine(state: EditorState, pos: number): WikiLink[] {
	const line = state.doc.lineAt(pos);
	const out: WikiLink[] = [];
	for (const m of line.text.matchAll(LINK_RE)) {
		const inner = m[1] ?? "";
		const innerFrom = line.from + (m.index ?? 0) + 2;
		const pathLen = inner.search(/[#|]/) === -1 ? inner.length : inner.search(/[#|]/);
		const linkpath = inner.slice(0, pathLen);
		if (!linkpath.trim()) continue;
		const slash = linkpath.lastIndexOf("/");
		const ext = linkpath.match(EXT_RE);
		const nameFrom = innerFrom + slash + 1;
		const nameTo = innerFrom + pathLen - (ext ? ext[0].length : 0);
		if (nameTo <= nameFrom) continue;
		out.push({ linkpath, nameFrom, nameTo });
	}
	return out;
}

/** The link whose file-name range contains [from, to] (edges count as inside). */
export function linkAround(state: EditorState, from: number, to: number): WikiLink | null {
	if (state.doc.lineAt(from).number !== state.doc.lineAt(to).number) return null;
	return linksOnLine(state, from).find((l) => from >= l.nameFrom && to <= l.nameTo) ?? null;
}

/** Characters Obsidian does not allow in file names (plus ones that break links). */
export const INVALID_NAME_RE = /[\\/:#^\[\]|*"<>?]/;

import { Extension } from "@codemirror/state";
import { EditorView, ViewPlugin, ViewUpdate } from "@codemirror/view";
import { App, Modal } from "obsidian";
import { Mode, modeOf, renameModeField } from "./mode";
import { batchField, plan } from "./batch";

export interface LabelActions {
	commit(view: EditorView): void;
	discard(view: EditorView): void;
}

/** The persistent red label at the bottom-left of the editor; in batch mode, with buttons. */
export function labelExtension(app: App, actions: LabelActions): Extension {
	return ViewPlugin.fromClass(
		class {
			el: HTMLElement | null = null;
			mode: Mode = "off";
			constructor(readonly view: EditorView) {
				this.sync();
			}
			update(u: ViewUpdate) {
				if (
					u.docChanged ||
					u.startState.field(renameModeField, false) !== u.state.field(renameModeField, false) ||
					u.startState.field(batchField, false) !== u.state.field(batchField, false)
				)
					this.sync();
			}
			sync() {
				const mode = modeOf(this.view);
				if (mode !== this.mode) {
					this.el?.remove();
					this.el = null;
					this.mode = mode;
					if (mode === "off") return;
					this.el = this.view.dom.createDiv({ cls: "wrm-label" });
					// Keep clicks on the label from moving the editor's cursor.
					this.el.addEventListener("mousedown", (e) => e.preventDefault());
					this.el.createSpan({ cls: "wrm-label-text" });
					if (mode === "batch") {
						const commit = this.el.createEl("button", { cls: "wrm-btn wrm-commit", text: "Commit" });
						commit.addEventListener("click", () => actions.commit(this.view));
						const discard = this.el.createEl("button", { cls: "wrm-btn wrm-discard", text: "Discard" });
						discard.addEventListener("click", () => actions.discard(this.view));
					}
				}
				if (!this.el) return;
				const text = this.el.querySelector(".wrm-label-text");
				if (!text) return;
				if (mode === "live") {
					text.textContent = "RENAME MODE (LIVE)";
					return;
				}
				const p = plan(app, this.view.state);
				let t = `RENAME MODE (BATCH) · ${p.changed} change${p.changed === 1 ? "" : "s"}`;
				if (p.problems) t += ` · ${p.problems} problem${p.problems === 1 ? "" : "s"}`;
				text.textContent = t;
				this.el.querySelector<HTMLButtonElement>(".wrm-commit")?.toggleAttribute("disabled", p.changed === 0);
				this.el.querySelector<HTMLButtonElement>(".wrm-discard")?.toggleAttribute("disabled", p.changed === 0);
			}
			destroy() {
				this.el?.remove();
			}
		}
	);
}

export type LeaveChoice = "commit" | "discard" | "cancel";

/** Asks what to do with uncommitted batch renames. */
export function askLeave(app: App, count: number, allowCancel: boolean): Promise<LeaveChoice> {
	return new Promise((resolve) => {
		let choice: LeaveChoice = allowCancel ? "cancel" : "discard";
		const m = new (class extends Modal {
			onOpen() {
				this.titleEl.setText("Uncommitted renames");
				this.contentEl.createEl("p", {
					text: `${count} link${count === 1 ? " was" : "s were"} renamed in batch mode but not committed.`,
				});
				const row = this.contentEl.createDiv({ cls: "modal-button-container" });
				const btn = (text: string, c: LeaveChoice, cta = false) => {
					const b = row.createEl("button", { text, cls: cta ? "mod-cta" : "" });
					b.addEventListener("click", () => {
						choice = c;
						this.close();
					});
				};
				btn("Commit", "commit", true);
				btn("Discard", "discard");
				if (allowCancel) btn("Cancel", "cancel");
			}
			onClose() {
				resolve(choice);
			}
		})(app);
		m.open();
	});
}

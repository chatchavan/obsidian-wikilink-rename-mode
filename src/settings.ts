import { App, Modal, Notice, Plugin, PluginSettingTab, Setting } from "obsidian";
import { debugLog } from "./debug";

export const ISSUES_URL = "https://github.com/chatchavan/obsidian-wikilink-rename-mode/issues";

export interface Settings {
	/** Record the debug log. */
	debugLog: boolean;
	/** Drop log entries older than this many days. */
	logRetentionDays: number;
}

export const DEFAULT_SETTINGS: Settings = {
	debugLog: true,
	logRetentionDays: 1,
};

interface Host extends Plugin {
	settings: Settings;
	saveSettings(): Promise<void>;
}

export class RenameModeSettingTab extends PluginSettingTab {
	constructor(app: App, private host: Host) {
		super(app, host);
	}

	display() {
		const { containerEl } = this;
		containerEl.empty();
		const s = this.host.settings;

		new Setting(containerEl).setName("Debug log").setHeading();

		new Setting(containerEl)
			.setName("Record debug log")
			.setDesc(
				"While a Rename mode is on, record editor changes, key presses and rename decisions. " +
					"The log is kept in the plugin folder and contains lines of your notes around edited links."
			)
			.addToggle((t) =>
				t.setValue(s.debugLog).onChange(async (v) => {
					s.debugLog = v;
					debugLog.enabled = v;
					await this.host.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName("Keep entries for")
			.setDesc("Older entries are deleted.")
			.addDropdown((d) =>
				d
					.addOptions({ "1": "1 day", "7": "7 days", "30": "30 days" })
					.setValue(String(s.logRetentionDays))
					.onChange(async (v) => {
						s.logRetentionDays = Number(v);
						debugLog.retentionDays = s.logRetentionDays;
						await debugLog.flush();
						await this.host.saveSettings();
						this.display();
					})
			);

		new Setting(containerEl)
			.setName("Show log")
			.setDesc(`${debugLog.entries.length} entries. Copy the log to attach it to a bug report.`)
			.addButton((b) => b.setButtonText("Show log").onClick(() => new LogModal(this.app, () => this.display()).open()))
			.addButton((b) =>
				b
					.setButtonText("Clear log")
					.setWarning()
					.onClick(async () => {
						await debugLog.clear();
						this.display();
					})
			);

		const report = new Setting(containerEl).setName("Report a bug");
		report.descEl.appendText("Open an issue on GitHub, describe what you did, and paste the copied log: ");
		report.descEl.createEl("a", { text: ISSUES_URL, href: ISSUES_URL });
		report.addButton((b) => b.setButtonText("Open GitHub Issues").onClick(() => window.open(`${ISSUES_URL}/new`)));
	}
}

/** Shows the debug log, with buttons to copy it and to open a GitHub issue. */
class LogModal extends Modal {
	constructor(app: App, private onDone: () => void) {
		super(app);
	}

	onOpen() {
		this.titleEl.setText("Debug log");
		const { contentEl } = this;
		contentEl.createEl("p", {
			text: "The log includes lines of your notes around edited links. Check it before posting it publicly.",
			cls: "wrm-log-warning",
		});
		const text = debugLog.format();
		const area = contentEl.createEl("textarea", { cls: "wrm-log-text" });
		area.value = text;
		area.readOnly = true;
		area.rows = 18;

		const row = contentEl.createDiv({ cls: "modal-button-container" });
		const copy = row.createEl("button", { text: "Copy to clipboard", cls: "mod-cta" });
		copy.addEventListener("click", async () => {
			await navigator.clipboard.writeText(text);
			new Notice("Debug log copied.");
		});
		const issue = row.createEl("button", { text: "Open GitHub Issues" });
		issue.addEventListener("click", () => window.open(`${ISSUES_URL}/new`));
		const close = row.createEl("button", { text: "Close" });
		close.addEventListener("click", () => this.close());
	}

	onClose() {
		this.contentEl.empty();
		this.onDone();
	}
}

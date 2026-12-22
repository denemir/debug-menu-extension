import * as vscode from 'vscode';
import { StoreState } from '../shared';
import { Browser } from './cdp';
import { formatPath, parsePath } from './definition';
import { pageCall, readStore, StoreReading } from './page';
import { Tab } from './tab';

const PINS = 'storePins';
const INTERVAL = 500;

export interface WatchTarget { browser: Browser; targetId: string; label: string }

/** Follows the Redux store of one page. Only the parts that are on screen are read, since a store can be very large. */
export class StoreWatch {
	private tab?: Tab;
	private timer?: NodeJS.Timeout;
	private visible = false;
	private reading?: Promise<void>;
	private open: string[] = [];
	private onlyChanges = false;
	private state: StoreState;

	constructor(private readonly memento: vscode.Memento, private readonly publish: (store: StoreState) => void) {
		this.state = { pins: memento.get<string[]>(PINS, []), tracked: [] };
	}

	private update(change: Partial<StoreState>) {
		this.state = { ...this.state, ...change };
		this.publish(this.state);
	}

	/** Starts following a page. The connection in `target` is closed when watching stops. */
	async start({ browser, targetId, label }: WatchTarget): Promise<void> {
		await this.stop();
		this.tab = await Tab.open(browser, targetId, new AbortController().signal);
		this.update({ page: label, note: 'Waiting for a store…' });
		await this.read(true);
		this.schedule();
	}

	async stop(note?: string): Promise<void> {
		clearTimeout(this.timer);
		const tab = this.tab;
		this.tab = undefined;
		this.update({ page: undefined, root: undefined, tracked: [], lastAction: undefined, note });
		await tab?.release();
		tab?.browser.disconnect();
	}

	/** Called by the sidebar, so the page is only asked while someone can see the result. */
	setVisible(visible: boolean) {
		this.visible = visible;
		this.schedule(0);
	}

	private schedule(delay = INTERVAL) {
		clearTimeout(this.timer);
		if (this.visible && this.tab) {
			this.timer = setTimeout(() => void this.read().finally(() => this.schedule()), delay);
		}
	}

	async setView(open: string[], onlyChanges: boolean): Promise<void> {
		this.open = open;
		this.onlyChanges = onlyChanges;
		await this.read(true);
	}

	/** Compares with the store as it is now from here on. */
	async reset(): Promise<void> {
		await this.read(true, true);
	}

	async pin(text: string): Promise<void> {
		const path = formatPath(parsePath(text));
		const pins = this.state.pins.includes(path) ? this.state.pins.filter(p => p !== path) : [...this.state.pins, path];
		await this.memento.update(PINS, pins);
		this.update({ pins });
		await this.read(true);
	}

	private async read(force = false, reset = false): Promise<void> {
		await this.reading;
		this.reading = this.readNow(force, reset);
		await this.reading;
	}

	private async readNow(force: boolean, reset: boolean) {
		const { tab } = this;
		if (!tab) {
			return;
		}
		try {
			const request = { pins: this.state.pins.map(parsePath), open: this.open, onlyChanges: this.onlyChanges, force: force || !this.state.root, reset };
			const reading = await tab.evaluate<StoreReading>(pageCall(readStore, request));
			if (this.tab !== tab) {
				return;
			}
			if (reading.status === 'none') {
				if (this.state.root || !this.state.note) {
					this.update({ root: undefined, tracked: [], note: 'Waiting for a store…' });
				}
			} else if (reading.status === 'new') {
				this.update({ root: reading.root, tracked: reading.pins, lastAction: reading.lastAction, note: undefined });
			}
		} catch {
			// The page is being replaced, or it is gone
			if (this.tab === tab && (tab.isGone || !tab.browser.isOpen)) {
				await this.stop('The page was closed.');
			}
		}
	}
}

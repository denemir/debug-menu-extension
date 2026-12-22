import { State, ToHost } from '../shared';
import { browserTab } from './browserTab';
import { h, icon } from './dom';
import { debugTab } from './debugTab';
import { advancedOptions, basicOptions } from './options';
import { serversTab } from './serversTab';

declare function acquireVsCodeApi(): { postMessage(message: ToHost): void; getState(): UiState | undefined; setState(state: UiState): void };

export interface UiState { tab: string; search: string; collapsed: string[]; hiddenKinds: string[]; podSearch: string; onlyProblems: boolean; storeOpen: string[]; onlyStoreChanges: boolean }

const vscode = acquireVsCodeApi();
export const post = (message: ToHost) => vscode.postMessage(message);
export const ui: UiState = { tab: 'debug', search: '', collapsed: ['details'], hiddenKinds: [], podSearch: '', onlyProblems: false, storeOpen: ['all|'], onlyStoreChanges: false, ...vscode.getState() };
export function saveUi(change: Partial<UiState>) {
	Object.assign(ui, change);
	vscode.setState(ui);
}

export interface View { el: HTMLElement; update(state: State): void }

let state: State | undefined;
/** Redraws the views, for changes to `ui` that the host doesn't know about. */
export const refresh = () => state && root.update(state);

function sidebar(): View {
	const tabs = [
		{ id: 'debug', label: 'Debug', icon: 'debug-alt', view: debugTab() },
		{ id: 'servers', label: 'Servers', icon: 'server', view: serversTab() },
		{ id: 'browser', label: 'Browser', icon: 'globe', view: browserTab() },
		{ id: 'options', label: 'Options', icon: 'settings-gear', view: basicOptions() },
	];
	const buttons = tabs.map(tab => h('button', {
		role: 'tab', id: `tab-${tab.id}`, 'aria-controls': `page-${tab.id}`, onclick: () => select(tab.id),
	}, icon(tab.icon), h('span', {}, tab.label)));
	const pages = tabs.map(tab => h('section', { role: 'tabpanel', id: `page-${tab.id}`, 'aria-labelledby': `tab-${tab.id}` }, tab.view.el));

	function select(id: string) {
		saveUi({ tab: id });
		tabs.forEach((tab, i) => {
			buttons[i].setAttribute('aria-selected', String(tab.id === id));
			buttons[i].tabIndex = tab.id === id ? 0 : -1;
			pages[i].hidden = tab.id !== id;
		});
		post({ type: 'tab', tab: id });
	}
	const bar = h('div', {
		role: 'tablist', class: 'tabs', onkeydown: (e: KeyboardEvent) => {
			const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
			if (step) {
				const next = (tabs.findIndex(t => t.id === ui.tab) + step + tabs.length) % tabs.length;
				select(tabs[next].id);
				buttons[next].focus();
			}
		},
	}, buttons);
	select(tabs.some(t => t.id === ui.tab) ? ui.tab : 'debug');
	return { el: h('main', {}, bar, pages), update: next => tabs.forEach(tab => tab.view.update(next)) };
}

const root = document.body.dataset.view === 'panel' ? advancedOptions() : sidebar();
document.body.append(root.el);
window.addEventListener('message', (event: MessageEvent<Partial<State>>) => {
	state = { ...state, ...event.data } as State;
	if (state.options) {
		root.update(state);
	}
});
post({ type: 'ready' });

import { State, StoreNode } from '../shared';
import { h, icon, iconButton, region } from './dom';
import { post, refresh, saveUi, ui, View } from './main';

const SIGNS = { added: '+', removed: '−', changed: '~' };
const act = (what: 'watchStore' | 'stopStore' | 'resetStore' | 'trackPath') => () => post({ type: 'browser', do: what });

/** Shows the Redux store as a tree, with what changed marked like in Git. */
export function storeSection(): View {
	const el = h('div', {});
	const sendView = () => post({ type: 'storeView', open: ui.storeOpen, onlyChanges: ui.onlyStoreChanges });
	sendView();

	function toggle(id: string) {
		saveUi({ storeOpen: ui.storeOpen.includes(id) ? ui.storeOpen.filter(k => k !== id) : [...ui.storeOpen, id] });
		sendView();
		refresh();
	}

	function line(node: StoreNode, name: string, change: StoreNode['change'], value: string, pins: string[]) {
		const isPinned = pins.includes(node.path);
		const isOpen = ui.storeOpen.includes(node.id);
		const { added = 0, removed = 0, changed = 0 } = node.counts ?? {};
		const content = [
			h('span', { class: 'sign', role: 'img', 'aria-label': change ?? 'unchanged' }, change ? SIGNS[change] : ''),
			node.container ? icon(isOpen ? 'chevron-down' : 'chevron-right', 'small') : h('span', { class: 'leaf' }),
			h('span', { class: 'key' }, name), h('span', { class: 'value' }, value),
			change === 'changed' && node.container && h('span', { class: 'counts' },
				added > 0 && h('span', { class: 'added' }, `+${added}`), removed > 0 && h('span', { class: 'removed' }, `−${removed}`), changed > 0 && h('span', { class: 'changed' }, `~${changed}`),
				node.partial && h('span', { class: 'muted' }, 'or more')),
		];
		const title = `${node.path || 'store'}: ${value}`;
		return h('div', { class: `store-line ${change ?? ''}` },
			node.container
				? h('button', { class: 'store-text', title, 'aria-expanded': String(isOpen), 'data-key': node.id, onclick: () => toggle(node.id) }, content)
				: h('div', { class: 'store-text', title }, content),
			node.path !== '' && change !== 'removed' && iconButton(isPinned ? 'pinned' : 'pin', `${isPinned ? 'Stop tracking' : 'Track'} ${node.path}`,
				() => post({ type: 'storePin', path: node.path }), `${node.id}|pin`, isPinned ? 'pinned' : ''));
	}

	function draw(node: StoreNode, name: string, pins: string[]): HTMLElement {
		return h('li', {},
			// A changed value is shown like in a diff: the old line, then the new one
			node.change === 'changed' && node.before !== undefined
				? [line({ ...node, container: false }, name, 'removed', node.before, pins), line(node, name, 'added', node.value, pins)]
				: line(node, name, node.change, node.value, pins),
			node.children && h('ul', { class: 'store-children' }, node.children.map(child => draw(child, child.key, pins)),
				!!node.hidden && h('li', { class: 'muted store-more' }, `${node.hidden} more not shown`),
				!node.children.length && !node.hidden && h('li', { class: 'muted store-more' }, ui.onlyStoreChanges ? 'No changes' : 'Empty')));
	}

	return {
		el,
		update({ store }: State) {
			region(el, [store, ui.storeOpen, ui.onlyStoreChanges], () => [
				h('div', { class: 'toolbar pods-title' }, h('h2', {}, 'Store'),
					store.page && h('div', { class: 'row' },
						h('button', {
							class: 'chip', 'aria-pressed': String(ui.onlyStoreChanges), 'data-key': 'store-changes', onclick: () => {
								saveUi({ onlyStoreChanges: !ui.onlyStoreChanges });
								sendView();
								refresh();
							},
						}, 'Only changes'),
						iconButton('check-all', 'Mark all as seen, so that only later changes are shown', act('resetStore'), 'store-reset'),
						iconButton('add', 'Track a path…', act('trackPath'), 'store-track'),
						iconButton('debug-stop', 'Stop watching', act('stopStore'), 'store-stop', 'stop'))),
				!store.page ? h('div', { class: 'empty' },
					h('p', {}, store.note ? `${store.note} ` : '', 'See your app\'s Redux store live, and what changes in it.'),
					h('div', { class: 'buttons' }, h('button', { class: 'secondary', 'data-key': 'store-watch', onclick: act('watchStore') }, icon('eye'), 'Watch the store')))
					: h('div', { class: 'store' },
						h('p', { class: 'muted ellipsis', title: store.page }, store.page),
						store.lastAction && h('p', { class: 'muted ellipsis', title: store.lastAction }, `Last action: ${store.lastAction}`),
						store.note && h('p', { class: 'muted', role: 'status' }, store.note),
						store.tracked.length > 0 && h('h3', {}, 'Tracked'),
						store.tracked.length > 0 && h('ul', {}, store.tracked.map(node => draw(node, node.path, store.pins))),
						store.root && h('h3', {}, 'Whole store'),
						store.root && h('ul', {}, draw(store.root, 'store', store.pins))),
			]);
		},
	};
}

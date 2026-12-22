import { ServerView } from '../shared';
import { areaTag } from './debugTab';
import { h, icon, iconButton, region } from './dom';
import { nameForm } from './forms';
import { post, View } from './main';
import { podsSection } from './podsSection';

const STATUS: Record<ServerView['status'], string> = { unknown: 'Not checked', checking: 'Checking…', up: 'Up', error: 'Server error', down: 'Down' };

export function serversTab(): View {
	const header = h('div', { class: 'toolbar' });
	const list = h('div', {});
	const pods = podsSection();
	return {
		el: h('div', {}, header, list, h('details', { class: 'add' }, h('summary', {}, 'Add a server'), nameForm('server')), pods.el),
		update(state) {
			pods.update(state);
			const { servers } = state;
			const up = servers.filter(s => s.status === 'up').length;
			const busy = servers.some(s => s.status === 'checking' || s.status === 'unknown');
			region(header, [up, servers.length, busy], () => [servers.length > 0 && h('span', { class: 'muted', role: 'status' }, busy ? 'Checking…' : `${up} of ${servers.length} up`),
				servers.length > 0 && h('button', { class: 'secondary', 'data-key': 'check', onclick: () => post({ type: 'checkServers' }) }, icon('refresh'), 'Check all')]);
			region(list, servers, () => servers.length
				? [h('ul', {}, servers.map(drawServer))]
				: [h('p', { class: 'empty' }, 'No servers yet. Add the ones you want to keep an eye on, such as your dev server, API or database.')]);
		},
	};
}

function drawServer(server: ServerView) {
	return h('li', { class: 'server' },
		h('span', { class: `dot ${server.status}`, 'aria-hidden': 'true' }),
		h('div', { class: 'grow' },
			h('div', { class: 'line' }, h('span', { class: 'name' }, server.name), areaTag(server.area),
				!server.origin && h('span', { class: 'muted', title: 'Found in your project files' }, 'detected')),
			h('div', { class: 'muted ellipsis', title: server.url }, server.url),
			h('div', { class: server.status === 'down' || server.status === 'error' ? 'bad' : 'muted' }, [STATUS[server.status], server.info].filter(Boolean).join(' · '))),
		iconButton('refresh', `Check ${server.name}`, () => post({ type: 'checkServers', id: server.id }), `${server.id}|check`),
		server.web && iconButton('link-external', `Open ${server.name} in browser`, () => post({ type: 'openServer', id: server.id }), `${server.id}|open`),
		server.origin && server.origin !== 'preset' && iconButton('trash', `Remove ${server.name}`,
			() => post({ type: 'removeEntry', list: 'servers', key: server.name, origin: server.origin! }), `${server.id}|remove`));
}

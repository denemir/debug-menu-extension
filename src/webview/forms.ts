import { Area, PathList } from '../shared';
import { h } from './dom';
import { post } from './main';

const field = (label: string, input: HTMLElement) => h('label', { class: 'field' }, h('span', {}, label), input);

/** The form for adding a server or a shortcut. Using an existing name replaces that entry. */
export function nameForm(type: 'server' | 'shortcut'): HTMLFormElement {
	const isServer = type === 'server';
	const name = h('input', { type: 'text', required: true, placeholder: isServer ? 'API' : 'Reset database' });
	const target = h('input', { type: 'text', required: true, placeholder: isServer ? 'http://localhost:5000/health' : 'docker compose up -d db' });
	const cwd = h('input', { type: 'text', placeholder: 'Workspace folder' });
	const area = h('select', {}, h('option', { value: '' }, 'Any'), h('option', { value: 'frontend' }, 'Frontend'), h('option', { value: 'backend' }, 'Backend'));
	const form = h('form', {
		class: 'form', onsubmit: (e: Event) => {
			e.preventDefault();
			const common = { name: name.value, area: (area.value || undefined) as Area | undefined };
			post(isServer
				? { type: 'addServer', value: { ...common, url: target.value } }
				: { type: 'addShortcut', value: { ...common, command: target.value, cwd: cwd.value || undefined } });
			form.reset();
			name.focus();
		},
	},
	field('Name', name),
	field(isServer ? 'Address' : 'Command', target),
	!isServer && field('Run from', cwd),
	field('Used for', area),
	isServer && h('p', { class: 'help' }, 'A port number works too. Use tcp://localhost:5432 for databases and other services without a web address.'),
	h('button', { class: 'primary', type: 'submit' }, isServer ? 'Add server' : 'Add shortcut'));
	return form;
}

export function pathForm(list: PathList): HTMLFormElement {
	const input = h('input', {
		type: 'text', required: true, 'aria-label': list === 'aliasFiles' ? 'Alias file path' : 'Script folder or file path',
		placeholder: list === 'aliasFiles' ? '~/.bash_aliases' : '~/.../my-repo/scripts',
	});
	return h('form', {
		class: 'row', onsubmit: (e: Event) => {
			e.preventDefault();
			post({ type: 'addPath', list, value: input.value });
			input.value = '';
		},
	}, input, h('button', { class: 'secondary', type: 'submit' }, 'Add path'),
	h('button', { class: 'secondary', type: 'button', onclick: () => post({ type: 'browsePath', list }) }, 'Browse…'));
}

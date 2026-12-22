import { EnvironmentChoice, EnvironmentId, OptionsView, Origin, PathEntryView, PathList, ScalarInfo, Scalars, SCALARS, State, ToHost } from '../shared';
import { h, icon, iconButton, region } from './dom';
import { nameForm, pathForm } from './forms';
import { post, View } from './main';

type CommandId = Extract<ToHost, { type: 'command' }>['id'];
const ORIGINS: Record<Origin, string> = { user: 'User', workspace: 'Workspace', preset: 'Preset' };

const commandButton = (label: string, id: CommandId, style = 'secondary') =>
	h('button', { class: style, 'data-key': id, onclick: () => post({ type: 'command', id }) }, label);

const ENVIRONMENTS: [EnvironmentId, string][] = [['windows', 'Windows'], ['redhat', 'Red Hat, Fedora or CentOS'], ['linux', 'Other Linux'], ['macos', 'macOS']];

function drawEnvironment({ environment }: OptionsView) {
	const { choice, detected, detectedName, active } = environment;
	const choices: [EnvironmentChoice, string][] = [['auto', `Auto-detect (${detectedName})`], ...ENVIRONMENTS];
	const select = h('select', {
		'data-key': 'environment', 'aria-label': 'Environment', title: choices.find(([id]) => id === choice)?.[1],
		onchange: () => post({ type: 'setEnvironment', value: select.value as EnvironmentChoice }),
	}, choices.map(([id, label]) => h('option', { value: id, selected: id === choice }, label)));
	return [
		select,
		active !== detected && h('p', { class: 'problem' }, icon('warning'), `This looks like ${detectedName}. Scripts meant for another system are listed but may not run.`),
	];
}

/** The short version shown in the sidebar. */
export function basicOptions(): View {
	const environment = h('div', {});
	const presets = h('div', {});
	const aliases = h('div', {});
	const scripts = h('div', {});
	const scalars = h('div', {});
	return {
		el: h('div', { class: 'options' },
			h('button', { class: 'primary wide', onclick: () => post({ type: 'command', id: 'openOptions' }) }, icon('window'), 'Open advanced options'),
			h('h2', {}, 'Environment'), environment,
			h('h2', {}, 'Presets'), presets,
			listHeader('Alias files', 'aliasFiles'), aliases,
			listHeader('Script folders', 'scriptLocations'), scripts,
			h('h2', {}, 'Behavior'), scalars),
		update({ options }: State) {
			region(environment, options.environment, () => drawEnvironment(options));
			region(presets, options.presets, () => drawPresets(options));
			region(aliases, options.aliasFiles, () => drawPaths('aliasFiles', options.aliasFiles, false));
			region(scripts, options.scriptLocations, () => drawPaths('scriptLocations', options.scriptLocations, false));
			drawScalars(scalars, options, SCALARS.filter(s => s.basic));
		},
	};
}

/** The full-size window. */
export function advancedOptions(): View {
	const environment = h('div', {});
	const presets = h('div', {});
	const aliases = h('div', {});
	const scripts = h('div', {});
	const shortcuts = h('div', {});
	const servers = h('div', {});
	const clusters = h('div', {});
	const browser = h('div', {});
	const scalars = h('div', {});
	const section = (title: string, help: string, ...content: Node[]) => h('section', { class: 'card' }, h('h2', {}, title), h('p', { class: 'help' }, help), ...content);
	return {
		el: h('main', { class: 'advanced' },
			h('header', {}, h('h1', {}, 'Debug Menu Options'), commandButton('Open in VS Code settings', 'openSettings')),
			section('Environment', 'Decides which script types are listed and which alias files are suggested. This applies to this machine only and is not part of presets.', environment),
			section('Presets', 'A presets file holds the options on this page so a team or another machine can reuse them. A .debugmenu.json file in the workspace folder is picked up automatically. Your own settings win over it.', presets),
			section('Alias files', 'Files that define aliases: Bash, Zsh, PowerShell, or JSON with "name": "command" pairs.', aliases, pathForm('aliasFiles')),
			section('Script locations', 'Folders, or single files, with scripts to run.', scripts, pathForm('scriptLocations')),
			h('details', { class: 'card' }, h('summary', {}, 'Paths that work on every machine'),
				h('dl', { class: 'syntax' },
					h('dt', {}, h('code', {}, 'scripts')), h('dd', {}, 'Relative to the workspace folder.'),
					h('dt', {}, h('code', {}, '~/bin')), h('dd', {}, 'In your home folder.'),
					h('dt', {}, h('code', {}, '~/.../tools/deploy.sh')), h('dd', {}, 'Wherever tools/deploy.sh is in or around this workspace. "..." stands for any folders in between.'),
					h('dt', {}, h('code', {}, '${env:TOOLS}/run.ps1')), h('dd', {}, 'Uses an environment variable.')),
				h('p', { class: 'help' }, 'A full path from someone else\'s machine also works when it points into a repository with the same layout as this one.')),
			section('Shortcuts', 'Commands of your own that show up next to the scripts.', shortcuts, nameForm('shortcut')),
			section('Servers', 'Addresses to watch in the Servers tab.', servers, nameForm('server')),
			section('Servers with pods', 'Kubernetes servers to show in the Servers tab. The login stays in your kubeconfig file and is not copied into the settings.', clusters,
				h('div', {}, h('button', { class: 'primary', onclick: () => post({ type: 'addCluster' }) }, 'Connect to pods…'))),
			section('Browser shortcuts', 'Steps to carry out in the browser from the Browser tab.', browser,
				h('div', {}, h('button', { class: 'primary', onclick: () => post({ type: 'browser', do: 'create' }) }, 'Write a shortcut…'))),
			section('Behavior', 'Settings marked "Preset" come from the presets file until you change them here.', scalars)),
		update({ options }: State) {
			region(environment, options.environment, () => drawEnvironment(options));
			region(presets, options.presets, () => drawPresets(options));
			region(aliases, options.aliasFiles, () => drawPaths('aliasFiles', options.aliasFiles, true));
			region(scripts, options.scriptLocations, () => drawPaths('scriptLocations', options.scriptLocations, true));
			region(shortcuts, options.shortcuts, () => [h('ul', { class: 'entries' }, options.shortcuts.map(s => entry('shortcuts', s.name, s.origin, s.name, s.command)))]);
			region(servers, options.servers, () => [h('ul', { class: 'entries' }, options.servers.map(s => entry('servers', s.name, s.origin, s.name, s.url)))]);
			region(clusters, options.clusters, () => [h('ul', { class: 'entries' }, options.clusters.map(c => entry('clusters', c.name, c.origin, c.name, [c.context, c.namespace ?? 'all namespaces', c.kubeconfig].filter(Boolean).join(' / '))))]);
			region(browser, options.browserShortcuts, () => [h('ul', { class: 'entries' }, options.browserShortcuts.map(s => entry('browserShortcuts', s.name, s.origin, s.name, `${s.steps.length} steps${s.url ? ` at ${s.url}` : ''}`)))]);
			drawScalars(scalars, options, SCALARS);
		},
	};
}

function listHeader(title: string, list: PathList) {
	return h('div', { class: 'toolbar' }, h('h2', {}, title), iconButton('add', `Add to ${title.toLowerCase()}`, () => post({ type: 'browsePath', list })));
}

function drawPresets({ presets }: OptionsView) {
	const isLoaded = presets.path !== undefined;
	return [
		isLoaded
			? h('p', { class: 'line' }, icon('json'), h('strong', {}, presets.name ?? 'Presets file'), h('span', { class: 'muted ellipsis', title: presets.path }, presets.path!))
			: h('p', { class: 'muted' }, 'No presets file in use.'),
		...presets.problems.map(problem => h('p', { class: 'problem' }, icon('warning'), problem)),
		h('div', { class: 'buttons' },
			commandButton(isLoaded ? 'Change…' : 'Choose file…', 'selectPresets'),
			isLoaded ? commandButton('Edit', 'openPresets') : commandButton('Create from current options', 'createPresets'),
			presets.configured && commandButton('Stop using', 'clearPresets')),
	];
}

function entry(list: PathList | 'shortcuts' | 'servers' | 'clusters' | 'browserShortcuts', key: string, origin: Origin, title: string, detail: string, isBad = false) {
	return h('li', { class: 'entry' },
		h('div', { class: 'grow' }, h('div', { class: 'ellipsis', title }, title), h('div', { class: `ellipsis ${isBad ? 'bad' : 'muted'}`, title: detail }, detail)),
		h('span', { class: 'origin' }, ORIGINS[origin]),
		origin === 'preset'
			? h('span', { class: 'icon-button', title: 'Edit the presets file to change this' }, icon('lock'))
			: iconButton('trash', `Remove ${title}`, () => post({ type: 'removeEntry', list, key, origin }), `${list}|${key}`));
}

function drawPaths(list: PathList, entries: PathEntryView[], showResolved: boolean) {
	if (!entries.length) {
		return [h('p', { class: 'muted' }, 'None added.')];
	}
	return [h('ul', { class: 'entries' }, entries.map(e =>
		entry(list, e.value, e.origin, e.value, e.resolved ? (showResolved ? e.resolved : '') : 'Not found on this machine', !e.resolved)))];
}

function drawScalars(el: Element, options: OptionsView, infos: ScalarInfo[]) {
	region(el, [options.scalars, options.fromPreset], () => infos.map(info => {
		const value = options.scalars[info.key];
		const note = options.fromPreset.includes(info.key) && h('span', { class: 'origin' }, ORIGINS.preset);
		const control = scalarControl(info, value);
		const text = h('span', { class: 'grow' }, h('span', { class: 'line' }, info.label, note), h('span', { class: 'help' }, info.help));
		return h('label', { class: `scalar ${info.type}` }, ...info.type === 'bool' ? [control, text] : [text, control]);
	}));
}

function scalarControl(info: ScalarInfo, value: Scalars[keyof Scalars]): HTMLElement {
	const set = (next: unknown) => post({ type: 'setScalar', key: info.key, value: next });
	const common = { 'data-key': info.key };
	switch (info.type) {
		case 'bool': {
			const box = h('input', { ...common, type: 'checkbox', checked: value === true, onchange: () => set(box.checked) });
			return box;
		}
		case 'enum': {
			const select = h('select', { ...common, onchange: () => set(select.value) },
				(info.choices ?? []).map(([id, label]) => h('option', { value: id, selected: id === value }, label)));
			return select;
		}
		case 'number': {
			const input = h('input', { ...common, type: 'number', min: 0, value, onchange: () => input.value !== '' && set(Number(input.value)) });
			return input;
		}
		case 'list': {
			const input = h('input', { ...common, type: 'text', value: (value as string[]).join(', '), onchange: () => set(input.value.split(/[\s,]+/).filter(Boolean)) });
			return input;
		}
	}
}

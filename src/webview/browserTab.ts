import { BrowserArg, BrowserShortcutDef, BrowserStep, Origin, State } from '../shared';
import { describeStep } from '../browser/definition';
import { h, icon, iconButton, menuButton, region } from './dom';
import { post, refresh, View } from './main';
import { storeSection } from './storeSection';

type Shortcut = BrowserShortcutDef & { origin: Origin };
const act = (what: Extract<Parameters<typeof post>[0], { type: 'browser' }>['do']) => () => post({ type: 'browser', do: what });

/** Shortcuts that carry out steps in the browser. */
export function browserTab(): View {
	const recording = h('div', {});
	const list = h('div', {});
	const states = h('div', {});
	const store = storeSection();
	const open = new Set<string>();
	/** What was typed into argument fields, by shortcut and argument. Kept here because redrawing replaces the fields. */
	const typed = new Map<string, string>();
	const argKey = (shortcut: string, arg: string) => `${shortcut}|arg|${arg}`;

	function run({ name, args }: Shortcut) {
		const given = args.map(a => [a.name, typed.get(argKey(name, a.name)) ?? '']).filter(([, value]) => value !== '');
		post({ type: 'runBrowser', name, args: Object.fromEntries(given) });
	}

	function drawArg(shortcut: string, arg: BrowserArg, isRemembered: boolean) {
		const key = argKey(shortcut, arg.name);
		const value = typed.get(key) ?? '';
		const label = arg.label ?? arg.name;
		const keep = (e: Event) => typed.set(key, (e.target as HTMLInputElement | HTMLSelectElement).value);
		const usual = arg.options?.find(o => o.value === arg.default)?.label ?? arg.default;
		const empty = usual ?? (isRemembered && arg.secret ? 'Use the saved one' : 'Ask in the terminal');
		return h('label', { class: 'field' }, h('span', {}, label), arg.options
			? h('select', { 'data-key': key, onchange: keep }, h('option', { value: '' }, empty),
				arg.options.filter(o => o.value !== arg.default).map(o => h('option', { value: o.value, selected: o.value === value }, o.label)))
			: h('input', { 'data-key': key, type: arg.secret ? 'password' : 'text', placeholder: empty, autocomplete: 'off', value, oninput: keep }));
	}

	function drawSteps(steps: BrowserStep[], failed: number[] | undefined): HTMLElement {
		return h('ol', { class: 'steps' }, steps.map((step, i) => {
			const isFailed = failed?.[0] === i + 1;
			return h('li', { class: isFailed && failed.length === 1 ? 'bad' : '' }, describeStep(step),
				'ifShown' in step && drawSteps(step.steps, isFailed && failed.length > 1 ? failed.slice(1) : undefined));
		}));
	}

	function drawShortcut(shortcut: Shortcut, { browser, runs }: State) {
		const { name } = shortcut;
		const isOpen = open.has(name);
		const isRunning = runs[`browser:${name}`]?.state === 'running';
		const result = browser.results[name];
		const item = (what: 'edit' | 'devTools' | 'screenshot' | 'forget', label: string) =>
			h('button', { class: 'link', 'data-key': `${name}|${what}`, onclick: () => post({ type: 'browserItem', do: what, name }) }, label);
		return h('li', { class: `item ${isOpen ? 'open' : ''}` },
			h('div', { class: 'row' },
				h('button', {
					class: 'item-name', 'aria-expanded': String(isOpen), 'data-key': name, title: name, onclick: () => {
						if (!open.delete(name)) {
							open.add(name);
						}
						refresh();
					},
				},
				icon(shortcut.connect ? 'plug' : shortcut.show ? 'window' : 'eye-closed'),
				h('span', { class: 'name' }, name),
				h('span', { class: `detail ${!isRunning && result && !result.ok ? 'bad' : ''}` }, isRunning ? 'Running…' : result ? (result.ok ? result.text : 'Failed') : shortcut.url)),
				isRunning && h('span', { class: 'status' }, icon('loading', 'codicon-modifier-spin')),
				!isRunning && result && h('span', { class: `status ${result.ok ? 'ok' : 'bad'}` }, icon(result.ok ? 'check' : 'error')),
				isRunning ? iconButton('debug-stop', `Stop ${name}`, () => post({ type: 'stop', id: `browser:${name}` }), `${name}|run`, 'stop')
					: iconButton('play', `Run ${name}`, () => run(shortcut), `${name}|run`, 'run')),
			isOpen && h('div', { class: 'item-body' },
				!isRunning && result && !result.ok && h('div', { class: 'failure' },
					h('p', { class: 'bad' }, result.text),
					!!result.errors?.length && h('ul', { class: 'events', 'aria-label': 'Console errors' }, result.errors.map(e => h('li', {}, e))),
					h('div', { class: 'links' }, result.inspectable && item('devTools', 'Open dev tools'), result.screenshot && item('screenshot', 'Screenshot'))),
				shortcut.args.length > 0 && h('div', { class: 'form' }, shortcut.args.map(a => drawArg(name, a, browser.remembered.includes(name)))),
				h('p', { class: 'muted' }, shortcut.connect ? `In your own browser (port ${shortcut.connect})` : shortcut.show ? 'In a window that stays open' : 'In the background',
					shortcut.url && `, at ${shortcut.url}`),
				shortcut.commands.map(c => h('p', { class: 'muted' }, 'First runs ', h('code', {}, c.command))),
				drawSteps(shortcut.steps, isRunning || result?.ok ? undefined : result?.step),
				h('div', { class: 'links' }, item('edit', 'Edit'), browser.remembered.includes(name) && item('forget', 'Forget saved password'),
					shortcut.origin !== 'preset' && h('button', { class: 'link', 'data-key': `${name}|remove`, onclick: () => post({ type: 'removeEntry', list: 'browserShortcuts', key: name, origin: shortcut.origin }) }, 'Remove'))));
	}

	return {
		el: h('div', {},
			h('div', { class: 'toolbar' }, h('h2', {}, 'Browser shortcuts'), menuButton('add', 'Add or save', [
				{ label: 'Record a shortcut…', icon: 'record', run: act('record') },
				{ label: 'Write a shortcut…', icon: 'edit', run: act('create') },
				{ label: 'Save store state…', icon: 'save', run: act('saveState') },
			]).el),
			recording, list, states, store.el),
		update(state) {
			store.update(state);
			const { browser, options, runs } = state;
			region(recording, browser.recording, () => browser.recording ? [h('div', { class: 'recording' },
				h('p', { class: 'line', role: 'status' }, icon('record', 'bad'), h('strong', { class: 'name' }, `Recording ${browser.recording.name}`)),
				h('p', { class: 'muted' }, 'Do the steps in the browser window, then save.'),
				h('ol', { class: 'steps' }, browser.recording.steps.map(s => h('li', {}, s))),
				h('div', { class: 'buttons' },
					h('button', { class: 'primary', disabled: !browser.recording.steps.length, 'data-key': 'save-recording', onclick: act('saveRecording') }, 'Save'),
					h('button', { class: 'secondary', 'data-key': 'cancel-recording', onclick: act('cancelRecording') }, 'Cancel')))] : []);
			const ownRuns = Object.fromEntries(Object.entries(runs).filter(([id]) => id.startsWith('browser:')));
			region(list, [options.browserShortcuts, options.browserProblems, browser.results, browser.remembered, ownRuns, [...open]], () => [
				...options.browserProblems.map(({ name, problem }) => h('p', { class: 'problem' }, icon('warning'), h('span', {}, h('strong', {}, name), `: ${problem} `,
					h('button', { class: 'link', 'data-key': `${name}|fix`, onclick: () => post({ type: 'browserItem', do: 'edit', name }) }, 'Edit')))),
				options.browserShortcuts.length ? h('ul', {}, options.browserShortcuts.map(s => drawShortcut(s, state)))
					: h('div', { class: 'empty' },
						h('p', {}, 'Let the browser do the steps you repeat after every change: log in, click through, fill in a form. Do them once to record a shortcut.'),
						h('div', { class: 'buttons' }, h('button', { class: 'primary', disabled: !!browser.recording, onclick: act('record') }, icon('record'), 'Record a shortcut'))),
			]);
			region(states, browser.states, () => browser.states.length ? [
				h('div', { class: 'toolbar pods-title' }, h('h2', {}, 'Saved store states')),
				h('ul', {}, browser.states.map(name => h('li', { class: 'row state' }, icon('database'), h('span', { class: 'grow ellipsis', title: name }, name),
					iconButton('go-to-file', `Open ${name}`, () => post({ type: 'browserItem', do: 'openState', name }), `${name}|open-state`),
					iconButton('trash', `Delete ${name}`, () => post({ type: 'browserItem', do: 'deleteState', name }), `${name}|delete-state`)))),
			] : []);
		},
	};
}

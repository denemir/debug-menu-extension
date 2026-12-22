import { Area, AreaFilter, GroupView, ItemView, Kind, RunStatus, State } from '../shared';
import { h, icon, iconButton, menuButton, region } from './dom';
import { post, refresh, saveUi, ui, View } from './main';

const KINDS: Record<Kind, { letter: string; label: string; plural: string }> = {
	alias: { letter: 'A', label: 'Alias', plural: 'Aliases' },
	script: { letter: 'S', label: 'Script', plural: 'Scripts' },
	package: { letter: 'P', label: 'Package script', plural: 'Package scripts' },
	shortcut: { letter: 'C', label: 'Shortcut', plural: 'Shortcuts' },
};
const AREAS: Record<Area, string> = { frontend: 'Frontend', backend: 'Backend' };

const badge = (kind: Kind) => h('span', { class: `badge ${kind}`, title: KINDS[kind].label, role: 'img', 'aria-label': KINDS[kind].label }, KINDS[kind].letter);
export const areaTag = (area?: Area) => area && h('span', { class: `area ${area}` }, AREAS[area]);

function toggle(list: 'collapsed' | 'hiddenKinds', key: string) {
	saveUi({ [list]: ui[list].includes(key) ? ui[list].filter(k => k !== key) : [...ui[list], key] });
	refresh();
}

/** Both kinds of work are present, so telling them apart is useful. */
const isMixed = (state: State) => new Set(state.context.projects.map(p => p.area)).size > 1;

export function debugTab(): View {
	const context = h('div', { class: 'context' });
	const area = h('div', {});
	const actions = h('div', {});
	const kinds = h('div', {});
	const list = h('div', { class: 'groups' });
	const expandedItems = new Set<string>();
	const fullPaths = new Set<string>();
	const drafts = new Map<string, string>();
	/** The open alias form. Its text is kept here so that redrawing the list doesn't lose it. */
	let editing: { group: string; item?: ItemView; name: string; command: string } | undefined;
	let state: State;

	const search = h('input', {
		type: 'search', placeholder: 'Find a script or alias', 'aria-label': 'Find a script or alias', value: ui.search,
		oninput: () => {
			saveUi({ search: search.value });
			refresh();
		},
		onkeydown: (e: KeyboardEvent) => {
			const first = visibleGroups(state)[0]?.items[0];
			if (e.key === 'Enter' && search.value.trim() && first) {
				post({ type: 'run', id: first.id });
			}
		},
	});

	const add = menuButton('add', 'Add scripts or aliases', [
		{ label: 'Add script folder…', icon: 'folder', run: () => post({ type: 'browsePath', list: 'scriptLocations' }) },
		{ label: 'Add alias file…', icon: 'symbol-key', run: () => post({ type: 'browsePath', list: 'aliasFiles' }) },
	]);

	function visibleGroups(s: State): GroupView[] {
		const words = ui.search.toLowerCase().split(/\s+/).filter(Boolean);
		const filter: AreaFilter = isMixed(s) ? s.area : 'all';
		const matches = (item: ItemView) =>
			!ui.hiddenKinds.includes(item.kind)
			&& (filter === 'all' || !item.area || item.area === filter)
			&& words.every(w => `${item.name} ${item.detail}`.toLowerCase().includes(w));
		const all = new Map(s.groups.flatMap(g => g.items).map(item => [item.id, item]));
		const pinned = s.pins.map(id => all.get(id)).filter(item => item !== undefined);
		const groups: GroupView[] = [
			...pinned.length ? [{ id: 'pinned', kind: 'shortcut' as const, short: 'Pinned', full: '', items: pinned }] : [],
			...s.groups,
		];
		return groups
			.map(g => ({ ...g, items: g.items.filter(matches) }))
			.filter(g => g.items.length || g.id === editing?.group
				|| (!words.length && !ui.hiddenKinds.includes(g.kind) && (g.problem || isEmptyAliasFile(s, g))));
	}

	/** Still listed, so that a first alias can be added to it. */
	const isEmptyAliasFile = (s: State, group: GroupView) => group.kind === 'alias' && !s.groups.find(g => g.id === group.id)?.items.length;

	function editAlias(group: string, item?: ItemView) {
		editing = { group, item, name: item?.name ?? '', command: item?.detail ?? '' };
		refresh();
		list.querySelector<HTMLInputElement>('[data-key="alias-name"]')?.focus();
	}

	function closeForm() {
		editing = undefined;
		refresh();
	}

	function drawAliasForm(form: NonNullable<typeof editing>) {
		const text = (key: 'name' | 'command', label: string, placeholder: string) => {
			const input = h('input', { type: 'text', required: true, placeholder, value: form[key], spellcheck: 'false', 'data-key': `alias-${key}`, oninput: () => { form[key] = input.value; } });
			return h('label', { class: 'field' }, h('span', {}, label), input);
		};
		return h('form', {
			class: 'form alias-form',
			onsubmit: (e: Event) => {
				e.preventDefault();
				post({ type: 'saveAlias', group: form.group, id: form.item?.id, name: form.name, command: form.command });
			},
			onkeydown: (e: KeyboardEvent) => e.key === 'Escape' && closeForm(),
		},
		text('name', 'Name', 'gs'), text('command', 'Command', 'git status --short'),
		h('div', { class: 'buttons' },
			h('button', { class: 'primary', type: 'submit' }, !form.item ? 'Add alias' : state.options.scalars.confirmAliasEdits ? 'Save changes…' : 'Save changes'),
			h('button', { class: 'secondary', type: 'button', onclick: closeForm }, 'Cancel')));
	}

	function drawItem(item: ItemView, group: GroupView, s: State) {
		const key = `${group.id}|${item.id}`;
		const status = s.runs[item.id];
		const isOpen = expandedItems.has(key);
		const isPinned = s.pins.includes(item.id);
		const running = status?.state === 'running';
		const args = h('input', {
			type: 'text', placeholder: 'Arguments (optional)', 'aria-label': `Arguments for ${item.name}`, 'data-key': `${key}|args`, value: drafts.get(key) ?? '',
			oninput: () => drafts.set(key, args.value),
			onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && post({ type: 'run', id: item.id, args: args.value }),
		});
		return h('li', { class: `item ${isOpen ? 'open' : ''}` },
			h('div', { class: 'row' },
				h('button', {
					class: 'item-name', 'aria-expanded': String(isOpen), title: `${item.name}\n${item.detail}`, 'data-key': key,
					onclick: () => {
						if (!expandedItems.delete(key)) {
							expandedItems.add(key);
						}
						refresh();
					},
				}, badge(item.kind), h('span', { class: 'name' }, item.name), h('span', { class: 'detail' }, item.detail)),
				statusMark(status),
				running
					? iconButton('debug-stop', `Stop ${item.name}`, () => post({ type: 'stop', id: item.id }), `${key}|run`, 'stop')
					: iconButton('play', `Run ${item.name}`, () => post({ type: 'run', id: item.id }), `${key}|run`, 'run')),
			isOpen && h('div', { class: 'item-body' },
				h('code', {}, item.detail || item.name),
				h('div', { class: 'row' }, args,
					h('button', { class: 'primary', disabled: running, 'data-key': `${key}|go`, onclick: () => post({ type: 'run', id: item.id, args: args.value }) }, 'Run')),
				h('div', { class: 'links' },
					areaTag(item.area),
					h('button', { class: 'link', 'data-key': `${key}|pin`, onclick: () => post({ type: 'pin', id: item.id }) }, isPinned ? 'Unpin' : 'Pin to top'),
					item.editable && h('button', { class: 'link', 'data-key': `${key}|edit`, onclick: () => editAlias(s.groups.find(g => g.items.some(i => i.id === item.id))!.id, item) }, 'Edit'),
					item.openable && h('button', { class: 'link', onclick: () => post({ type: 'open', id: item.id }) }, 'Open source'))));
	}

	function drawGroup(group: GroupView, s: State) {
		const key = `group:${group.id}`;
		const isOpen = !ui.collapsed.includes(key) || ui.search.trim() !== '';
		const showFull = fullPaths.has(group.id);
		return h('section', { class: 'group' },
			h('div', { class: 'divider' },
				h('button', { class: 'group-name', 'aria-expanded': String(isOpen), 'data-key': key, title: group.full, onclick: () => toggle('collapsed', key) },
					icon(isOpen ? 'chevron-down' : 'chevron-right'),
					group.id === 'pinned' ? icon('pinned') : undefined,
					h('span', { class: 'name' }, group.short),
					h('span', { class: 'count' }, String(group.items.length))),
				group.kind === 'alias' && !group.problem && iconButton('add', `New alias in ${group.short}`, () => editAlias(group.id), `${key}|new`),
				group.full && group.full !== group.short && iconButton('ellipsis', showFull ? 'Hide full location' : 'Show full location', () => {
					if (!fullPaths.delete(group.id)) {
						fullPaths.add(group.id);
					}
					refresh();
				}, `${key}|full`)),
			showFull && h('div', { class: 'full-path' }, group.full),
			group.problem && h('p', { class: 'problem' }, icon('warning'), group.problem),
			editing?.group === group.id && !editing.item && drawAliasForm(editing),
			isOpen && !group.items.length && isEmptyAliasFile(s, group) && !group.problem && !editing && h('p', { class: 'full-path' }, 'No aliases in this file yet.'),
			isOpen && h('ul', {}, group.items.map(item =>
				editing?.item?.id === item.id && editing.group === group.id ? h('li', {}, drawAliasForm(editing)) : drawItem(item, group, s))));
	}

	function drawList(s: State) {
		if (!s.groups.length) {
			return [h('div', { class: 'empty' },
				h('p', {}, 'No scripts yet. Add a file with aliases or a folder of scripts to list them here.'),
				h('div', { class: 'buttons' },
					h('button', { class: 'primary', onclick: () => post({ type: 'browsePath', list: 'scriptLocations' }) }, 'Add script folder'),
					h('button', { class: 'secondary', onclick: () => post({ type: 'browsePath', list: 'aliasFiles' }) }, 'Add alias file')))];
		}
		const groups = visibleGroups(s);
		return groups.length ? groups.map(g => drawGroup(g, s)) : [h('p', { class: 'empty' }, 'Nothing matches the current filters.')];
	}

	return {
		el: h('div', {}, context, area, actions, h('div', { class: 'search' }, search, add.el), kinds, list),
		update(s) {
			if (state && s.aliasSaves !== state.aliasSaves) {
				editing = undefined;
			}
			state = s;
			add.el.hidden = !s.groups.length; // The empty list has its own buttons
			const detailsOpen = !ui.collapsed.includes('details');
			region(context, [s.context, detailsOpen], () => drawContext(s, detailsOpen));
			region(area, [isMixed(s), s.area], () => [isMixed(s) && areaFilter(s.area)]);
			const filter = isMixed(s) ? s.area : 'all';
			const shown = s.actions.filter(a => filter === 'all' || !a.area || a.area === filter);
			const runs = shown.map(a => s.runs[`action:${a.id}`]);
			region(actions, [shown, runs, isMixed(s)], () => [shown.length > 0 && h('div', { class: 'actions' }, shown.map((action, i) => {
				const running = runs[i]?.state === 'running';
				return h('button', {
					class: `chip ${isMixed(s) ? action.area ?? '' : ''}`, title: running ? `Stop: ${action.hint}` : action.hint, 'data-key': action.id,
					onclick: () => post(running ? { type: 'stop', id: `action:${action.id}` } : { type: 'action', id: action.id }),
				}, icon(running ? 'debug-stop' : action.icon), action.label, statusMark(runs[i]));
			}))]);
			const present = (Object.keys(KINDS) as Kind[]).filter(k => s.groups.some(g => g.kind === k));
			region(kinds, [present, ui.hiddenKinds], () => [present.length > 1 && h('div', { class: 'legend', role: 'group', 'aria-label': 'Show types' }, present.map(kind => {
				const isShown = !ui.hiddenKinds.includes(kind);
				return h('button', { 'aria-pressed': String(isShown), 'data-key': kind, title: `${isShown ? 'Hide' : 'Show'} ${KINDS[kind].plural.toLowerCase()}`, onclick: () => toggle('hiddenKinds', kind) },
					badge(kind), KINDS[kind].plural);
			}))]);
			region(list, [s.groups, s.pins, s.runs, s.area, isMixed(s), ui, [...expandedItems], [...fullPaths], editing && [editing.group, editing.item?.id]], () => drawList(s));
		},
	};
}

function statusMark(status?: RunStatus) {
	switch (status?.state) {
		case 'running': return h('span', { class: 'status', title: 'Running' }, icon('loading', 'codicon-modifier-spin'));
		case 'ok': return h('span', { class: 'status ok', title: 'Finished' }, icon('check'));
		case 'failed': return h('span', { class: 'status bad', title: status.exitCode === undefined ? 'Failed' : `Failed with exit code ${status.exitCode}` }, icon('error'));
		case 'stopped': return h('span', { class: 'status', title: 'Stopped' }, icon('circle-slash'));
		default: return undefined;
	}
}

function areaFilter(current: AreaFilter) {
	const choices: [AreaFilter, string][] = [['all', 'All'], ['frontend', 'Frontend'], ['backend', 'Backend']];
	return h('div', { class: 'segmented', role: 'group', 'aria-label': 'Show work for' }, choices.map(([id, label]) =>
		h('button', { 'aria-pressed': String(id === current), 'data-key': id, onclick: () => post({ type: 'area', area: id }) }, label)));
}

function drawContext(s: State, isOpen: boolean) {
	const { branch, file, projects, hasWorkspace } = s.context;
	if (!branch && !file && !projects.length) {
		return [h('p', { class: 'muted' }, hasWorkspace ? 'Not a Git repository.' : 'Open a folder to see branch and project details.')];
	}
	const detail = (label: string, value?: string | Node | false) => value ? [h('dt', {}, label), h('dd', {}, value)] : [];
	const changes = branch && [
		branch.conflicts && `${branch.conflicts} conflicted`, branch.staged && `${branch.staged} staged`,
		branch.changed && `${branch.changed} changed`, branch.untracked && `${branch.untracked} untracked`,
	].filter(Boolean).join(', ');
	const dirty = branch ? branch.conflicts + branch.staged + branch.changed + branch.untracked : 0;
	return [
		h('button', { class: 'summary', 'aria-expanded': String(isOpen), 'data-key': 'details', title: isOpen ? 'Hide details' : 'Show details', onclick: () => toggle('collapsed', 'details') },
			h('span', { class: 'lines' },
				branch && h('span', { class: 'line' },
					icon('git-branch'), h('strong', { class: 'name', title: branch.name }, branch.name),
					branch.operation && h('span', { class: 'warn' }, branch.operation),
					branch.ahead > 0 && h('span', { title: `${branch.ahead} to push` }, `↑${branch.ahead}`),
					branch.behind > 0 && h('span', { title: `${branch.behind} to pull` }, `↓${branch.behind}`),
					dirty > 0 && h('span', { class: 'muted', title: `Uncommitted: ${changes}` }, `±${dirty}`)),
				file && h('span', { class: 'line' },
					icon('file'), h('span', { class: 'name' }, file.name),
					areaTag(file.area),
					file.errors > 0 && h('span', { class: 'bad', title: `${file.errors} errors` }, icon('error'), String(file.errors)),
					file.warnings > 0 && h('span', { class: 'warn', title: `${file.warnings} warnings` }, icon('warning'), String(file.warnings)))),
			icon(isOpen ? 'chevron-up' : 'chevron-down')),
		isOpen && h('dl', {},
			branch && [
				...detail('Changes', changes || 'None'),
				...detail('Tracks', branch.upstream ?? 'No remote branch'),
				...detail('Last commit', branch.lastCommit),
			],
			file && [
				...detail('File', file.path),
				...detail('Size', `${file.lines} lines, ${file.size}, ${file.language}`),
				...detail('Project', file.project),
				...detail('Edits', file.changes),
				...detail('Changed by', file.lastCommit),
			],
			projects.length > 0 && detail('Workspace', h('span', {}, projects.slice(0, 6).map(p =>
				h('span', { class: 'project', title: p.path }, `${p.name}: ${p.tech}`))))),
		isOpen && branch && h('button', { class: 'link', onclick: () => post({ type: 'command', id: 'sourceControl' }) }, 'Open Source Control'),
	];
}

import { BrowserArg, BrowserCommand, BrowserShortcutDef, BrowserStep } from '../shared';

// Reads, fills in and describes browser shortcuts. Has no side effects.

type Raw = Record<string, unknown>;
const isObject = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

/** The value each kind of step needs. */
const STEPS: Record<string, 'text' | 'number' | 'values'> = {
	click: 'text', hover: 'text', fill: 'text', select: 'text', press: 'text', waitFor: 'text', waitUntilGone: 'text',
	goto: 'text', wait: 'number', dispatch: 'text', loadState: 'text', setState: 'values', saveState: 'text', ifShown: 'text',
};

/** Splits a store path such as orders.list[0]["odd.name"] into keys. */
export function parsePath(text: string): string[] {
	const keys: string[] = [];
	const part = /(?:^|\.)([^.[\]"]+)|\[(\d+)\]|\[("(?:[^"\\]|\\.)*")\]/y;
	const path = text.trim();
	while (part.lastIndex < path.length) {
		const match = part.exec(path);
		if (!match) {
			throw new Error(`"${text}" is not a store path. Write it like orders.list[0].title.`);
		}
		keys.push(match[1] ?? match[2] ?? JSON.parse(match[3]));
	}
	if (!keys.length) {
		throw new Error('A store path can\'t be empty.');
	}
	return keys;
}

export const formatPath = (keys: string[]) => keys.map((key, i) =>
	/^\d+$/.test(key) ? `[${key}]` : /^[^.[\]"]+$/.test(key) ? (i ? '.' : '') + key : `[${JSON.stringify(key)}]`).join('');

function toStep(v: unknown, where: string): BrowserStep {
	if (!isObject(v)) {
		throw new Error(`${where} must be an object such as { "click": "text=Save" }.`);
	}
	const kinds = Object.keys(v).filter(key => Object.hasOwn(STEPS, key));
	if (kinds.length !== 1) {
		throw new Error(`${where} must do exactly one of: ${Object.keys(STEPS).join(', ')}.`);
	}
	const [kind] = kinds;
	if (STEPS[kind] === 'values') {
		if (!isObject(v[kind]) || !Object.keys(v[kind]).length) {
			throw new Error(`${where}: "${kind}" needs values by path, such as { "orders.filter": "open" }.`);
		}
		Object.keys(v[kind]).forEach(parsePath);
		return v as BrowserStep;
	}
	if (STEPS[kind] === 'number' ? typeof v[kind] !== 'number' || (v[kind] as number) < 0 : !isText(v[kind])) {
		throw new Error(`${where}: "${kind}" needs ${STEPS[kind] === 'number' ? 'a number of seconds' : 'some text'}.`);
	}
	if (kind === 'fill' && typeof v.with !== 'string') {
		throw new Error(`${where}: "fill" also needs "with", the text to enter.`);
	}
	if (kind === 'select' && !isText(v.option)) {
		throw new Error(`${where}: "select" also needs "option", the choice to pick.`);
	}
	for (const key of ['timeout', 'within']) {
		if (v[key] !== undefined && (typeof v[key] !== 'number' || (v[key] as number) < 0)) {
			throw new Error(`${where}: "${key}" must be a number of seconds.`);
		}
	}
	if (kind === 'ifShown') {
		return { ...v, steps: toSteps(v.steps, `${where}, step`) } as BrowserStep;
	}
	return v as BrowserStep;
}

function toSteps(v: unknown, where: string): BrowserStep[] {
	if (!Array.isArray(v)) {
		throw new Error(`"steps" must be a list${where === 'Step' ? '' : ` (${where.replace(/, step$/, '')})`}.`);
	}
	return v.map((step, i) => toStep(step, `${where} ${i + 1}`));
}

function toArg(v: unknown): BrowserArg {
	if (!isObject(v) || !isText(v.name) || !/^\w+$/.test(v.name)) {
		throw new Error('Each argument needs a "name" made of letters, numbers and underscores.');
	}
	const secret = v.secret === true;
	if (secret && (v.default !== undefined || v.options !== undefined)) {
		throw new Error(`"${v.name}" is secret, so it can't have a default or options. Those would be readable in the settings.`);
	}
	if (v.options !== undefined && (!Array.isArray(v.options) || !v.options.length)) {
		throw new Error(`The options of "${v.name}" must be a list.`);
	}
	const options = (v.options as unknown[] | undefined)?.map(option => {
		if (isText(option) || typeof option === 'number') {
			return { label: String(option), value: String(option) };
		}
		if (isObject(option) && isText(option.label) && typeof option.value === 'string') {
			return { label: option.label, value: option.value };
		}
		throw new Error(`An option of "${v.name}" is neither text nor { "label", "value" }.`);
	});
	return {
		name: v.name, label: isText(v.label) ? v.label.trim() : undefined, options, secret: secret || undefined,
		default: typeof v.default === 'string' || typeof v.default === 'number' ? String(v.default) : undefined,
	};
}

function toCommand(v: unknown): BrowserCommand {
	const command = isText(v) ? { command: v } : v;
	if (!isObject(command) || !isText(command.command)) {
		throw new Error('Each entry in "commands" needs a "command".');
	}
	return {
		command: command.command.trim(), cwd: isText(command.cwd) ? command.cwd.trim() : undefined,
		waitFor: isText(command.waitFor) || typeof command.waitFor === 'number' ? String(command.waitFor) : undefined,
		timeout: typeof command.timeout === 'number' && command.timeout > 0 ? command.timeout : undefined,
	};
}

const PLACEHOLDER = /\$\{(\w+)\}/g;

/** Checks a shortcut from the settings or presets. Throws an error that says what to fix. */
export function toBrowserShortcut(v: unknown): BrowserShortcutDef {
	if (!isObject(v) || !isText(v.name)) {
		throw new Error('A browser shortcut needs a "name".');
	}
	const list = (key: string) => {
		if (v[key] !== undefined && !Array.isArray(v[key])) {
			throw new Error(`"${key}" must be a list.`);
		}
		return v[key] as unknown[] | undefined ?? [];
	};
	const def: BrowserShortcutDef = {
		name: v.name.trim(),
		url: isText(v.url) ? v.url.trim() : undefined,
		show: v.show === true || v.connect !== undefined,
		connect: typeof v.connect === 'number' && Number.isInteger(v.connect) && v.connect > 0 && v.connect < 65536 ? v.connect : undefined,
		devTools: v.devTools === true,
		args: list('args').map(toArg),
		commands: list('commands').map(toCommand),
		steps: toSteps(v.steps ?? [], 'Step'),
	};
	if (v.connect !== undefined && !def.connect) {
		throw new Error('"connect" must be the port number from --remote-debugging-port.');
	}
	if (!def.url && !def.connect) {
		throw new Error('Add a "url" to open.');
	}
	const names = new Set(def.args.map(a => a.name));
	const secrets = new Set(def.args.filter(a => a.secret).map(a => a.name));
	const used = (value: unknown) => [...JSON.stringify(value ?? '').matchAll(PLACEHOLDER)].map(m => m[1]);
	const unknown = used([def.url, def.commands, def.steps]).find(name => !names.has(name));
	if (unknown) {
		throw new Error(`\${${unknown}} is used but "args" has no argument with that name.`);
	}
	const exposed = used([def.url, def.commands]).find(name => secrets.has(name));
	if (exposed) {
		throw new Error(`\${${exposed}} is secret, so it can only be used in steps. Commands and addresses are shown on screen.`);
	}
	return def;
}

/** Puts the arguments into every text in a value. */
export function fillIn<T>(value: T, args: Record<string, string>): T {
	if (typeof value === 'string') {
		return value.replace(PLACEHOLDER, (all, name) => args[name] ?? all) as T;
	}
	if (Array.isArray(value)) {
		return value.map(v => fillIn(v, args)) as T;
	}
	return isObject(value) ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fillIn(v, args)])) as T : value;
}

/** A step in words. Arguments stay as placeholders, so secrets never show up. */
export function describeStep(step: BrowserStep): string {
	const s = step as Raw & { label?: string };
	if (isText(s.label)) {
		return s.label;
	}
	const target = (key: string) => String(s[key]).replace(/^(text\*?|label|placeholder|testid)=/, '');
	return 'click' in s ? `Click ${target('click')}`
		: 'hover' in s ? `Point at ${target('hover')}`
		: 'fill' in s ? `Enter "${s.with}" in ${target('fill')}`
		: 'select' in s ? `Choose ${s.option} in ${target('select')}`
		: 'press' in s ? `Press ${s.press}`
		: 'waitFor' in s ? `Wait for ${target('waitFor')}`
		: 'waitUntilGone' in s ? `Wait until ${target('waitUntilGone')} is gone`
		: 'goto' in s ? `Go to ${s.goto}`
		: 'wait' in s ? `Wait ${s.wait} s`
		: 'dispatch' in s ? `Dispatch ${s.dispatch}`
		: 'loadState' in s ? `Load state ${s.loadState}`
		: 'setState' in s ? `Set ${Object.keys(s.setState as Raw).join(', ')} in the store`
		: 'saveState' in s ? `Save state ${s.saveState}`
		: `If ${target('ifShown')} is shown`;
}

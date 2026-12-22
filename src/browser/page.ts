// These functions are sent to the browser as text and run inside the page. Each one may only use its own
// parameters, `findAll` and `findStore`, never anything else from this file.

import type { StoreNode } from '../shared';

export interface Probe {
	found: number;
	/** Why the element can't be used yet. */
	problem?: string;
	x: number;
	y: number;
	kind: 'text' | 'value' | 'select' | 'editable' | 'other';
}

/** Finds elements by CSS, text=, text*=, label=, placeholder= or testid=. ` >> ` looks inside the match before it. */
export function findAll(target: string): Element[] {
	const clean = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
	const isVisible = (el: Element) => {
		const box = el.getBoundingClientRect();
		return box.width > 0 && box.height > 0 && getComputedStyle(el).visibility !== 'hidden';
	};
	const CLICKABLE = 'button, a, summary, label, option, [role=button], [role=link], [role=tab], [role=option], [role=menuitem], [role=checkbox], [role=radio], [role=switch]';
	const textOf = (el: Element) => clean(el instanceof HTMLInputElement
		? (/^(button|submit|reset)$/.test(el.type) ? el.value : '')
		: el instanceof HTMLElement ? el.innerText : el.textContent);
	const within = (root: ParentNode, part: string): Element[] => {
		const match = /^(text\*?|label|placeholder|testid|option)=([^]*)$/.exec(part);
		if (!match) {
			return [...root.querySelectorAll(part)];
		}
		const [, how, value] = match;
		const wanted = clean(value);
		const all = [...root.querySelectorAll('*')].filter(el => !/^(SCRIPT|STYLE|HEAD|TITLE|META|LINK|NOSCRIPT)$/.test(el.tagName));
		const quoted = JSON.stringify(value);
		switch (how) {
			case 'testid': return [...root.querySelectorAll(['data-testid', 'data-test-id', 'data-test', 'data-cy'].map(a => `[${a}=${quoted}]`).join())];
			case 'placeholder': return all.filter(el => clean(el.getAttribute('placeholder')) === wanted);
			case 'option': return all.filter(el => /^(option|menuitem|menuitemradio)$/.test(el.getAttribute('role') ?? '') && textOf(el) === wanted);
			case 'label': {
				const named = all.filter(el => clean(el.getAttribute('aria-label')) === wanted
					|| clean((el.getAttribute('aria-labelledby') ?? '').split(/\s+/).map(id => id && document.getElementById(id)?.textContent).join(' ')) === wanted);
				const labelled = all.flatMap(el => {
					// A label's text without that of the control inside it. A star often marks a required field
					const own = el instanceof HTMLLabelElement ? clean([...el.childNodes].filter(n => n !== el.control && !(n instanceof Element && el.control && n.contains(el.control))).map(n => n.textContent).join(' ')) : '';
					const matches = el instanceof HTMLLabelElement && [own, own.replace(/ ?[*:]$/, ''), clean(el.textContent)].includes(wanted);
					return matches && el.control ? [el.control] : [];
				});
				return [...new Set([...labelled, ...named])];
			}
			default: {
				const hit = all.filter(el => how === 'text' ? textOf(el) === wanted : textOf(el).includes(wanted));
				const inner = hit.filter(el => !hit.some(other => other !== el && el.contains(other)));
				const mapped = [...new Set(inner.map(el => el.closest(CLICKABLE) ?? el))];
				// "Save" as a button before "Save" as a heading
				return mapped.sort((a, b) => Number(b.matches(CLICKABLE)) - Number(a.matches(CLICKABLE)));
			}
		}
	};
	let roots: ParentNode[] = [document];
	let found: Element[] = [];
	for (const part of target.split(' >> ')) {
		found = [...new Set(roots.flatMap(root => within(root, part.trim())))];
		roots = found;
	}
	const visible = found.filter(isVisible);
	return visible.length ? visible : found;
}

/** Looks an element up and says whether it can be used yet. */
export function probe(target: string, use: 'see' | 'point' | 'edit'): Probe {
	const matches = findAll(target);
	const el = matches[0];
	const result: Probe = { found: matches.length, x: 0, y: 0, kind: 'other' };
	if (!el) {
		return { ...result, problem: 'it is not on the page' };
	}
	const isVisible = () => {
		const box = el.getBoundingClientRect();
		return box.width > 0 && box.height > 0 && getComputedStyle(el).visibility !== 'hidden';
	};
	if (el instanceof HTMLSelectElement) {
		result.kind = 'select';
	} else if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
		result.kind = el instanceof HTMLInputElement && /^(date|time|month|week|color|range|datetime-local)$/.test(el.type) ? 'value'
			: el instanceof HTMLInputElement && /^(checkbox|radio|button|submit|reset|file|image)$/.test(el.type) ? 'other' : 'text';
	} else if (el instanceof HTMLElement && el.isContentEditable) {
		result.kind = 'editable';
	}
	if (!isVisible()) {
		return { ...result, problem: 'it is on the page but hidden' };
	}
	if (use === 'see') {
		return result;
	}
	if (el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true') {
		return { ...result, problem: 'it is disabled' };
	}
	if (use === 'edit' && (el as HTMLInputElement).readOnly) {
		return { ...result, problem: 'it is read-only' };
	}
	let box = el.getBoundingClientRect();
	const center = () => [box.left + box.width / 2, box.top + box.height / 2];
	if (center()[0] < 0 || center()[1] < 0 || center()[0] > innerWidth || center()[1] > innerHeight) {
		el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
		box = el.getBoundingClientRect();
	}
	const [x, y] = center();
	const top = document.elementFromPoint(x, y);
	if (use === 'point' && top !== el && !(top && (el.contains(top) || top.contains(el) || top.closest('label')?.control === el))) {
		const name = top ? `${top.tagName.toLowerCase()}${top.id ? `#${top.id}` : ''}` : 'something';
		return { ...result, problem: `it is covered by <${name}>` };
	}
	return { ...result, x, y };
}

/** Gets a text field ready so that typing replaces what is in it. */
export function focusText(target: string): boolean {
	const el = findAll(target)[0] as HTMLElement | undefined;
	if (!el) {
		return false;
	}
	el.focus();
	if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
		el.select();
	} else {
		getSelection()?.selectAllChildren(el);
	}
	return true;
}

/** Sets a date, slider or dropdown the way React notices. Returns the choices when `value` isn't one of them. */
export function setValue(target: string, value: string): string[] | true {
	const el = findAll(target)[0] as HTMLInputElement | HTMLSelectElement;
	let next = value;
	if (el instanceof HTMLSelectElement) {
		const clean = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();
		const options = [...el.options];
		const option = options.find(o => clean(o.label) === clean(value)) ?? options.find(o => o.value === value);
		if (!option || option.disabled) {
			return options.map(o => o.label);
		}
		next = option.value;
	}
	const prototype = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
	el.focus();
	Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(el, next);
	el.dispatchEvent(new Event('input', { bubbles: true }));
	el.dispatchEvent(new Event('change', { bubbles: true }));
	return true;
}

interface Store { getState(): unknown; dispatch(action: object): unknown; replaceReducer?(reducer: Reducer): void }
/** Values to put in the store: the keys that lead there, and the value. */
type Edit = [path: string[], value: unknown];
type State = Record<string, unknown>;
type Reducer = (state: unknown, action: { type: string; edits?: Edit[] }) => unknown;
type Create = (reducer: Reducer, initial?: unknown) => Store;
type Enhancer = (create: Create) => Create;

/** Stands in for the Redux DevTools extension, which gives access to the store without changes to the app. */
export function installStoreHook(): void {
	const w = window as unknown as Record<string, unknown>;
	if (w.__debugMenuStores) {
		return;
	}
	const stores: Store[] = [];
	w.__debugMenuStores = stores;
	const setAt = (target: unknown, [key, ...rest]: string[], value: unknown): unknown => {
		if (target !== undefined && target !== null && typeof target !== 'object') {
			throw new Error(`"${key}" can't be set inside the value ${JSON.stringify(target)}`);
		}
		const copy = (Array.isArray(target) ? [...target] : { ...target }) as State;
		copy[key] = rest.length ? setAt(copy[key], rest, value) : value;
		return copy;
	};
	// Closest to the reducer: understands the load action, also after the app adds slices later
	const inner: Enhancer = create => (reducer, initial) => {
		// combineReducers drops children it has no reducer for, so those are kept apart and added to its result
		let extras: State = {};
		let own: unknown;
		let full: unknown;
		let handOver = false;
		const wrap = (next: Reducer): Reducer => (state, action) => {
			let mine = state !== undefined && state === full ? own : state;
			if (handOver) {
				mine = { ...mine as State, ...extras };
				handOver = false;
			}
			const isLoad = action.type === '@@debugMenu/load';
			if (isLoad) {
				if (typeof state !== 'object' || state === null || Array.isArray(state) || ![Object.prototype, null].includes(Object.getPrototypeOf(state))) {
					throw new Error('This store is not a plain object, so it can\'t be changed');
				}
				const known = new Set(Object.keys(mine as State));
				const all = Object.entries((action.edits ?? []).reduce((s, [path, value]) => setAt(s, path, value), state as unknown) as State);
				mine = Object.fromEntries(all.filter(([key]) => known.has(key)));
				extras = Object.fromEntries(all.filter(([key]) => !known.has(key)));
			} else {
				mine = next(mine, action);
				if (!action.type.startsWith('@@')) {
					w.__debugMenuLastAction = action.type;
				}
			}
			extras = Object.fromEntries(Object.entries(extras).filter(([key]) => !Object.hasOwn(Object(mine), key)));
			if (!isLoad && mine === own && state === full) {
				return state;
			}
			own = mine;
			full = Object.keys(extras).length ? { ...mine as State, ...extras } : mine;
			return full;
		};
		const store = create(wrap(reducer), initial);
		return {
			...store, replaceReducer: next => {
				handOver = true; // The new reducer may have a place for the extra children
				store.replaceReducer?.(wrap(next));
			},
		};
	};
	// Around everything else: its dispatch goes through the app's middleware
	const outer: Enhancer = create => (reducer, initial) => {
		const store = create(reducer, initial);
		stores.push(store);
		return store;
	};
	const compose = (...enhancers: Enhancer[]): Enhancer => create => [outer, ...enhancers, inner].reduceRight((next, enhancer) => enhancer(next), create);
	w.__REDUX_DEVTOOLS_EXTENSION_COMPOSE__ = (...args: unknown[]) => typeof args[0] === 'function' ? compose(...args as Enhancer[]) : args.length ? compose : compose();
	const connect = () => ({ init() {}, send() {}, error() {}, unsubscribe() {}, subscribe: () => () => {} });
	w.__REDUX_DEVTOOLS_EXTENSION__ = Object.assign(() => compose(), { connect, disconnect() {}, send() {} });
}

/** The page's store. One that was created before we connected is looked up through react-redux's Provider. */
export function findStore(): { store?: Store; hooked: boolean } {
	const w = window as unknown as { __debugMenuStores?: Store[]; __debugMenuFound?: Store };
	const hooked = w.__debugMenuStores?.at(-1);
	if (hooked || w.__debugMenuFound) {
		return { store: hooked ?? w.__debugMenuFound, hooked: !!hooked };
	}
	for (const el of document.querySelectorAll('body, body *')) {
		const key = Object.keys(el).find(k => k.startsWith('__reactContainer$'));
		interface Fiber { memoizedProps?: { store?: Store }; child?: Fiber; sibling?: Fiber; stateNode?: { current?: Fiber } }
		const root = key ? (el as unknown as Record<string, Fiber>)[key] : undefined;
		// React keeps two copies of its tree, and the element can point to the outdated one
		const queue = root ? [root.stateNode?.current ?? root] : [];
		for (let i = 0; i < queue.length && i < 20000; i++) {
			const { memoizedProps, child, sibling } = queue[i];
			if (typeof memoizedProps?.store?.getState === 'function') {
				w.__debugMenuFound = memoizedProps.store;
				return { store: w.__debugMenuFound, hooked: false };
			}
			queue.push(...[child, sibling].filter(f => f !== undefined && f !== null));
		}
	}
	return { hooked: false };
}

/** Reads, changes or dispatches to the page's store. */
export function useStore(use: 'has' | 'read' | 'load' | 'dispatch', value?: object): { ok: boolean; json?: string; hooked?: boolean } {
	const { store, hooked } = findStore();
	if (!store || (use === 'load' && !hooked)) {
		return { ok: false, hooked };
	}
	if (use === 'read') {
		return { ok: true, json: JSON.stringify(store.getState(), undefined, '\t') };
	}
	if (use !== 'has') {
		store.dispatch(use === 'load' ? { type: '@@debugMenu/load', edits: value } : value!);
	}
	return { ok: true, hooked };
}

export interface StoreRequest { pins: string[][]; open: string[]; onlyChanges: boolean; force: boolean; reset: boolean }
export type StoreReading = { status: 'none' | 'same' } | { status: 'new'; root: StoreNode; pins: StoreNode[]; lastAction?: string };

/** Describes the parts of the store that are on screen, compared with how the store was when watching began. */
export function readStore({ pins, open, onlyChanges, force, reset }: StoreRequest): StoreReading {
	const MAX_CHILDREN = 200;
	const w = window as unknown as { __debugMenuWatch?: { before: unknown; last?: unknown }; __debugMenuLastAction?: string };
	const { store } = findStore();
	if (!store) {
		return { status: 'none' };
	}
	const now = store.getState();
	if (!w.__debugMenuWatch || reset) {
		w.__debugMenuWatch = { before: now };
	}
	const watch = w.__debugMenuWatch;
	if (!force && watch.last === now) {
		return { status: 'same' };
	}
	watch.last = now;

	const NONE = Symbol('none');
	const isContainer = (v: unknown): v is State => typeof v === 'object' && v !== null
		&& (Array.isArray(v) || [Object.prototype, null].includes(Object.getPrototypeOf(v)));
	const show = (v: unknown) => {
		const text = Array.isArray(v) ? `[${v.length}]` : isContainer(v) ? `{${Object.keys(v).length}}`
			: typeof v === 'string' ? JSON.stringify(v) : v instanceof Date ? v.toISOString() : String(v);
		return text.length > 200 ? `${text.slice(0, 200)}…` : text;
	};
	/** Items with an "id" are compared by it, so that adding one at the top doesn't mark the whole list. */
	const byId = (list: unknown) => {
		if (!Array.isArray(list) || !list.length) {
			return undefined;
		}
		const ids = new Map<unknown, unknown>(list.map(item => [(item as State | null)?.id, item]));
		return ids.size === list.length && [...ids.keys()].every(id => typeof id === 'string' || typeof id === 'number') ? ids : undefined;
	};
	/** The children on both sides, as [key, before, after]. */
	const pairs = (a: unknown, b: unknown): [string, unknown, unknown][] => {
		const [left, right] = [isContainer(a) ? a : {}, isContainer(b) ? b : {}];
		const [oldIds, newIds] = [byId(a), byId(b)];
		if (oldIds && newIds) {
			return [
				...(b as unknown as State[]).map((item, i): [string, unknown, unknown] => [String(i), oldIds.has(item.id) ? oldIds.get(item.id) : NONE, item]),
				...(a as unknown as State[]).flatMap((item, i): [string, unknown, unknown][] => newIds.has(item.id) ? [] : [[String(i), item, NONE]]),
			];
		}
		return [...new Set([...Object.keys(right), ...Object.keys(left)])]
			.map(key => [key, Object.hasOwn(left, key) ? left[key] : NONE, Object.hasOwn(right, key) ? right[key] : NONE]);
	};
	const sameKind = (a: unknown, b: unknown) => isContainer(a) && isContainer(b) && Array.isArray(a) === Array.isArray(b);
	const count = (a: unknown, b: unknown) => {
		const counts = { added: 0, removed: 0, changed: 0 };
		const queue: [unknown, unknown][] = [[a, b]];
		let i = 0;
		for (; i < queue.length && i < 20000; i++) {
			const [x, y] = queue[i];
			// Redux keeps the same object for what didn't change, which skips most of a large store
			if (Object.is(x, y)) {
				continue;
			}
			if (x === NONE) {
				counts.added++;
			} else if (y === NONE) {
				counts.removed++;
			} else if (sameKind(x, y)) {
				for (const [, left, right] of pairs(x, y)) {
					queue.push([left, right]);
				}
			} else if (isContainer(x) || isContainer(y) || show(x) !== show(y) || typeof x === 'string') {
				counts.changed++;
			}
		}
		return { counts, partial: i < queue.length };
	};
	const format = (keys: string[]) => keys.map((key, i) => /^\d+$/.test(key) ? `[${key}]` : /^[^.[\]"]+$/.test(key) ? (i ? '.' : '') + key : `[${JSON.stringify(key)}]`).join('');
	const build = (group: string, keys: string[], a: unknown, b: unknown): StoreNode => {
		const isRemoved = b === NONE;
		const value = isRemoved ? a : b;
		const path = format(keys);
		const node: StoreNode = { id: `${group}|${isRemoved ? '-' : ''}${path}`, key: keys.at(-1) ?? '', path, container: isContainer(value), value: value === NONE ? 'not there' : show(value) };
		if (a === NONE || isRemoved) {
			node.change = a === b ? undefined : isRemoved ? 'removed' : 'added';
		} else if (!Object.is(a, b)) {
			const { counts, partial } = count(a, b);
			if (counts.added || counts.removed || counts.changed || partial) {
				node.change = 'changed';
				if (sameKind(a, b)) {
					Object.assign(node, { counts, partial });
				} else {
					node.before = show(a);
				}
			}
		}
		if (node.container && open.includes(node.id)) {
			// Everything inside something added or removed is part of it, and isn't marked again
			const isWhole = a === NONE || isRemoved;
			const children = isWhole ? Object.keys(value as State).map((key): [string, unknown, unknown] => [key, (value as State)[key], (value as State)[key]])
				: pairs(sameKind(a, b) ? a : value, value);
			// Changes come first in a list that is too long to show
			const wanted = onlyChanges && !isWhole ? children.filter(([, x, y]) => !Object.is(x, y)) : children;
			const shown = wanted.length > MAX_CHILDREN ? [...wanted].sort((x, y) => Number(Object.is(x[1], x[2])) - Number(Object.is(y[1], y[2]))).slice(0, MAX_CHILDREN) : wanted;
			const built = shown.map(([key, x, y]) => build(group, [...keys, key], x, y));
			node.children = onlyChanges && !isWhole ? built.filter(child => child.change) : built;
			node.hidden = wanted.length - shown.length;
		}
		return node;
	};
	const at = (state: unknown, keys: string[]) => keys.reduce<unknown>((v, key) => isContainer(v) && Object.hasOwn(v, key) ? v[key] : NONE, state);
	return {
		status: 'new', root: build('all', [], watch.before, now), lastAction: w.__debugMenuLastAction,
		pins: pins.map(keys => build('pin', keys, at(watch.before, keys), at(now, keys))),
	};
}

/** Watches what the user does and reports each action as a step. */
export function installRecorder(): void {
	const w = window as unknown as { __debugMenuRecording?: boolean; __debugMenuRecord(json: string): void };
	if (w.__debugMenuRecording || window.top !== window) {
		return;
	}
	w.__debugMenuRecording = true;
	const send = (step: object) => w.__debugMenuRecord(JSON.stringify(step));
	const clean = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();
	const path = (el: Element): string => {
		const parts: string[] = [];
		for (let at: Element | null = el; at && at !== document.documentElement; at = at.parentElement) {
			if (at.id && !/\d{2,}|:|^(radix|mui|headlessui)/.test(at.id)) {
				parts.unshift(`#${CSS.escape(at.id)}`);
				break;
			}
			const tag = at.tagName;
			const twins: Element[] = [...at.parentElement?.children ?? []].filter(c => c.tagName === tag);
			parts.unshift(tag.toLowerCase() + (twins.length > 1 ? `:nth-of-type(${twins.indexOf(at) + 1})` : ''));
		}
		return parts.join(' > ');
	};
	/** The description most likely to survive changes to the page, as long as it leads back to this element. */
	const describe = (el: Element): string => {
		const attribute = (name: string) => clean(el.getAttribute(name));
		const field = el as HTMLInputElement;
		const isField = /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) && !/^(button|submit|reset)$/.test(field.type);
		const label = field.labels?.[0];
		const labelText = label && clean([...label.childNodes].filter(n => n !== el && !n.contains(el)).map(n => n.textContent).join(' ')).replace(/ ?[*:]$/, '');
		const text = isField ? '' : clean((el as HTMLElement).innerText || field.value);
		const testId = ['data-testid', 'data-test-id', 'data-test', 'data-cy'].map(attribute).find(Boolean);
		const candidates = [
			testId && `testid=${testId}`,
			labelText && `label=${labelText}`,
			attribute('aria-label') && `label=${attribute('aria-label')}`,
			text && text.length <= 60 && `text=${text}`,
			attribute('placeholder') && `placeholder=${attribute('placeholder')}`,
			attribute('name') && `${el.tagName.toLowerCase()}[name=${JSON.stringify(attribute('name'))}]`,
		];
		return candidates.find((c): c is string => !!c && !c.includes(' >> ') && findAll(c)[0] === el) ?? path(el);
	};
	const isTyped = (el: EventTarget | null): el is HTMLInputElement | HTMLTextAreaElement | HTMLElement =>
		el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !/^(checkbox|radio|button|submit|reset|file|image)$/.test(el.type))
		|| (el instanceof HTMLElement && el.isContentEditable);
	const changed = new Set<HTMLElement>();
	const flush = () => {
		for (const el of changed) {
			const isSecret = el instanceof HTMLInputElement && el.type === 'password';
			// Passwords never leave the page
			send(isSecret ? { fill: describe(el), secret: true } : { fill: describe(el), with: 'value' in el ? el.value : el.innerText });
		}
		changed.clear();
	};
	let submitted = 0;
	const listen = <K extends keyof WindowEventMap>(type: K, on: (e: WindowEventMap[K]) => void) =>
		window.addEventListener(type, e => e.isTrusted && on(e), { capture: true });
	listen('input', e => isTyped(e.target) && changed.add(e.target));
	listen('change', e => {
		flush();
		if (e.target instanceof HTMLSelectElement) {
			send({ select: describe(e.target), option: clean(e.target.selectedOptions[0]?.label) });
		}
	});
	listen('keydown', e => {
		if ((e.key === 'Enter' && e.target instanceof HTMLInputElement && isTyped(e.target)) || e.key === 'Escape') {
			flush();
			submitted = Date.now();
			send({ press: e.key });
		}
	});
	listen('click', e => {
		flush();
		const at = e.target as Element;
		// Pressing Enter in a form also clicks its button
		if ((e.detail === 0 && Date.now() - submitted < 500) || isTyped(at) || at.closest('select')) {
			return;
		}
		const label = at.closest('label');
		if (label?.control && !label.control.contains(at)) {
			return; // The browser clicks the control next
		}
		const box = at.getBoundingClientRect();
		if (at instanceof HTMLInputElement && /^(checkbox|radio)$/.test(at.type) && at.labels?.[0] && (!box.width || !box.height || getComputedStyle(at).opacity === '0')) {
			send({ click: describe(at.labels[0]) });
			return;
		}
		send({ click: describe(at.closest('button, a, summary, input, [role=button], [role=link], [role=tab], [role=option], [role=menuitem], [role=checkbox], [role=radio], [role=switch], [data-testid]') ?? at) });
	});
}

/** The code that calls one of these functions in the page. */
export const pageCall = (fn: (...args: never[]) => unknown, ...args: unknown[]) =>
	// The bundler may rename the shared functions, so they are passed under the names the function's own text uses
	`(() => { const ${findAll.name} = ${findAll}, ${findStore.name} = ${findStore}; return (${fn})(${args.map(a => JSON.stringify(a) ?? 'undefined').join()}); })()`;

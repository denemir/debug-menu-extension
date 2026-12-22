type Child = Node | string | undefined | false | null;
type Props = Record<string, unknown>;

/** Creates an element. Text always goes in as text, never as HTML. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: (Child | Child[])[]): HTMLElementTagNameMap[K] {
	const el = document.createElement(tag);
	for (const [key, value] of Object.entries(props)) {
		if (value === undefined || value === false) {
			continue;
		}
		if (key.startsWith('on')) {
			el.addEventListener(key.slice(2), value as EventListener);
		} else if (key === 'value') {
			(el as HTMLInputElement).value = String(value);
		} else {
			el.setAttribute(key, value === true ? '' : String(value));
		}
	}
	el.append(...children.flat().filter((c): c is Node | string => c !== undefined && c !== false && c !== null && c !== ''));
	return el;
}

export const icon = (name: string, extra = '') => h('span', { class: `codicon codicon-${name} ${extra}`, 'aria-hidden': 'true' });

/** An icon-only button. `key` identifies it so focus survives a re-render. */
export function iconButton(name: string, label: string, onclick: (e: Event) => void, key?: string, extra = ''): HTMLButtonElement {
	return h('button', { class: `icon-button ${extra}`, title: label, 'aria-label': label, 'data-key': key, onclick }, icon(name));
}

/** An icon button that opens a small menu below it. */
export function menuButton(name: string, label: string, items: { label: string; icon: string; run: () => void }[]) {
	const setOpen = (open: boolean) => {
		menu.hidden = !open;
		button.setAttribute('aria-expanded', String(open));
	};
	const entries = items.map(item => h('button', {
		role: 'menuitem', tabindex: -1, onclick: () => {
			setOpen(false);
			button.focus();
			item.run();
		},
	}, icon(item.icon), item.label));
	const menu = h('div', { class: 'menu', role: 'menu', hidden: true }, entries);
	const button = h('button', {
		class: 'icon-button', title: label, 'aria-label': label, 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: () => {
			setOpen(!!menu.hidden);
			if (!menu.hidden) {
				entries[0].focus();
			}
		},
	}, icon(name), icon('chevron-down', 'small'));
	const el = h('div', {
		class: 'menu-button',
		onkeydown: (e: KeyboardEvent) => {
			const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
			if (e.key === 'Escape' && !menu.hidden) {
				setOpen(false);
				button.focus();
			} else if (step && !menu.hidden) {
				e.preventDefault();
				const at = entries.indexOf(document.activeElement as HTMLButtonElement);
				entries[(at + step + entries.length) % entries.length].focus();
			}
		},
		onfocusout: (e: FocusEvent) => {
			if (!el.contains(e.relatedTarget as Node | null)) {
				setOpen(false);
			}
		},
	}, button, menu);
	return { el };
}

const rendered = new WeakMap<Element, string>();

/** Redraws a region only when its data has changed, keeping keyboard focus and typed text where they were. */
export function region(el: Element, data: unknown, draw: () => (Child | Child[])[]) {
	const signature = JSON.stringify(data);
	if (rendered.get(el) === signature) {
		return;
	}
	rendered.set(el, signature);
	const focused = el.contains(document.activeElement) ? document.activeElement as HTMLElement : undefined;
	const key = focused?.dataset.key;
	const draft = focused instanceof HTMLInputElement && focused.type !== 'checkbox' ? focused.value : undefined;
	el.replaceChildren(...draw().flat().filter((c): c is Node | string => !!c));
	if (key) {
		const next = [...el.querySelectorAll<HTMLElement>('[data-key]')].find(e => e.dataset.key === key);
		if (next instanceof HTMLInputElement && draft !== undefined) {
			next.value = draft;
		}
		next?.focus();
	}
}

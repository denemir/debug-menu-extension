import { BrowserStep } from '../shared';
import { Browser } from './cdp';
import { describeStep, parsePath } from './definition';
import { focusText, installStoreHook, pageCall, Probe, probe, setValue, useStore } from './page';

const POLL = 60;
const STEP_TIMEOUT = 10;
const KEYS: Record<string, [code: string, keyCode: number, text?: string]> = {
	Enter: ['Enter', 13, '\r'], Tab: ['Tab', 9], Escape: ['Escape', 27], Backspace: ['Backspace', 8], Delete: ['Delete', 46], Space: ['Space', 32, ' '],
	ArrowUp: ['ArrowUp', 38], ArrowDown: ['ArrowDown', 40], ArrowLeft: ['ArrowLeft', 37], ArrowRight: ['ArrowRight', 39],
	Home: ['Home', 36], End: ['End', 35], PageUp: ['PageUp', 33], PageDown: ['PageDown', 34],
};

/** Where saved states come from and go to. */
export interface States { read(name: string): object; write(name: string, json: string): void }
export type StepListener = (path: number[], step: BrowserStep, result: { ok: boolean; ms: number; note?: string }) => void;

/** A page being controlled. */
export class Tab {
	/** Errors from the page's console, newest last. */
	readonly errors: string[] = [];
	private readonly stopListening: () => void;
	private isClosed = false;
	get isGone() {
		return this.isClosed;
	}

	private constructor(readonly browser: Browser, readonly targetId: string, readonly sessionId: string, private readonly signal: AbortSignal) {
		this.stopListening = browser.onEvent(event => {
			if (event.method === 'Target.detachedFromTarget' && event.params.sessionId === sessionId) {
				this.isClosed = true;
			}
			if (event.sessionId === sessionId) {
				this.onEvent(event.method, event.params);
			}
		});
	}

	static async open(browser: Browser, targetId: string, signal: AbortSignal): Promise<Tab> {
		const { sessionId } = await browser.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
		const tab = new Tab(browser, targetId, sessionId, signal);
		await Promise.all([
			...['Page.enable', 'Runtime.enable', 'Log.enable'].map(method => tab.send(method)),
			tab.send('Page.addScriptToEvaluateOnNewDocument', { source: pageCall(installStoreHook) }),
		]);
		return tab;
	}

	private onEvent(method: string, params: Record<string, unknown>) {
		interface Remote { value?: unknown; description?: string }
		const add = (text: string) => {
			this.errors.push(text.split('\n').slice(0, 4).join('\n').slice(0, 1000));
			this.errors.splice(0, this.errors.length - 50);
		};
		if (method === 'Runtime.exceptionThrown') {
			const { exception, text } = params.exceptionDetails as { exception?: Remote; text: string };
			add(exception?.description ?? `${text} ${exception?.value ?? ''}`);
		} else if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
			add((params.args as Remote[]).map(a => a.value !== undefined ? String(a.value) : a.description ?? '').join(' '));
		} else if (method === 'Log.entryAdded') {
			const { level, text, url } = params.entry as { level: string; text: string; url?: string };
			if (level === 'error') {
				add(url ? `${text} (${url})` : text);
			}
		} else if (method === 'Page.javascriptDialogOpening') {
			// A dialog stops the whole page, so say OK like a user would
			void this.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => undefined);
		}
	}

	send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}): Promise<T> {
		if (this.isClosed) {
			return Promise.reject(new Error('The page was closed.'));
		}
		return this.browser.send<T>(method, params, this.sessionId);
	}

	async evaluate<T>(expression: string): Promise<T> {
		const { result, exceptionDetails } = await this.send<{ result: { value: T }; exceptionDetails?: { text: string; exception?: { description?: string } } }>(
			'Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
		if (exceptionDetails) {
			throw new Error((exceptionDetails.exception?.description ?? exceptionDetails.text).split('\n')[0]);
		}
		return result.value;
	}

	private async pause(ms: number) {
		this.signal.throwIfAborted();
		await new Promise(resolve => setTimeout(resolve, ms));
		this.signal.throwIfAborted();
	}

	/** Repeats a check until it returns something. Returns undefined when the time is up. */
	private async until<T>(seconds: number, check: () => Promise<T | undefined>): Promise<T | undefined> {
		const end = Date.now() + seconds * 1000;
		for (;;) {
			let failure: Error | undefined;
			const value = await check().catch(e => {
				failure = e;
				return undefined;
			});
			// While a page is being replaced, checks fail for a moment. Anything else is a real problem
			if (failure && (this.isClosed || !this.browser.isOpen || !/context|navigat|Cannot find|Inspected target/i.test(failure.message))) {
				throw failure;
			}
			if (value !== undefined) {
				return value;
			}
			if (Date.now() > end) {
				return undefined;
			}
			await this.pause(POLL);
		}
	}

	/** Waits until an element can be used and has stopped moving. */
	private async ready(target: string, use: 'see' | 'point' | 'edit', seconds: number): Promise<Probe> {
		let last: Probe | undefined;
		const found = await this.until(seconds, async () => {
			const now = await this.evaluate<Probe>(pageCall(probe, target, use));
			const settled = !now.problem && (use === 'see' || (last && !last.problem && last.x === now.x && last.y === now.y));
			last = now;
			return settled ? now : undefined;
		});
		if (!found) {
			throw new Error(`Waited ${seconds} s for ${target}, but ${last?.problem ?? (last ? 'it kept moving' : 'the page did not respond')}.`);
		}
		return found;
	}

	private async mouse(at: Probe, click: boolean) {
		const send = (type: string, extra = {}) => this.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, ...extra });
		await send('mouseMoved');
		if (click) {
			await send('mousePressed', { button: 'left', buttons: 1, clickCount: 1 });
			await send('mouseReleased', { button: 'left', clickCount: 1 });
		}
	}

	private async press(name: string) {
		const known = KEYS[name];
		if (!known && [...name].length !== 1) {
			throw new Error(`"${name}" is not a key. Use a single character or one of: ${Object.keys(KEYS).join(', ')}.`);
		}
		const [code, keyCode, text] = known ?? ['', name.toUpperCase().charCodeAt(0), name];
		const event = { key: name === 'Space' ? ' ' : name, code, windowsVirtualKeyCode: keyCode };
		await this.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...event, text });
		await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
	}

	async goto(url: string, seconds = 30): Promise<void> {
		let loaded = false;
		const stop = this.browser.onEvent(e => loaded ||= e.sessionId === this.sessionId && e.method === 'Page.loadEventFired');
		try {
			const { errorText, loaderId } = await this.send<{ errorText?: string; loaderId?: string }>('Page.navigate', { url });
			if (errorText) {
				throw new Error(/CONNECTION_REFUSED/.test(errorText) ? `Nothing is running at ${url}. Start your app first, or add the command that starts it to "commands".` : `${url} could not be opened (${errorText}).`);
			}
			if (!loaderId) {
				// Only the part after # differs, so the page stayed
				await this.send('Page.reload');
			}
			if (!await this.until(seconds, async () => loaded || undefined)) {
				throw new Error(`${url} was still loading after ${seconds} s.`);
			}
		} finally {
			stop();
		}
	}

	async readState(): Promise<string | undefined> {
		return (await this.evaluate<ReturnType<typeof useStore>>(pageCall(useStore, 'read'))).json;
	}

	private async store(use: 'load' | 'dispatch', value: object, seconds: number) {
		let hooked: boolean | undefined;
		const done = await this.until(seconds, async () => {
			const result = await this.evaluate<ReturnType<typeof useStore>>(pageCall(useStore, use, value));
			hooked = result.hooked;
			return result.ok || undefined;
		});
		if (!done) {
			throw new Error(hooked === false && (await this.evaluate<{ ok: boolean }>(pageCall(useStore, 'has'))).ok
				? 'The app\'s store can be read but not changed, because it was created without Redux DevTools support. Redux Toolkit has it unless "devTools" is false. For plain Redux, use window.__REDUX_DEVTOOLS_EXTENSION_COMPOSE__.'
				: 'No Redux store was found on this page.');
		}
	}

	async run(steps: BrowserStep[], states: States, onStep: StepListener, shown: BrowserStep[] = steps, at: number[] = []): Promise<void> {
		for (const [i, step] of steps.entries()) {
			this.signal.throwIfAborted();
			const started = Date.now();
			const path = [...at, i + 1];
			const report = (ok: boolean, note?: string) => onStep(path, shown[i], { ok, ms: Date.now() - started, note });
			try {
				if ('ifShown' in step) {
					const isShown = await this.ready(step.ifShown, 'see', step.within ?? 2).then(() => true, e => {
						if (this.signal.aborted || !/^Waited/.test((e as Error).message)) {
							throw e;
						}
						return false;
					});
					report(true, isShown ? undefined : 'not shown, skipped');
					if (isShown) {
						await this.run(step.steps, states, onStep, (shown[i] as typeof step).steps, path);
					}
					continue;
				}
				report(true, await this.perform(step, states));
			} catch (e) {
				if (!this.signal.aborted && !(e instanceof StepError)) {
					report(false);
					throw new StepError((e as Error).message, path, describeStep(shown[i]));
				}
				throw e;
			}
		}
	}

	private async perform(step: Exclude<BrowserStep, { ifShown: string }>, states: States): Promise<string | undefined> {
		const seconds = step.timeout ?? STEP_TIMEOUT;
		const several = ({ found }: Probe) => found > 1 ? `${found} matches, used the first` : undefined;
		if ('click' in step || 'hover' in step) {
			const isClick = 'click' in step;
			const at = await this.ready(isClick ? step.click : step.hover, 'point', seconds);
			await this.mouse(at, isClick);
			return several(at);
		}
		if ('fill' in step) {
			const at = await this.ready(step.fill, 'edit', seconds);
			if (at.kind === 'value') {
				await this.evaluate(pageCall(setValue, step.fill, step.with));
			} else if (at.kind === 'text' || at.kind === 'editable') {
				await this.evaluate(pageCall(focusText, step.fill));
				await (step.with ? this.send('Input.insertText', { text: step.with }) : this.press('Delete'));
			} else {
				throw new Error(`${step.fill} is not a text field.${at.kind === 'select' ? ' Use "select" for a dropdown.' : ''}`);
			}
			return several(at);
		}
		if ('select' in step) {
			const at = await this.ready(step.select, 'point', seconds);
			if (at.kind !== 'select') {
				// A dropdown made of ordinary elements
				await this.mouse(at, true);
				await this.mouse(await this.ready(`option=${step.option}`, 'point', seconds), true);
				return several(at);
			}
			let choices: string[] = [];
			const done = await this.until(seconds, async () => {
				const result = await this.evaluate<string[] | true>(pageCall(setValue, step.select, step.option));
				choices = result === true ? [] : result;
				return result === true || undefined;
			});
			if (!done) {
				throw new Error(`"${step.option}" is not in the list. It has: ${choices.slice(0, 15).join(', ') || 'nothing'}.`);
			}
			return several(at);
		}
		if ('press' in step) {
			await this.press(step.press);
		} else if ('waitFor' in step) {
			await this.ready(step.waitFor, 'see', seconds);
		} else if ('waitUntilGone' in step) {
			const isGone = await this.until(seconds, async () => (await this.evaluate<Probe>(pageCall(probe, step.waitUntilGone, 'see'))).problem ? true : undefined);
			if (!isGone) {
				throw new Error(`${step.waitUntilGone} was still there after ${seconds} s.`);
			}
		} else if ('goto' in step) {
			await this.goto(new URL(step.goto, await this.evaluate<string>('location.href')).href, step.timeout);
		} else if ('wait' in step) {
			for (const end = Date.now() + step.wait * 1000; Date.now() < end;) {
				await this.pause(Math.min(200, Math.max(1, end - Date.now())));
			}
		} else if ('dispatch' in step) {
			await this.store('dispatch', { type: step.dispatch, payload: step.payload }, seconds);
		} else if ('loadState' in step) {
			await this.store('load', Object.entries(states.read(step.loadState)).map(([key, value]) => [[key], value]), seconds);
		} else if ('setState' in step) {
			await this.store('load', Object.entries(step.setState).map(([path, value]) => [parsePath(path), value]), seconds);
		} else {
			const json = await this.until(seconds, () => this.readState());
			if (json === undefined) {
				throw new Error('No Redux store was found on this page.');
			}
			states.write(step.saveState, json);
		}
		return undefined;
	}

	async screenshot(): Promise<Buffer> {
		const { data } = await this.send<{ data: string }>('Page.captureScreenshot', { format: 'png' });
		return Buffer.from(data, 'base64');
	}

	/** Lets go of the page and leaves it as it is. */
	async release() {
		this.stopListening();
		if (!this.isClosed && this.browser.isOpen) {
			await this.browser.send('Target.detachFromTarget', { sessionId: this.sessionId }).catch(() => undefined);
		}
	}
}

export class StepError extends Error {
	constructor(message: string, readonly path: number[], readonly step: string) {
		super(message);
	}
}

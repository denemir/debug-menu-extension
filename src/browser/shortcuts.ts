import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { addNamed, pathContext } from '../config';
import { resolvePath } from '../paths';
import { normalizeAddress } from '../presets';
import { Runner, shellExecution } from '../runner';
import { checkServer } from '../servers';
import { BrowserCommand, BrowserResult, BrowserShortcutDef, BrowserState, BrowserStep, OptionsView, Origin, ServerView } from '../shared';
import { Browser, findBrowser, openBrowser } from './cdp';
import { describeStep, fillIn, parsePath } from './definition';
import { installRecorder, pageCall, useStore } from './page';
import { StoreWatch, WatchTarget } from './storeWatch';
import { States, StepError, Tab } from './tab';
import { dim, green, red, RunTerminal, yellow } from './terminal';

type Shortcut = BrowserShortcutDef & { origin: Origin };
type Kind = 'window' | 'background';

export const runId = (name: string) => `browser:${name}`;
const secretKey = (shortcut: string, arg: string) => `browser:${shortcut}:${arg}`;
/** How long a hidden browser waits for another run. A failed page stays open this long for the dev tools. */
const IDLE = 5 * 60_000;

/** Runs, records and keeps track of browser shortcuts. */
export class BrowserShortcuts implements vscode.Disposable {
	private readonly browsers = new Map<Kind, Promise<Browser>>();
	private readonly terminals = new Map<string, vscode.Terminal>();
	private readonly failedPages = new Map<string, { browser: Browser; targetId: string; kind: Kind; isConnected: boolean }>();
	private idleTimer?: NodeJS.Timeout;
	private hiddenRuns = 0;
	private recording?: { finish(save: boolean): Promise<void> };
	private state: BrowserState = { results: {}, states: [], remembered: [] };
	private readonly folder: string;
	private shortcuts: Shortcut[] = [];

	constructor(
		private readonly runner: Runner, private readonly secrets: vscode.SecretStorage, storage: string, readonly store: StoreWatch,
		private readonly publish: (browser: BrowserState) => void,
	) {
		this.folder = path.join(storage, 'browser');
	}

	private update(change: Partial<BrowserState>) {
		this.state = { ...this.state, ...change };
		this.publish(this.state);
	}

	async configure(options: OptionsView) {
		this.shortcuts = options.browserShortcuts;
		await this.refresh();
	}

	private async refresh() {
		const secrets = this.shortcuts.flatMap(s => s.args.filter(a => a.secret).map(a => [s.name, secretKey(s.name, a.name)]));
		const saved = await Promise.all(secrets.map(async ([name, key]) => await this.secrets.get(key) !== undefined ? [name] : []));
		this.update({ remembered: [...new Set(saved.flat())], states: this.listStates() });
	}

	// --- Running ---

	async run(name: string, given: Record<string, string> = {}, confirmFirst = false, reveal: 'always' | 'silent' | 'never' = 'always'): Promise<boolean> {
		const shortcut = this.shortcuts.find(s => s.name === name);
		if (!shortcut) {
			throw new Error(`There is no browser shortcut called "${name}".`);
		}
		const id = runId(name);
		if (this.runner.isRunning(id)) {
			return false;
		}
		if (confirmFirst && await vscode.window.showWarningMessage(`Run "${name}"?`, { modal: true }, 'Run') !== 'Run') {
			return false;
		}
		const abort = new AbortController();
		const terminal = new RunTerminal(() => abort.abort());
		this.terminals.get(name)?.dispose();
		this.runner.begin(id, () => abort.abort());
		const window = vscode.window.createTerminal({ name: `${name} (browser)`, iconPath: new vscode.ThemeIcon('globe'), pty: terminal });
		this.terminals.set(name, window);
		if (reveal === 'always') {
			window.show(true);
		}
		await this.forgetFailure(name);

		const started = Date.now();
		// Stops waiting for an answer or a command as soon as the user cancels
		const cancelled = new Promise<never>((_, reject) => abort.signal.addEventListener('abort', () => reject(new Error('Stopped'))));
		cancelled.catch(() => undefined);
		let secrets: string[] = [];
		try {
			const args = await Promise.race([this.collectArgs(shortcut, given, terminal, () => window.show()), cancelled]);
			secrets = shortcut.args.filter(a => a.secret).map(a => args[a.name]).filter(Boolean);
			for (const command of fillIn(shortcut.commands, args)) {
				await Promise.race([this.runCommand(command, terminal, abort.signal), cancelled]);
			}
			await this.drive(shortcut, args, terminal, abort.signal);
			const seconds = `${((Date.now() - started) / 1000).toFixed(1)} s`;
			terminal.print(green(`\nDone in ${seconds}.`));
			this.setResult(name, { ok: true, text: `Finished in ${seconds}` });
			this.runner.end(id, 0);
			vscode.window.setStatusBarMessage(`$(check) ${name} finished in ${seconds}`, 6000);
			return true;
		} catch (e) {
			if (abort.signal.aborted) {
				terminal.print(yellow('\nStopped.'));
				this.runner.end(id);
				return false;
			}
			const hide = (text: string) => secrets.reduce((t, secret) => t.split(secret).join('•••'), text);
			const message = hide((e as Error).message);
			const failure = e instanceof RunError ? e.details : {};
			const errors = failure.errors?.map(hide) ?? [];
			terminal.print(red(`\n${message}`));
			errors.forEach(error => terminal.print(red(`  console: ${error.replace(/\n/g, '\n    ')}`)));
			if (failure.screenshot) {
				terminal.print(dim(`Screenshot: ${failure.screenshot}`));
			}
			this.setResult(name, { ok: false, text: message, step: failure.step, errors, screenshot: !!failure.screenshot, inspectable: this.failedPages.has(name) });
			this.runner.end(id, 1);
			if (reveal !== 'never') {
				window.show(true);
			}
			if (shortcut.devTools && this.failedPages.has(name)) {
				await this.openDevTools(name).catch(error => terminal.print(red((error as Error).message)));
			}
			void this.offerHelp(name, message);
			return false;
		}
	}

	private async offerHelp(name: string, message: string) {
		const { screenshot, inspectable } = this.state.results[name] ?? {};
		const isOpen = this.shortcuts.find(s => s.name === name)?.devTools;
		const picked = await vscode.window.showErrorMessage(`${name}: ${message}`, ...screenshot ? ['Show Screenshot'] : [], ...inspectable && !isOpen ? ['Open Dev Tools'] : []);
		if (picked === 'Show Screenshot') {
			await this.openScreenshot(name);
		} else if (picked) {
			await this.openDevTools(name).catch(e => vscode.window.showErrorMessage(`Debug Menu: ${(e as Error).message}`));
		}
	}

	private setResult(name: string, result: BrowserResult) {
		this.update({ results: { ...this.state.results, [name]: result } });
	}

	private async collectArgs({ name, args }: Shortcut, given: Record<string, string>, terminal: RunTerminal, show: () => void) {
		const values: Record<string, string> = {};
		const typed: [key: string, value: string][] = [];
		for (const arg of args) {
			const key = secretKey(name, arg.name);
			const known = given[arg.name] || arg.default || (arg.secret ? await this.secrets.get(key) : undefined);
			if (known !== undefined && arg.options && !arg.options.some(o => o.value === known)) {
				terminal.print(yellow(`"${known}" is not one of the options for ${arg.label ?? arg.name}.`));
			} else if (known !== undefined) {
				values[arg.name] = known;
				continue;
			}
			show();
			values[arg.name] = await terminal.ask(arg);
			if (arg.secret) {
				typed.push([key, values[arg.name]]);
			}
		}
		if (typed.length && await terminal.confirm('Remember this for next time? It is kept in your system\'s password store.')) {
			await Promise.all(typed.map(([key, value]) => this.secrets.store(key, value)));
			await this.refresh();
		}
		return values;
	}

	private async runCommand({ command, cwd, waitFor, timeout }: BrowserCommand, terminal: RunTerminal, signal: AbortSignal) {
		const address = waitFor === undefined ? undefined : normalizeAddress(waitFor);
		if (waitFor !== undefined && !address) {
			throw new Error(`"${waitFor}" is not an address or port to wait for.`);
		}
		const isUp = async () => address !== undefined && (await checkServer(address)).status === 'up';
		if (await isUp()) {
			terminal.print(dim(`${address} is already running.`));
			return;
		}
		const folder = cwd === undefined ? undefined : resolvePath(cwd, pathContext());
		if (cwd !== undefined && !folder) {
			throw new Error(`The folder "${cwd}" was not found.`);
		}
		terminal.print(`Running ${command}`);
		const id = `browser-command:${command}`;
		if (!this.runner.isRunning(id)) {
			await this.runner.run({ id, name: command, execution: shellExecution(command, folder ?? pathContext().folders[0]) }, '', 'silent');
		}
		const end = Date.now() + (timeout ?? 180) * 1000;
		while (!signal.aborted) {
			if (address && await isUp()) {
				terminal.print(green(`${address} is up.`));
				return;
			}
			if (!this.runner.isRunning(id)) {
				const code = this.runner.exitCode(id);
				if (!address && code === 0) {
					return;
				}
				throw new Error(address ? `"${command}" ended before ${address} was up. Its terminal shows why.` : `"${command}" failed. Its terminal shows why.`);
			}
			if (Date.now() > end) {
				throw new Error(address ? `${address} was not up after ${timeout ?? 180} s.` : `"${command}" was still running after ${timeout ?? 180} s. For a command that keeps running, add "waitFor" with the address it starts.`);
			}
			await new Promise(resolve => setTimeout(resolve, 300));
		}
	}

	/** Opens the page and carries out the steps. */
	private async drive(shortcut: Shortcut, args: Record<string, string>, terminal: RunTerminal, signal: AbortSignal) {
		const kind: Kind = shortcut.show ? 'window' : 'background';
		const url = shortcut.url && normalizeAddress(fillIn(shortcut.url, args));
		if (shortcut.url && !url) {
			throw new Error(`"${fillIn(shortcut.url, args)}" is not an address.`);
		}
		const browser = shortcut.connect ? await connectTo(shortcut.connect) : await this.browser(kind);
		if (kind === 'background') {
			this.hiddenRuns++;
		}
		let tab: Tab | undefined;
		let keep = false;
		try {
			const pages = kind === 'window' ? await browser.pages() : [];
			const open = url ? pages.find(p => URL.canParse(p.url) && new URL(p.url).origin === new URL(url).origin) ?? pages.find(p => p.url === 'about:blank')
				: pages.find(p => /^https?:/.test(p.url));
			if (!url && !open) {
				throw new Error(`The browser on port ${shortcut.connect} has no page open.`);
			}
			const targetId = open?.targetId ?? (await browser.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank' })).targetId;
			tab = await Tab.open(browser, targetId, signal);
			if (kind === 'window') {
				await browser.send('Target.activateTarget', { targetId });
			}
			if (url) {
				terminal.print(`Opening ${url}`);
				await tab.goto(url);
			}
			await tab.run(fillIn(shortcut.steps, args), this.states, (at, step, { ok, ms, note }) =>
				terminal.print(`${'  '.repeat(at.length - 1)}${ok ? green('✓') : red('✗')} ${at.join('.')} ${describeStep(step)} ${dim(`${ms} ms${note ? `, ${note}` : ''}`)}`), shortcut.steps);
		} catch (e) {
			if (!tab || signal.aborted || !browser.isOpen) {
				throw e;
			}
			const image = await tab.screenshot().catch(() => undefined);
			const screenshot = image && path.join(this.folder, 'screenshots', `${fileName(shortcut.name)}.png`);
			if (screenshot) {
				fs.mkdirSync(path.dirname(screenshot), { recursive: true });
				fs.writeFileSync(screenshot, image);
			}
			this.failedPages.set(shortcut.name, { browser, targetId: tab.targetId, kind, isConnected: !!shortcut.connect });
			keep = true;
			throw new RunError(e as Error, { step: e instanceof StepError ? e.path : undefined, errors: tab.errors.slice(-10), screenshot });
		} finally {
			await tab?.release();
			if (kind === 'background') {
				this.hiddenRuns--;
				if (tab && !keep && browser.isOpen) {
					await browser.send('Target.closeTarget', { targetId: tab.targetId }).catch(() => undefined);
				}
				this.closeWhenIdle();
			}
			if (shortcut.connect && !keep) {
				browser.disconnect();
			}
		}
	}

	private browser(kind: Kind): Promise<Browser> {
		clearTimeout(this.idleTimer);
		const known = this.browsers.get(kind);
		if (known) {
			return known;
		}
		const config = vscode.workspace.getConfiguration('debugMenu');
		const program = findBrowser(config.get<string>('browserPath'));
		if (!program) {
			throw new Error('Chrome, Chromium or Edge was not found. Install one, or set "debugMenu.browserPath".');
		}
		const opening = openBrowser(program, path.join(this.folder, kind), kind === 'background', config.get<string[]>('browserArguments', []));
		this.browsers.set(kind, opening);
		const forget = () => {
			if (this.browsers.get(kind) === opening) {
				this.browsers.delete(kind);
			}
		};
		opening.then(browser => browser.onClose(forget), forget);
		return opening;
	}

	private closeWhenIdle() {
		clearTimeout(this.idleTimer);
		this.idleTimer = setTimeout(() => void this.closeHidden(), IDLE);
	}

	/** The window that shortcuts run in, which is started if needed. */
	windowBrowser(): Promise<Browser> {
		return this.browser('window');
	}

	async closeWindow(): Promise<void> {
		const browser = await this.browsers.get('window');
		await browser?.send('Browser.close').catch(() => undefined);
	}

	/** Closes the hidden browser. A window belongs to the user and stays. */
	async closeHidden(force = false): Promise<void> {
		clearTimeout(this.idleTimer);
		const browser = await this.browsers.get('background')?.catch(() => undefined);
		if (browser?.isOpen && !this.hiddenRuns) {
			const pages = await browser.pages();
			if (!force && pages.some(p => p.attached)) {
				return this.closeWhenIdle(); // Someone is looking at it in the dev tools
			}
			// Another VS Code window may be using it too
			const own = new Set([...this.failedPages.values()].map(p => p.targetId));
			const isShared = pages.some(p => p.url !== 'about:blank' && !own.has(p.targetId));
			await (isShared ? browser.disconnect() : browser.send('Browser.close').catch(() => undefined));
		}
	}

	// --- After a failure ---

	private async forgetFailure(name: string) {
		const page = this.failedPages.get(name);
		this.failedPages.delete(name);
		if (page?.isConnected) {
			page.browser.disconnect();
		}
		if (page?.kind === 'background' && page.browser.isOpen) {
			await page.browser.send('Target.closeTarget', { targetId: page.targetId }).catch(() => undefined);
		}
	}

	/** Opens the dev tools on the page as it was when the run failed. */
	async openDevTools(name: string): Promise<void> {
		const page = this.failedPages.get(name);
		if (!page?.browser.isOpen || !(await page.browser.pages()).some(p => p.targetId === page.targetId)) {
			throw new Error('That page is no longer open. Run the shortcut again.');
		}
		if (page.kind === 'window') {
			// Older browsers don't have this
			const opened = await page.browser.send('Target.openDevTools', { targetId: page.targetId }).then(() => true, () => false);
			if (opened) {
				return;
			}
		}
		this.closeWhenIdle();
		const window = page.kind === 'window' ? page.browser : await this.windowBrowser();
		const { targetId } = await window.send<{ targetId: string }>('Target.createTarget', {
			url: `devtools://devtools/bundled/inspector.html?ws=127.0.0.1:${page.browser.port}/devtools/page/${page.targetId}&panel=console`,
		});
		await window.send('Target.activateTarget', { targetId });
	}

	async openScreenshot(name: string): Promise<void> {
		await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(path.join(this.folder, 'screenshots', `${fileName(name)}.png`)), vscode.ViewColumn.Active);
	}

	async forgetSecrets(name: string): Promise<void> {
		const args = this.shortcuts.find(s => s.name === name)?.args.filter(a => a.secret) ?? [];
		await Promise.all(args.map(a => this.secrets.delete(secretKey(name, a.name))));
		await this.refresh();
	}

	// --- Saved states ---

	private stateFile = (name: string) => path.join(this.folder, 'states', `${fileName(name)}.json`);

	private listStates(): string[] {
		try {
			return fs.readdirSync(path.join(this.folder, 'states')).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)).sort();
		} catch {
			return [];
		}
	}

	private readonly states: States = {
		read: name => {
			const own = this.stateFile(name);
			const file = fs.existsSync(own) ? own : resolvePath(name, pathContext());
			if (!file) {
				throw new Error(`There is no saved state or file called "${name}".`);
			}
			let data: unknown;
			try {
				data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
			} catch (e) {
				throw new Error(`The state "${name}" is not valid JSON: ${(e as Error).message}`);
			}
			if (typeof data !== 'object' || data === null || Array.isArray(data)) {
				throw new Error(`The state "${name}" must be an object with your store's slices.`);
			}
			return data;
		},
		write: (name, json) => {
			fs.mkdirSync(path.dirname(this.stateFile(name)), { recursive: true });
			// A store can hold login tokens, so only this user may read it
			fs.writeFileSync(this.stateFile(name), json, { mode: 0o600 });
			this.update({ states: this.listStates() });
		},
	};

	/** The open pages with a Redux store: in the shortcuts' window, and in the browsers that the user lets us connect to. */
	private async findStores(): Promise<WatchTarget[]> {
		const configured = vscode.workspace.getConfiguration('debugMenu').get<number>('browserPort');
		const ports = [...new Set([...configured ? [configured] : [], ...this.shortcuts.flatMap(s => s.connect ?? [])])];
		const browsers = await Promise.all([openWindow(path.join(this.folder, 'window')), ...ports.map(port => connectTo(port).catch(() => undefined))]);
		const found: WatchTarget[] = [];
		for (const browser of browsers.filter(b => b !== undefined)) {
			const before = found.length;
			for (const page of (await browser.pages()).filter(p => /^https?:/.test(p.url))) {
				const tab = await Tab.open(browser, page.targetId, new AbortController().signal);
				const { ok } = await tab.evaluate<{ ok: boolean }>(pageCall(useStore, 'has')).catch(() => ({ ok: false }));
				await tab.release();
				if (ok) {
					found.push({ browser, targetId: page.targetId, label: `${page.title || 'Untitled'} · ${page.url}` });
				}
			}
			if (found.length === before) {
				browser.disconnect();
			}
		}
		return found;
	}

	private async pickStore(found: WatchTarget[], placeHolder: string): Promise<WatchTarget | undefined> {
		const picked = found.length > 1 ? await vscode.window.showQuickPick(found.map(page => ({ label: page.label, page })), { placeHolder }) : { page: found[0] };
		new Set(found.map(f => f.browser)).forEach(browser => browser !== picked?.page?.browser && browser.disconnect());
		return picked?.page;
	}

	async saveState(): Promise<void> {
		const found = await this.findStores();
		if (!found.length) {
			throw new Error('No open page with a Redux store was found. Run a shortcut that shows its window first, or set "debugMenu.browserPort" to use your own browser.');
		}
		const page = await this.pickStore(found, 'Save the state of which page?');
		if (!page) {
			return;
		}
		try {
			const name = (await vscode.window.showInputBox({
				title: 'Save the store state', prompt: 'Name. Saving under an existing name replaces it.', validateInput: text => text.trim() ? undefined : 'Enter a name.',
			}))?.trim();
			if (name) {
				const tab = await Tab.open(page.browser, page.targetId, new AbortController().signal);
				const json = await tab.readState();
				await tab.release();
				if (!json) {
					throw new Error('The page no longer has a store.');
				}
				this.states.write(name, json);
				vscode.window.showInformationMessage(`Saved. Add { "loadState": "${fileName(name)}" } to a shortcut's steps to use it.`);
			}
		} finally {
			page.browser.disconnect();
		}
	}

	/** Shows the store of an open page. Offers to open the app, or to connect to a browser, when there is none. */
	async watchStore(servers: ServerView[]): Promise<void> {
		const found = await this.findStores();
		if (found.length) {
			const page = await this.pickStore(found, 'Watch the store of which page?');
			return page && this.store.start(page);
		}
		const title = 'Watch the store';
		const own = { label: '$(plug) Connect to a browser I started…', detail: 'It has to be started with --remote-debugging-port' };
		const picked = await vscode.window.showQuickPick([{ label: '$(window) Open my app in a new window…', detail: 'With the profile that browser shortcuts use' }, own],
			{ title, placeHolder: 'No open page with a store was found' });
		if (picked === own) {
			const port = Number(await vscode.window.showInputBox({
				title, prompt: 'The number after --remote-debugging-port=', value: '9222', validateInput: text => /^\d{2,5}$/.test(text) && Number(text) < 65536 ? undefined : 'Enter a port, such as 9222.',
			}));
			if (port) {
				const browser = await connectTo(port);
				const page = (await browser.pages()).find(p => /^https?:/.test(p.url));
				if (!page) {
					browser.disconnect();
					throw new Error('That browser has no page open.');
				}
				await vscode.workspace.getConfiguration('debugMenu').update('browserPort', port, vscode.ConfigurationTarget.Global);
				await this.store.start({ browser, targetId: page.targetId, label: `${page.title} · ${page.url}` });
			}
			return;
		}
		const url = picked && await this.askForUrl(title, servers);
		if (url) {
			const window = await this.windowBrowser();
			const { targetId } = await window.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank' });
			// Its own connection, so that it can be closed without affecting shortcuts
			await this.store.start({ browser: await Browser.connect(window.port), targetId, label: url });
			const tab = await Tab.open(window, targetId, new AbortController().signal);
			await tab.goto(url).finally(() => tab.release());
		}
	}

	async trackPath(): Promise<void> {
		const text = await vscode.window.showInputBox({
			title: 'Track part of the store', prompt: 'Path in the store', placeHolder: 'orders.list[0].title', validateInput: value => {
				try {
					parsePath(value);
					return undefined;
				} catch (e) {
					return (e as Error).message;
				}
			},
		});
		if (text) {
			await this.store.pin(text);
		}
	}

	async openState(name: string): Promise<void> {
		await vscode.window.showTextDocument(vscode.Uri.file(this.stateFile(name)));
	}

	async deleteState(name: string): Promise<void> {
		if (await vscode.window.showWarningMessage(`Delete the saved state "${name}"?`, { modal: true }, 'Delete') === 'Delete') {
			fs.rmSync(this.stateFile(name), { force: true });
			this.update({ states: this.listStates() });
		}
	}

	// --- Creating ---

	private async askForUrl(title: string, servers: ServerView[]): Promise<string | undefined> {
		const other = { label: '$(edit) Another address…', description: '' };
		const known = servers.filter(s => s.web).map(s => ({ label: s.name, description: s.url }));
		const picked = known.length ? await vscode.window.showQuickPick([...known, other], { title, placeHolder: 'Which app?' }) : other;
		const url = picked === other ? await vscode.window.showInputBox({
			title, prompt: 'Address or port of your app', value: 'http://localhost:3000', validateInput: text => normalizeAddress(text) ? undefined : 'Enter an address such as http://localhost:3000.',
		}) : picked?.description;
		return url && normalizeAddress(url);
	}

	private async askForNew(title: string, servers: ServerView[]): Promise<{ name: string; url: string } | undefined> {
		const url = await this.askForUrl(title, servers);
		const name = url && await vscode.window.showInputBox({
			title, prompt: 'Name of the shortcut',
			validateInput: text => !text.trim() ? 'Enter a name.' : this.shortcuts.some(s => s.name === text.trim()) ? 'You already have one with this name.' : undefined,
		});
		return url && name ? { name: name.trim(), url } : undefined;
	}

	/** Adds a small example for the user to change. */
	async create(servers: ServerView[]): Promise<void> {
		const base = await this.askForNew('New browser shortcut', servers);
		if (base) {
			await addNamed('browserShortcuts', { ...base, show: true, steps: [{ waitFor: 'text*=Welcome' }, { click: 'text=Save' }] }, vscode.ConfigurationTarget.Global);
			await openSettings('user');
		}
	}

	/** Opens the app in a window and turns what the user does there into a shortcut. */
	async record(servers: ServerView[]): Promise<void> {
		if (this.recording) {
			return;
		}
		const base = await this.askForNew('Record a browser shortcut', servers);
		if (!base) {
			return;
		}
		const steps: BrowserStep[] = [];
		const browser = await this.windowBrowser();
		const { targetId } = await browser.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank' });
		const tab = await Tab.open(browser, targetId, new AbortController().signal);
		const show = () => this.update({ recording: { name: base.name, steps: steps.map(describeStep) } });
		let usesPassword = false;
		const stopListening = browser.onEvent(({ method, params, sessionId }) => {
			if (method === 'Runtime.bindingCalled' && sessionId === tab.sessionId && params.name === '__debugMenuRecord') {
				const { secret, ...step } = JSON.parse(String(params.payload));
				usesPassword ||= !!secret;
				steps.push(secret ? { ...step, with: '${password}' } : step);
				show();
			} else if (method === 'Target.detachedFromTarget' && params.sessionId === tab.sessionId) {
				void finish(true);
			}
		});
		const finish = async (save: boolean) => {
			if (!this.recording) {
				return;
			}
			this.recording = undefined;
			stopListening();
			this.update({ recording: undefined });
			await tab.release();
			if (save && steps.length) {
				await addNamed('browserShortcuts', { ...base, show: true, args: usesPassword ? [{ name: 'password', label: 'Password', secret: true }] : undefined, steps }, vscode.ConfigurationTarget.Global);
			}
		};
		browser.onClose(() => void finish(true));
		this.recording = { finish };
		show();
		try {
			await tab.send('Runtime.addBinding', { name: '__debugMenuRecord' });
			await tab.send('Page.addScriptToEvaluateOnNewDocument', { source: pageCall(installRecorder) });
			await browser.send('Target.activateTarget', { targetId });
			await tab.goto(base.url);
		} catch (e) {
			await finish(false);
			throw e;
		}
	}

	async stopRecording(save: boolean): Promise<void> {
		await this.recording?.finish(save);
	}

	/** Opens the place where a shortcut is defined. */
	async edit(name: string, presets?: string): Promise<void> {
		const origin = this.shortcuts.find(s => s.name === name)?.origin ?? 'user';
		if (origin === 'preset' && presets) {
			await vscode.window.showTextDocument(vscode.Uri.file(presets));
		} else {
			await openSettings(origin);
		}
	}

	dispose() {
		clearTimeout(this.idleTimer);
		this.terminals.forEach(terminal => terminal.dispose());
		void this.store.stop();
	}
}

class RunError extends Error {
	constructor(cause: Error, readonly details: { step?: number[]; errors?: string[]; screenshot?: string }) {
		super(cause instanceof StepError ? `Step ${cause.path.join('.')} (${cause.step}) failed. ${cause.message}` : cause.message);
	}
}

const fileName = (name: string) => name.trim().replace(/[<>:"/\\|?*]|^\.+/g, '_');

async function openSettings(origin: Origin) {
	await vscode.commands.executeCommand(origin === 'workspace' ? 'workbench.action.openWorkspaceSettingsFile' : 'workbench.action.openSettingsJson',
		{ revealSetting: { key: 'debugMenu.browserShortcuts', edit: false } });
}

async function connectTo(port: number): Promise<Browser> {
	try {
		return await Browser.connect(port);
	} catch {
		throw new Error(`No browser is listening on port ${port}. Add --remote-debugging-port=${port} to the command that starts it, along with a --user-data-dir of its own.`);
	}
}

/** The shortcuts' own window, if it is open. */
async function openWindow(profile: string): Promise<Browser | undefined> {
	try {
		const [port, endpoint] = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n');
		return await Browser.connect(Number(port), endpoint.trim());
	} catch {
		return undefined;
	}
}

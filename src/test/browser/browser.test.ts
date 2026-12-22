import * as assert from 'assert';
import { buildSync } from 'esbuild';
import * as fs from 'fs';
import * as http from 'http';
import { AddressInfo } from 'net';
import * as os from 'os';
import * as path from 'path';
import * as vm from 'vm';
import * as vscode from 'vscode';
import { Browser, findBrowser, openBrowser } from '../../browser/cdp';
import { describeStep, fillIn, formatPath, parsePath, toBrowserShortcut } from '../../browser/definition';
import { pageCall, readStore } from '../../browser/page';
import { Tab } from '../../browser/tab';
import { RunTerminal } from '../../browser/terminal';
import type { Controller } from '../../controller';
import type { BrowserStep, StoreNode } from '../../shared';

suite('Browser shortcut definitions', () => {
	const problem = (value: unknown) => {
		try {
			toBrowserShortcut(value);
			return '';
		} catch (e) {
			return (e as Error).message;
		}
	};
	const base = { name: 'A', url: 'localhost:3000' };

	test('Reads a full definition', () => {
		const def = toBrowserShortcut({
			...base, args: [{ name: 'user', options: ['admin', { label: 'Tester', value: 'qa' }], default: 'admin' }, { name: 'pw', secret: true }],
			commands: ['yarn build', { command: 'yarn start', waitFor: 3000 }],
			steps: [{ ifShown: 'text=Log in', steps: [{ fill: 'label=User', with: '${user}' }, { fill: '#pw', with: '${pw}' }] }],
		});
		assert.deepStrictEqual(def.args[0].options, [{ label: 'admin', value: 'admin' }, { label: 'Tester', value: 'qa' }]);
		assert.deepStrictEqual(def.commands.map(c => [c.command, c.waitFor]), [['yarn build', undefined], ['yarn start', '3000']]);
		assert.strictEqual(def.show, false);
		assert.strictEqual(toBrowserShortcut({ name: 'B', connect: 9222, steps: [] }).show, true);
		const [step] = fillIn(def.steps, { user: 'qa', pw: 'x${user}' }) as Extract<BrowserStep, { ifShown: string }>[];
		// A value that looks like an argument is left alone
		assert.deepStrictEqual(step.steps, [{ fill: 'label=User', with: 'qa' }, { fill: '#pw', with: 'x${user}' }]);
		assert.strictEqual(describeStep({ fill: 'label=Password', with: '${pw}' }), 'Enter "${pw}" in Password');
	});

	test('Says what is wrong', () => {
		assert.match(problem({ name: 'A', steps: [] }), /"url"/);
		assert.match(problem({ ...base, steps: [{ click: 'a' }, { clik: 'b' }] }), /^Step 2 must do exactly one of/);
		assert.match(problem({ ...base, steps: [{ ifShown: 'a', steps: [{ fill: 'b' }] }] }), /^Step 1, step 1: "fill" also needs "with"/);
		assert.match(problem({ ...base, steps: [{ goto: '/${nope}' }] }), /\$\{nope\} is used/);
		assert.match(problem({ ...base, args: [{ name: 'pw', secret: true, default: 'x' }] }), /readable in the settings/);
		assert.match(problem({ ...base, args: [{ name: 'pw', secret: true }], commands: ['login ${pw}'] }), /only be used in steps/);
	});

	test('Reads store paths', () => {
		assert.deepStrictEqual(parsePath('orders.list[0].title'), ['orders', 'list', '0', 'title']);
		assert.deepStrictEqual(parsePath('a["x.y"].b'), ['a', 'x.y', 'b']);
		for (const path of ['orders.list[0].title', 'a["x.y"].b', '["a\\"b"]']) {
			assert.strictEqual(formatPath(parsePath(path)), path);
		}
		assert.throws(() => parsePath('a..b'), /not a store path/);
		assert.match(problem({ ...base, steps: [{ setState: {} }] }), /needs values by path/);
		assert.match(problem({ ...base, steps: [{ setState: { 'a[': 1 } }] }), /not a store path/);
	});

	test('Asks for arguments in the terminal', async () => {
		let output = '';
		const terminal = new RunTerminal(() => output += '<cancel>');
		terminal.onDidWrite(text => output += text);
		terminal.open();
		const server = terminal.ask({ name: 'server', label: 'Server', options: [{ label: 'Local', value: 'l' }, { label: 'Staging', value: 's' }] });
		terminal.handleInput('9\r');
		await new Promise(resolve => setTimeout(resolve));
		terminal.handleInput('2\r');
		assert.strictEqual(await server, 's');
		const password = terminal.ask({ name: 'pw', secret: true });
		for (const key of ['h', 'i', 'x', '\x7f', '\r']) {
			terminal.handleInput(key);
		}
		assert.strictEqual(await password, 'hi');
		assert.ok(output.includes('  2. Staging') && output.includes('pw: •••') && !output.includes('hi'));
		terminal.handleInput('\x03');
		assert.ok(output.endsWith('<cancel>'));
	});
});

suite('Store changes', () => {
	/** Runs readStore on two states, given as code, in a world of their own like a page's. */
	const compare = (before: string, now: string) => {
		const read = pageCall(readStore, { pins: [], open: ['all|'], onlyChanges: true, force: true, reset: false });
		return vm.runInNewContext(`let state = ${before}; const window = { __debugMenuStores: [{ getState: () => state }] }; ${read}; state = ${now}; ${read}`).root as StoreNode;
	};

	test('Compares list items by their id', () => {
		const [a, b, c] = ['a', 'b', 'c'].map(id => ({ id, done: false }));
		const root = compare(`(${JSON.stringify({ list: [a, b] })})`, `(${JSON.stringify({ list: [c, a] })})`);
		assert.deepStrictEqual({ ...root.counts }, { added: 1, removed: 1, changed: 0 });
	});

	test('Copes with a very large store', () => {
		const started = Date.now();
		const root = compare('Object.fromEntries(Array.from({ length: 50000 }, (_, i) => ["k" + i, { i }]))', 'Object.fromEntries(Array.from({ length: 50000 }, (_, i) => ["k" + i, { i: i + 1 }]))');
		assert.ok(root.partial);
		assert.strictEqual(root.children?.length, 200);
		assert.strictEqual(root.hidden, 49800);
		assert.ok(Date.now() - started < 5000);
	});
});

suite('Browser shortcuts in a browser', function () {
	this.timeout(60_000);
	const program = findBrowser();
	const extra = ['--headless=new', ...(process.env.DEBUG_MENU_BROWSER_ARGS ?? '').split(' ').filter(Boolean)];
	const settings = () => vscode.workspace.getConfiguration('debugMenu');
	let controller: Controller;
	let server: http.Server;
	let url: string;
	let temp: string;
	const { showErrorMessage, showQuickPick, showInputBox, showInformationMessage } = vscode.window;

	const until = async (what: string, check: () => unknown) => {
		for (let i = 0; i < 200; i++) {
			if (await check()) {
				return;
			}
			await new Promise(resolve => setTimeout(resolve, 100));
		}
		assert.fail(`Timed out waiting for ${what}`);
	};
	const define = async (...shortcuts: object[]) => {
		await settings().update('browserShortcuts', shortcuts, vscode.ConfigurationTarget.Global);
		await controller.reload();
		assert.deepStrictEqual(controller.state.options.browserProblems, []);
	};
	const login: BrowserStep = { ifShown: 'text=Log in', steps: [
		{ fill: 'label=User name', with: '${user}' }, { fill: 'label=Password', with: '${password}' }, { press: 'Enter' }] };
	const args = [{ name: 'user', options: ['admin', 'tester'] }, { name: 'password', secret: true }];
	const createOrder: BrowserStep[] = [
		{ click: 'text=New order' }, { fill: 'placeholder=Title', with: 'Lamp' }, { select: 'label=Size', option: 'Large' }, { select: 'testid=color', option: 'Blue' },
		{ fill: 'label=Due', with: '2026-12-24' }, { click: 'label=Gift' }, { click: 'text=Save order' }, { waitUntilGone: 'text*=Saving' },
		{ waitFor: '#orders >> text=Lamp / l / Blue / 2026-12-24 / gift' }];
	const given = { user: 'tester', password: 'hunter2' };
	const result = (name: string) => controller.state.browser.results[name];

	suiteSetup(async function () {
		if (!program) {
			return this.skip();
		}
		temp = fs.mkdtempSync(path.join(os.tmpdir(), 'debug-menu-browser-'));
		const root = path.join(__dirname, '..', '..', '..');
		const bundle = buildSync({
			entryPoints: [path.join(root, 'test-fixtures', 'browser-app', 'app.js')], bundle: true, write: false, define: { 'process.env.NODE_ENV': '"development"' },
		}).outputFiles[0].text;
		server = http.createServer((request, response) => {
			const isScript = request.url === '/app.js';
			response.writeHead(200, { 'Content-Type': isScript ? 'text/javascript' : 'text/html; charset=utf-8' });
			response.end(isScript ? bundle : '<title>Shop</title><link rel="icon" href="data:,"><div id="root"></div><script src="/app.js"></script>');
		}).listen(0, '127.0.0.1');
		await new Promise(resolve => server.once('listening', resolve));
		url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
		controller = await vscode.extensions.all.find(e => e.packageJSON.name === 'debug-menu-extension')!.activate();
		await settings().update('browserArguments', extra, vscode.ConfigurationTarget.Global);
		Object.assign(vscode.window, { showErrorMessage: async () => undefined, showInformationMessage: async () => undefined });
	});
	suiteTeardown(async () => {
		if (!program) {
			return;
		}
		Object.assign(vscode.window, { showErrorMessage, showQuickPick, showInputBox, showInformationMessage });
		await controller.browser.closeHidden(true);
		await controller.browser.closeWindow();
		await settings().update('browserShortcuts', undefined, vscode.ConfigurationTarget.Global);
		await settings().update('browserArguments', undefined, vscode.ConfigurationTarget.Global);
		server.closeAllConnections();
		server.close();
		fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
	});

	test('Logs in and fills in a form in the background', async () => {
		await define({ name: 'Order', url, args, steps: [login, ...createOrder, { saveState: 'one order' }] });
		await controller.handle({ type: 'runBrowser', name: 'Order', args: given });
		assert.deepStrictEqual([result('Order').ok, result('Order').errors], [true, undefined], result('Order').text);
		assert.strictEqual(controller.state.runs['browser:Order'].state, 'ok');
		assert.ok(controller.state.browser.states.includes('one order'));
	});

	for (const [name, query] of [['Redux Toolkit', ''], ['plain Redux', '/?store=plain']]) {
		test(`Puts a saved state into a ${name} store`, async () => {
			// Only the slices that are in the file change
			const file = path.join(temp, 'orders.json');
			fs.writeFileSync(file, JSON.stringify({ orders: { list: [{ title: 'From file', size: 's', color: 'Red', due: '-', gift: false }] } }));
			await define({ name: 'Load', url: url + query, steps: [
				{ loadState: 'one order' }, { waitFor: 'text*=Lamp / l' }, { loadState: file }, { waitFor: 'text*=From file' }, { waitUntilGone: 'text*=Lamp' },
				// The app keeps working, and its middleware sees dispatched actions
				{ dispatch: 'orders/added', payload: { title: 'Dispatched' } }, { waitFor: 'text*=Dispatched' }] });
			await controller.handle({ type: 'runBrowser', name: 'Load', args: {} });
			assert.ok(result('Load').ok, result('Load').text);
		});
	}

	for (const [name, query] of [['Redux Toolkit', ''], ['plain Redux', '/?store=plain']]) {
		test(`Changes only a part of a ${name} store`, async () => {
			const file = 'after set';
			await define({ name: 'Set', url: url + query, args: [{ name: 'title', default: 'Injected' }], steps: [
				{ loadState: 'one order' },
				{ setState: { 'orders.list[0].title': '${title}', 'orders.filter.open': true, newChild: { items: [1] } } }, { waitFor: 'text*=Injected / l' },
				// Redux drops children without a reducer at the next action, unless they are kept
				{ dispatch: 'orders/added', payload: { title: 'Second' } }, { waitFor: 'text*=Second' }, { setState: { 'newChild.items[1]': 2 } }, { saveState: file }] });
			await controller.handle({ type: 'runBrowser', name: 'Set', args: {} });
			assert.ok(result('Set').ok, result('Set').text);
			await controller.handle({ type: 'browserItem', do: 'openState', name: file });
			const state = JSON.parse(vscode.window.activeTextEditor!.document.getText());
			await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
			assert.deepStrictEqual(state.newChild, { items: [1, 2] });
			assert.strictEqual(state.orders.filter.open, true);
			assert.deepStrictEqual(state.orders.list.map((o: { title: string }) => o.title), ['Injected', 'Second']);
			assert.strictEqual(state.user.name, 'tester');
		});
	}

	test('Explains a store that can not be changed', async () => {
		await define({ name: 'Closed', url: `${url}/?store=closed`, steps: [{ loadState: 'one order', timeout: 0.5 }] });
		await controller.handle({ type: 'runBrowser', name: 'Closed', args: {} });
		assert.match(result('Closed').text, /can be read but not changed/);
	});

	test('Reports the failed step and console errors without the password', async () => {
		await define({ name: 'Wrong', url, args, steps: [{ ...login }, { click: 'text=New order', timeout: 0.5 }] },
			{ name: 'Broken', url, args, steps: [login, { click: 'text=Export' }, { select: 'label=Size', option: 'Huge', timeout: 0.5 }] });
		await Promise.all([
			controller.handle({ type: 'runBrowser', name: 'Wrong', args: { user: 'admin', password: 'opensesame' } }),
			controller.handle({ type: 'runBrowser', name: 'Broken', args: given })]);
		assert.match(result('Wrong').text, /^Step 2 \(Click New order\) failed\. Waited 0\.5 s for text=New order, but it is not on the page/);
		assert.deepStrictEqual(result('Wrong').step, [2]);
		assert.deepStrictEqual(result('Wrong').errors, ['Wrong password •••']);
		assert.ok(result('Broken').errors?.some(e => e.includes('Export is broken')));
		assert.ok(result('Broken').screenshot && result('Broken').inspectable);

		await controller.browser.openDevTools('Broken');
		const window = await controller.browser.windowBrowser();
		await until('the dev tools', async () => (await window.send<{ targetInfos: { url: string }[] }>('Target.getTargets')).targetInfos.some(t => t.url.startsWith('devtools://')));
	});

	test('Says when nothing is running, and can be stopped', async () => {
		await define({ name: 'Off', url: 'http://127.0.0.1:9', steps: [] }, { name: 'Slow', url, steps: [{ wait: 60 }] },
			{ name: 'Command', url, commands: [{ command: 'exit 3' }], steps: [] }, { name: 'Up', url, commands: [{ command: 'exit 3', waitFor: url }], steps: [] });
		await controller.handle({ type: 'runBrowser', name: 'Off', args: {} });
		assert.ok(!result('Off').ok);
		const slow = controller.handle({ type: 'runBrowser', name: 'Slow', args: {} });
		await new Promise(resolve => setTimeout(resolve, 700));
		await controller.handle({ type: 'stop', id: 'browser:Slow' });
		await slow;
		assert.strictEqual(controller.state.runs['browser:Slow'].state, 'stopped');
		await controller.handle({ type: 'runBrowser', name: 'Command', args: {} });
		assert.match(result('Command').text, /"exit 3" failed/);
		await controller.handle({ type: 'runBrowser', name: 'Up', args: {} });
		assert.ok(result('Up').ok, 'A command is skipped when its server is up');
	});

	test('Uses the tab that is open in the user\'s own browser', async () => {
		const own = await openBrowser(program!, path.join(temp, 'own'), true, extra);
		try {
			const [page] = await own.pages();
			await own.send('Target.attachToTarget', { targetId: page.targetId, flatten: true }).then(({ sessionId }) => own.send('Page.navigate', { url }, sessionId as string));
			await until('the page', async () => (await own.pages())[0].title === 'Shop');
			await define({ name: 'Mine', connect: own.port, args, steps: [login, ...createOrder] }, { name: 'Reload', connect: own.port, url, steps: [{ waitFor: 'text=Log in' }] });
			await controller.handle({ type: 'runBrowser', name: 'Mine', args: given });
			assert.ok(result('Mine').ok, result('Mine').text);
			assert.strictEqual((await own.pages()).length, 1);
			await controller.handle({ type: 'runBrowser', name: 'Reload', args: {} });
			assert.ok(result('Reload').ok, result('Reload').text);
			assert.strictEqual((await own.pages()).length, 1);
		} finally {
			await own.send('Browser.close');
		}
	});

	test('Watches the store and marks what changed', async () => {
		const own = await openBrowser(program!, path.join(temp, 'watched'), true, extra);
		try {
			await settings().update('browserPort', own.port, vscode.ConfigurationTarget.Global);
			await define({ name: 'Open', connect: own.port, url, steps: [{ loadState: 'one order' }, { waitFor: 'text*=Lamp' }] },
				{ name: 'Change', connect: own.port, steps: [{ dispatch: 'orders/added', payload: { title: 'New' } }, { setState: { 'orders.list[0].title': 'Desk', extra: 1 } }] });
			await controller.handle({ type: 'runBrowser', name: 'Open', args: {} });
			assert.ok(result('Open').ok, result('Open').text);
			await controller.handle({ type: 'browser', do: 'watchStore' });
			const store = () => controller.state.store;
			assert.match(store().page ?? '', /^Shop/);
			assert.strictEqual(store().root?.value, '{2}');
			assert.strictEqual(store().root?.children, undefined, 'Closed parts are not read');

			await controller.handle({ type: 'storePin', path: 'orders.list' });
			await controller.handle({ type: 'storePin', path: 'extra' });
			await controller.handle({ type: 'storeView', open: ['all|', 'all|orders', 'pin|orders.list', 'pin|orders.list[0]'], onlyChanges: false });
			assert.deepStrictEqual(store().tracked.map(n => [n.path, n.value, n.change]), [['orders.list', '[1]', undefined], ['extra', 'not there', undefined]]);
			await controller.handle({ type: 'runBrowser', name: 'Change', args: {} });
			assert.ok(result('Change').ok, result('Change').text);

			// Updates by itself while it is visible
			controller.browser.store.setVisible(true);
			await until('the change', () => store().tracked[1]?.change === 'added');
			controller.browser.store.setVisible(false);
			const [list] = store().tracked;
			assert.deepStrictEqual([list.change, list.counts], ['changed', { added: 1, removed: 0, changed: 1 }]);
			const children = (node?: StoreNode) => (node?.children ?? []).filter(n => n.change).map(n => [n.key, n.change, n.before, n.value]);
			assert.deepStrictEqual(children(list), [['0', 'changed', undefined, '{5}'], ['1', 'added', undefined, '{1}']]);
			assert.deepStrictEqual(children(list.children?.[0]), [['title', 'changed', '"Lamp"', '"Desk"']]);
			assert.strictEqual(store().lastAction, 'orders/added');

			await controller.handle({ type: 'storeView', open: ['all|'], onlyChanges: true });
			assert.deepStrictEqual(store().root?.children?.map(n => n.key), ['orders', 'extra']);
			await controller.handle({ type: 'browser', do: 'resetStore' });
			assert.deepStrictEqual([store().root?.change, store().root?.children], [undefined, []]);
		} finally {
			await own.send('Browser.close');
			await controller.handle({ type: 'storePin', path: 'orders.list' });
			await controller.handle({ type: 'storePin', path: 'extra' });
			await settings().update('browserPort', undefined, vscode.ConfigurationTarget.Global);
			await controller.handle({ type: 'browser', do: 'stopStore' });
		}
		assert.deepStrictEqual([controller.state.store.page, controller.state.store.pins], [undefined, []]);
	});

	test('Records steps that can be run again', async () => {
		await define();
		Object.assign(vscode.window, {
			showQuickPick: async (items: vscode.QuickPickItem[]) => items.at(-1),
			showInputBox: async ({ prompt }: vscode.InputBoxOptions) => prompt?.startsWith('Address') ? url : 'Recorded',
		});
		await controller.handle({ type: 'browser', do: 'record' });
		assert.ok(controller.state.browser.recording);
		const window = await Browser.connect((await controller.browser.windowBrowser()).port);
		const page = (await window.pages()).find(p => p.url.startsWith(url))!;
		const hands = await Tab.open(window, page.targetId, new AbortController().signal);
		const nothing = { read: () => ({}), write: () => undefined };
		const act = (...steps: BrowserStep[]) => hands.run(fillIn(steps, given), nothing, () => undefined);
		await act(...login.steps, ...createOrder.slice(0, 2));
		// Only real key presses count as something the user did
		await hands.evaluate('document.querySelector("select").focus()');
		await act({ press: 'l' }, createOrder[3], ...createOrder.slice(5, 7));
		await hands.release();
		window.disconnect();
		await until('the last step', () => controller.state.browser.recording?.steps.at(-1) === 'Click Save order');
		await controller.handle({ type: 'browser', do: 'saveRecording' });

		const [saved] = settings().get<{ steps: object[]; args: object[] }[]>('browserShortcuts')!;
		assert.ok(!JSON.stringify(saved).includes('hunter2'));
		assert.deepStrictEqual(saved.steps, [
			{ fill: 'label=User name', with: 'tester' }, { fill: 'label=Password', with: '${password}' }, { press: 'Enter' },
			{ click: 'text=New order' }, { fill: 'placeholder=Title', with: 'Lamp' }, { select: 'label=Size', option: 'Large' },
			{ click: 'testid=color' }, { click: 'text=Blue' }, { click: 'label=Gift' }, { click: 'text=Save order' }]);
		await controller.reload();
		await controller.handle({ type: 'runBrowser', name: 'Recorded', args: { password: 'hunter2' } });
		assert.ok(result('Recorded').ok, result('Recorded').text);

		// The window is still open, so its store can be saved
		Object.assign(vscode.window, { showInputBox: async () => 'from window' });
		await until('the order', async () => {
			await controller.handle({ type: 'browser', do: 'saveState' });
			return controller.state.browser.states.includes('from window');
		});
	});
});

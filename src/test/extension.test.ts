import * as assert from 'assert';
import * as fs from 'fs';
import * as http from 'http';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import type { Controller } from '../controller';
import { findBash } from '../runner';
import { checkServer } from '../servers';

async function until(what: string, check: () => unknown) {
	for (let i = 0; i < 200; i++) {
		if (check()) {
			return;
		}
		await new Promise(resolve => setTimeout(resolve, 100));
	}
	assert.fail(`Timed out waiting for ${what}`);
}

suite('Extension in the sample workspace', () => {
	let controller: Controller;
	let temp: string;
	const root = () => vscode.workspace.workspaceFolders![0].uri.fsPath;
	const items = () => controller.state.groups.flatMap(g => g.items);
	const find = (name: string) => items().find(i => i.name === name) ?? assert.fail(`No item named ${name}`);
	const setAliasTerminal = async (value: 'current' | 'new') => {
		await controller.handle({ type: 'setScalar', key: 'aliasTerminal', value });
		await until('the setting', () => controller.state.options.scalars.aliasTerminal === value);
	};
	const runToEnd = async (id: string, args?: string) => {
		let started = false;
		const listener = controller.runner.onDidChange(runs => started ||= runs[id]?.state === 'running');
		await controller.handle({ type: 'run', id, args });
		await until(`${id} to end`, () => started && controller.state.runs[id].state !== 'running');
		listener.dispose();
		return controller.state.runs[id];
	};

	suiteSetup(async () => {
		temp = fs.mkdtempSync(path.join(os.tmpdir(), 'debug menu '));
		const extension = vscode.extensions.all.find(e => e.packageJSON.name === 'debug-menu-extension')!;
		controller = await extension.activate();
		await controller.reload();
	});
	suiteTeardown(() => fs.rmSync(temp, { recursive: true }));

	test('Lists each source as its own group', () => {
		const groups = controller.state.groups.map(g => [g.kind, g.short, g.items.map(i => i.name).join()]);
		assert.deepStrictEqual(groups, [
			['shortcut', 'Preset shortcuts', 'Show Node version'],
			['alias', './aliases.sh', 'gs,logs,greet,build-api,mark'],
			['script', './scripts', 'args.sh,fail.sh,slow.sh'],
			['script', './tools/db scripts', process.platform === 'win32' ? 'reset.ps1,seed.cmd' : 'reset.ps1'],
			['script', '~/.../not-here', ''],
			['package', './web/package.json', 'dev,build,hello'],
		]);
		assert.ok(controller.state.groups[4].problem);
		assert.strictEqual(find('build-api').area, 'backend');
		assert.deepStrictEqual(controller.state.options.fromPreset, ['serverCheckInterval']);
	});

	test('Detects the environment and adjusts when another is chosen', async () => {
		const environment = () => controller.state.options.environment;
		const expected = { win32: 'windows', darwin: 'macos', linux: fs.existsSync('/etc/redhat-release') ? 'redhat' : 'linux' }[process.platform as string];
		assert.strictEqual(environment().choice, 'auto');
		assert.strictEqual(environment().active, expected);
		assert.ok(environment().detectedName);
		const listsBatch = () => items().some(i => i.name === 'seed.cmd');
		for (const value of ['redhat', 'windows', 'auto'] as const) {
			await controller.handle({ type: 'setEnvironment', value });
			await until(value, () => environment().choice === value && listsBatch() === (environment().active === 'windows'));
		}
	});

	test('Runs a shell script with quoted arguments from the workspace folder', async () => {
		const out = path.join(temp, 'args.txt').replace(/\\/g, '/');
		assert.deepStrictEqual(await runToEnd(find('args.sh').id, `"${out}" "two words" $HOME`), { state: 'ok', exitCode: 0 });
		const [cwd, ...args] = fs.readFileSync(out, 'utf8').trim().split('\n');
		assert.strictEqual(path.basename(cwd), path.basename(root()));
		assert.deepStrictEqual(args, ['two words', '$HOME']);
	});

	test('Runs aliases and functions in their own terminal', async () => {
		await setAliasTerminal('new');
		const out = path.join(temp, 'alias.txt').replace(/\\/g, '/');
		assert.strictEqual((await runToEnd(find('mark').id, `"from function" "${out}"`)).state, 'ok');
		assert.strictEqual(fs.readFileSync(out, 'utf8').trim(), 'from function');
		assert.strictEqual((await runToEnd(find('greet').id, `there > "${out}"`)).state, 'ok');
		assert.strictEqual(fs.readFileSync(out, 'utf8').trim(), 'hello there');
		await setAliasTerminal('current');
	});

	const runInTerminal = async (name: string, shellPath: string, folder: string) => {
		const cwd = path.join(temp, folder);
		fs.mkdirSync(cwd);
		const terminal = vscode.window.createTerminal({ name, shellPath, cwd });
		terminal.show();
		await until(`${name} to start`, () => terminal.shellIntegration && vscode.window.activeTerminal === terminal);
		const count = vscode.window.terminals.length;
		const { id } = find('mark');
		// The second run uses the already loaded alias file
		for (const text of ['one', "it's two"]) {
			assert.deepStrictEqual(await runToEnd(id, `"${text}" out.txt`), { state: 'ok', exitCode: 0 });
			assert.strictEqual(fs.readFileSync(path.join(cwd, 'out.txt'), 'utf8').trim(), text);
		}
		assert.strictEqual(vscode.window.terminals.length, count);
		return terminal;
	};

	test('Runs aliases in the current terminal and folder', async () => {
		const terminal = await runInTerminal('Bash', findBash(), 'bash');
		// A finished script's terminal takes focus, but aliases still go to the user's own terminal
		await runToEnd(find('fail.sh').id);
		await runToEnd(find('mark').id, 'three out.txt');
		assert.strictEqual(fs.readFileSync(path.join(temp, 'bash', 'out.txt'), 'utf8').trim(), 'three');

		// A busy terminal is left alone until the user answers
		terminal.sendText('sleep 4');
		await new Promise(resolve => setTimeout(resolve, 1000));
		void controller.handle({ type: 'run', id: find('mark').id, args: 'four out.txt' });
		await new Promise(resolve => setTimeout(resolve, 4500));
		assert.strictEqual(fs.readFileSync(path.join(temp, 'bash', 'out.txt'), 'utf8').trim(), 'three');
		await vscode.commands.executeCommand('notifications.clearAll');
		terminal.dispose();
	});

	(process.platform === 'win32' ? test : test.skip)('Runs Bash aliases from a PowerShell terminal', async () => {
		(await runInTerminal('PowerShell', 'powershell.exe', 'powershell')).dispose();
	});

	test('Reports the exit code of a failed script', async () => {
		assert.deepStrictEqual(await runToEnd(find('fail.sh').id), { state: 'failed', exitCode: 3 });
	});

	test('Stops a running script', async () => {
		const { id } = find('slow.sh');
		await controller.handle({ type: 'run', id });
		await new Promise(resolve => setTimeout(resolve, 1000));
		assert.strictEqual(controller.state.runs[id].state, 'running');
		await controller.handle({ type: 'stop', id });
		await until('the script to stop', () => controller.state.runs[id].state !== 'running');
	});

	test('Runs package scripts and shortcuts', async () => {
		assert.strictEqual((await runToEnd(find('hello').id)).state, 'ok');
		assert.strictEqual((await runToEnd(find('Show Node version').id)).state, 'ok');
	});

	(process.platform === 'win32' ? test : test.skip)('Runs PowerShell and batch scripts from a folder with spaces', async () => {
		const out = path.join(temp, 'ps.txt');
		assert.strictEqual((await runToEnd(find('reset.ps1').id, `"${out}"`)).state, 'ok');
		assert.strictEqual(fs.readFileSync(out, 'utf8').trim(), 'reset');
		const batch = path.join(os.tmpdir(), 'debug-menu-seed.txt');
		assert.strictEqual((await runToEnd(find('seed.cmd').id, `"two words" ${batch}`)).state, 'ok');
		assert.strictEqual(fs.readFileSync(batch, 'utf8').trim(), 'two words');
		fs.rmSync(batch);
	});

	test('Lists and runs scripts without an extension', async () => {
		const folder = path.join(temp, 'bin');
		fs.mkdirSync(folder);
		// -e makes this fail with 4 instead of reaching the end
		fs.writeFileSync(path.join(folder, 'deploy'), '#!/bin/bash -e\n# Deploys\n(exit 4)\nexit 0\n');
		fs.writeFileSync(path.join(folder, 'NOTES'), 'Not a script');
		await controller.handle({ type: 'addPath', list: 'scriptLocations', value: folder });
		await until('the folder', () => items().some(i => i.name === 'deploy'));
		assert.ok(!items().some(i => i.name === 'NOTES'));
		// Windows has no "#!" support, so options on that line only count elsewhere
		assert.strictEqual((await runToEnd(find('deploy').id)).exitCode, process.platform === 'win32' ? 0 : 4);
		const entry = controller.state.options.scriptLocations.find(e => e.resolved === folder)!;
		await controller.handle({ type: 'removeEntry', list: 'scriptLocations', key: entry.value, origin: entry.origin });
	});

	test('Adds and edits an alias after confirmation', async () => {
		const file = path.join(temp, 'my aliases.sh');
		fs.writeFileSync(file, 'alias first="echo 1" # keep\n');
		await controller.handle({ type: 'addPath', list: 'aliasFiles', value: file });
		const group = () => controller.state.groups.find(g => g.full === file);
		await until('the file', group);
		await controller.handle({ type: 'saveAlias', group: group()!.id, name: 'second', command: "echo 'two'" });
		assert.strictEqual(fs.readFileSync(file, 'utf8'), 'alias first="echo 1" # keep\nalias second=\'echo \'\\\'\'two\'\\\'\'\'\n');
		assert.strictEqual((await runToEnd(find('second').id)).state, 'ok');

		const original = vscode.window.showWarningMessage;
		const answer = (value?: string) => Object.assign(vscode.window, { showWarningMessage: async () => value });
		const saved = fs.readFileSync(file, 'utf8');
		try {
			const change = { type: 'saveAlias' as const, group: group()!.id, id: find('first').id, name: 'renamed', command: 'echo one' };
			answer(undefined);
			await controller.handle(change);
			assert.strictEqual(fs.readFileSync(file, 'utf8'), saved);
			answer('Save');
			await controller.handle(change);
			assert.strictEqual(fs.readFileSync(file, 'utf8'), saved.replace('first="echo 1"', "renamed='echo one'"));
			assert.ok(find('renamed'));

			// With the confirmation off, the edit is saved without asking
			Object.assign(vscode.window, { showWarningMessage: async () => assert.fail('Asked for confirmation') });
			const setConfirm = async (value: boolean) => {
				await controller.handle({ type: 'setScalar', key: 'confirmAliasEdits', value });
				await until('the setting', () => controller.state.options.scalars.confirmAliasEdits === value);
			};
			await setConfirm(false);
			await controller.handle({ ...change, id: find('renamed').id, command: 'echo 2' });
			await setConfirm(true);
			assert.match(fs.readFileSync(file, 'utf8'), /^alias renamed='echo 2' # keep$/m);
		} finally {
			Object.assign(vscode.window, { showWarningMessage: original });
		}
		const entry = controller.state.options.aliasFiles.find(e => e.resolved === file)!;
		await controller.handle({ type: 'removeEntry', list: 'aliasFiles', key: entry.value, origin: entry.origin });
	});

	test('Follows the current file and offers matching actions', async () => {
		const actionIds = () => controller.state.actions.map(a => a.id);
		await vscode.window.showTextDocument(vscode.Uri.file(path.join(root(), 'web/src/App.tsx')));
		await until('App.tsx', () => controller.state.context.file?.name === 'App.tsx');
		assert.strictEqual(controller.state.context.file?.area, 'frontend');
		assert.match(controller.state.context.file?.project ?? '', /React 19/);
		assert.ok(controller.state.context.branch?.name);
		for (const id of ['browser', 'typecheck', 'lint', 'test', 'build', 'watch', 'log']) {
			assert.ok(actionIds().includes(id), id);
		}
		await vscode.window.showTextDocument(vscode.Uri.file(path.join(root(), 'api/Program.cs')));
		await until('Program.cs', () => controller.state.context.file?.name === 'Program.cs');
		assert.strictEqual(controller.state.context.file?.area, 'backend');
		assert.match(controller.state.context.file?.project ?? '', /\.NET 10 · ASP\.NET Core/);
		assert.ok(!actionIds().includes('lint'));
	});

	test('Inserts a log line below the selected variable', async () => {
		const editor = await vscode.window.showTextDocument(vscode.Uri.file(path.join(root(), 'web/src/App.tsx')));
		await until('App.tsx', () => controller.state.context.file?.name === 'App.tsx');
		editor.selection = new vscode.Selection(1, 8, 1, 8);
		await controller.handle({ type: 'action', id: 'log' });
		assert.strictEqual(editor.document.lineAt(2).text, '\tconsole.log("title:", title);');
		await vscode.commands.executeCommand('workbench.action.files.revert');
	});

	test('Detects servers and tells up from down', async () => {
		assert.deepStrictEqual(controller.state.servers.map(s => s.url),
			['tcp://localhost:5432', 'https://localhost:7199', 'http://localhost:5198', 'http://localhost:5199']);
		const server = http.createServer((req, res) => res.writeHead(req.url === '/broken' ? 500 : 404).end()).listen(0, '127.0.0.1');
		await new Promise(resolve => server.once('listening', resolve));
		const { port } = server.address() as net.AddressInfo;
		assert.strictEqual((await checkServer(`http://localhost:${port}`)).status, 'up');
		assert.strictEqual((await checkServer(`http://localhost:${port}/broken`)).status, 'error');
		assert.strictEqual((await checkServer(`tcp://127.0.0.1:${port}`)).status, 'up');
		await new Promise(resolve => server.close(resolve));
		assert.strictEqual((await checkServer(`http://localhost:${port}`)).status, 'down');
		assert.strictEqual((await checkServer(`tcp://127.0.0.1:${port}`)).status, 'down');
	});

	test('Adds and removes entries in settings', async () => {
		const settingsFile = path.join(root(), '.vscode', 'settings.json');
		try {
			await controller.handle({ type: 'addServer', value: { name: 'Mine', url: '4321' } });
			await until('the server', () => controller.state.servers.some(s => s.name === 'Mine' && s.url === 'http://localhost:4321'));
			await controller.handle({ type: 'removeEntry', list: 'servers', key: 'Mine', origin: 'workspace' });
			await until('its removal', () => !controller.state.servers.some(s => s.name === 'Mine'));
		} finally {
			fs.rmSync(path.dirname(settingsFile), { recursive: true, force: true });
		}
	});

	test('Opens the sidebar and a single options window', async () => {
		// The sidebar page reports its tab once its script runs, which also proves the content security policy allows it
		let loaded = false;
		const original = controller.setServersVisible;
		controller.setServersVisible = function (visible) {
			loaded = true;
			original.call(this, visible);
		};
		await vscode.commands.executeCommand('debugMenu.sidebar.focus');
		await until('the sidebar page', () => loaded);
		controller.setServersVisible = original;
		await vscode.commands.executeCommand('debugMenu.openOptions');
		await vscode.commands.executeCommand('debugMenu.openOptions');
		const tabs = () => vscode.window.tabGroups.all.flatMap(g => g.tabs).filter(t => t.label === 'Debug Menu Options');
		await until('the options window', () => tabs().length > 0);
		assert.strictEqual(tabs().length, 1);
	});
});

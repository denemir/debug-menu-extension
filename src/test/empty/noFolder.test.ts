import * as assert from 'assert';
import * as os from 'os';
import * as vscode from 'vscode';
import { Runner } from '../../runner';

suite('Window without a folder', () => {
	test('Runs in the home folder, the only one VS Code allows', async () => {
		assert.strictEqual(vscode.workspace.workspaceFolders, undefined);
		const runner = new Runner();
		const script = `process.exit(require('os').homedir().toLowerCase() === process.cwd().toLowerCase() ? 0 : 5)`;
		const ended = new Promise(resolve => runner.onDidChange(runs => runs.home.state !== 'running' && resolve(runs.home)));
		await runner.run({ id: 'home', name: 'home', execution: () => new vscode.ProcessExecution('node', ['-e', script], { cwd: os.tmpdir() }) }, '', 'never');
		assert.deepStrictEqual(await ended, { state: 'ok', exitCode: 0 });
		runner.dispose();
	});
});

import { defineConfig } from '@vscode/test-cli';

const mocha = { timeout: 30000 };

export default defineConfig([
	{ label: 'workspace', files: 'out/test/*.test.js', workspaceFolder: 'test-fixtures/workspace', mocha },
	// A separate profile lets both run at the same time
	{ label: 'empty', files: 'out/test/empty/*.test.js', launchArgs: ['--user-data-dir=.vscode-test/user-data-empty'], mocha },
]);

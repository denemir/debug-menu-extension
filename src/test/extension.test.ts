import * as assert from 'assert';
import * as vscode from 'vscode';

suite('Extension Test Suite', () => {
	test('Hello World command opens the Debug Menu panel', async () => {
		await vscode.commands.executeCommand('debug-menu-extension.helloWorld');

		// The tab list updates asynchronously after the panel is created
		const isOpen = () => vscode.window.tabGroups.all
			.flatMap(group => group.tabs)
			.some(tab => tab.label === 'Debug Menu' && tab.input instanceof vscode.TabInputWebview);
		for (let i = 0; i < 15 && !isOpen(); i++) {
			await new Promise(resolve => setTimeout(resolve, 100));
		}

		assert.ok(isOpen());
	});
});

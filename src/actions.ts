import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { packageManager, Project, projectOf } from './project';
import { commandExecution, Execution, onPath } from './runner';
import { ActionView, ServerView } from './shared';

/** Either runs in a terminal, like a script, or does something inside VS Code. */
export type Action = ActionView & ({ execution: Execution } | { perform: () => Thenable<unknown> });

const RUNNER: Record<string, [string, ...string[]]> = {
	npm: ['npx', '--no-install'], yarn: ['yarn'], pnpm: ['pnpm', 'exec'], bun: ['bunx', '--no-install'],
};

/** The browser VS Code can debug, or undefined when a Linux system has none (Red Hat ships Firefox). */
function debugBrowser(): 'chrome' | 'msedge' | undefined {
	if (process.platform === 'win32') {
		return 'msedge';
	}
	// In a remote window the browser opens on the user's own computer, which can't be checked from here
	if (process.platform !== 'linux' || vscode.env.remoteName) {
		return 'chrome';
	}
	return ['google-chrome-stable', 'google-chrome', 'chromium-browser', 'chromium'].some(onPath) ? 'chrome'
		: ['microsoft-edge-stable', 'microsoft-edge'].some(onPath) ? 'msedge'
		: undefined;
}

/** The quick actions that make sense for the open projects and the current file. */
export function listActions(projects: Project[], solutions: string[], servers: ServerView[], file?: string): Action[] {
	const actions: Action[] = [];
	const current = file ? projectOf(file, projects) : undefined;

	const node = current && !current.file.endsWith('.csproj') ? current : projects.find(p => p.area === 'frontend');
	if (node) {
		const root = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(node.dir))?.uri.fsPath ?? node.dir;
		const [command, ...prefix] = RUNNER[packageManager(node.dir, root)];
		const tool = (...args: string[]) => commandExecution(command, [...prefix, ...args], node.dir);
		const relative = file && current === node && /\.[cm]?[jt]sx?$/.test(file) ? path.relative(node.dir, file).replace(/\\/g, '/') : undefined;
		const page = servers.find(s => s.web && s.area === 'frontend');

		const browser = debugBrowser();
		if (page && !browser) {
			actions.push({ id: 'browser', label: 'Open in browser', icon: 'globe', hint: `Open ${page.url}. Install Chrome, Chromium or Edge to debug it here.`, area: 'frontend',
				perform: () => vscode.env.openExternal(vscode.Uri.parse(page.url)) });
		} else if (page) {
			actions.push({ id: 'browser', label: 'Debug in browser', icon: 'debug-alt', hint: `Launch ${page.url} with breakpoints attached`, area: 'frontend',
				perform: () => vscode.debug.startDebugging(vscode.workspace.getWorkspaceFolder(vscode.Uri.file(node.dir)), {
					type: browser!, request: 'launch', name: 'Debug Menu: Browser', url: page.url, webRoot: node.dir,
				}) });
		}
		if (node.deps.typescript && fs.existsSync(path.join(node.dir, 'tsconfig.json'))) {
			actions.push({ id: 'typecheck', label: 'Type-check', icon: 'checklist', hint: `tsc --noEmit in ${node.name}`, area: 'frontend', execution: tool('tsc', '--noEmit') });
		}
		if (relative && node.deps.eslint) {
			actions.push({ id: 'lint', label: 'Lint file', icon: 'sparkle', hint: `eslint ${relative}`, area: 'frontend', execution: tool('eslint', relative) });
		}
		if (relative && (node.deps.vitest || node.deps.jest)) {
			const args = node.deps.vitest ? ['vitest', 'related', '--run', relative] : ['jest', '--findRelatedTests', relative];
			actions.push({ id: 'test', label: 'Test file', icon: 'beaker', hint: `Run the tests related to ${relative}`, area: 'frontend', execution: tool(...args) });
		}
		if (node.deps.typescript) {
			actions.push({ id: 'restartTs', label: 'Restart TS server', icon: 'refresh', hint: 'Fixes stale type errors. Needs a TypeScript file open.', area: 'frontend',
				perform: () => vscode.commands.executeCommand('typescript.restartTsServer') });
		}
	}

	const dotnetProjects = projects.filter(p => p.file.endsWith('.csproj'));
	if (dotnetProjects.length || solutions.length) {
		const here = current?.file.endsWith('.csproj') ? current : undefined;
		const target = solutions[0] ?? here?.file ?? dotnetProjects[0].file;
		const dotnet = (...args: string[]) => commandExecution('dotnet', args, path.dirname(target));
		const app = here?.runnable ? here : dotnetProjects.find(p => p.runnable);
		const name = path.basename(target);
		actions.push(
			{ id: 'build', label: '.NET build', icon: 'tools', hint: `dotnet build ${name}`, area: 'backend', execution: dotnet('build', target) },
			{ id: 'dotnetTest', label: '.NET test', icon: 'beaker', hint: `dotnet test ${name}`, area: 'backend', execution: dotnet('test', target) },
		);
		if (app) {
			actions.push({ id: 'watch', label: '.NET watch', icon: 'eye', hint: `dotnet watch run for ${app.name}`, area: 'backend', execution: dotnet('watch', '--project', app.file, 'run') });
		}
		if (vscode.extensions.getExtension('ms-dotnettools.csharp')) {
			actions.push({ id: 'attach', label: 'Attach to process', icon: 'plug', hint: 'Debug a running .NET process', area: 'backend',
				perform: () => vscode.debug.startDebugging(undefined, { type: 'coreclr', request: 'attach', name: 'Debug Menu: Attach', processId: '${command:pickProcess}' }) });
		}
	}

	if (file && logStatement(file, 'x')) {
		actions.push({ id: 'log', label: 'Log selection', icon: 'output', hint: 'Insert a log line for the selected expression below it', perform: () => insertLog(file) });
	}
	if (projects.length) {
		actions.push({ id: 'findDebug', label: 'Find leftovers', icon: 'search', hint: 'Search for console.log, debugger and Console.WriteLine',
			perform: () => vscode.commands.executeCommand('workbench.action.findInFiles', {
				query: 'console\\.(log|debug)\\(|\\bdebugger\\b|Console\\.WriteLine\\(|Debugger\\.Break\\(', isRegex: true, triggerSearch: true,
				filesToInclude: '*.ts,*.tsx,*.js,*.jsx,*.cs',
			}) });
	}
	return actions;
}

export function logStatement(file: string, expression: string): string | undefined {
	const label = JSON.stringify(`${expression}:`);
	if (/\.[cm]?[jt]sx?$/.test(file)) {
		return `console.log(${label}, ${expression});`;
	}
	return file.endsWith('.cs') ? `Console.WriteLine(${label.slice(0, -1)} " + (${expression}));` : undefined;
}

async function insertLog(file: string): Promise<void> {
	const editor = vscode.window.visibleTextEditors.find(e => e.document.uri.fsPath === file);
	if (!editor) {
		return;
	}
	const { document, selection } = editor;
	const range = selection.isEmpty ? document.getWordRangeAtPosition(selection.active) : selection;
	const expression = range && document.getText(range).trim();
	if (!range || !expression || expression.includes('\n')) {
		vscode.window.showInformationMessage('Select an expression on one line, or put the cursor on a variable, then try again.');
		return;
	}
	const line = document.lineAt(range.end.line);
	const indent = document.getText(new vscode.Range(line.lineNumber, 0, line.lineNumber, line.firstNonWhitespaceCharacterIndex));
	await editor.edit(edit => edit.insert(line.range.end, `\n${indent}${logStatement(file, expression)}`));
}

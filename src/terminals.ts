import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { AliasShell, splitArgs } from './aliases';
import { findBash, powershell, powershellArgs, Runner } from './runner';

export interface AliasSource { file: string; shell: AliasShell; name: string; detail: string }

export type ShellFamily = 'posix' | 'powershell' | 'cmd' | 'other';

/** Undefined for programs that don't take shell commands, and for WSL, which sees different paths. */
export function shellFamily(shell: string): ShellFamily | undefined {
	const name = path.basename(shell.replace(/\\/g, '/')).replace(/\.exe$/i, '').toLowerCase();
	switch (name) {
		case 'bash': case 'gitbash': case 'zsh': case 'sh': case 'ksh': return 'posix';
		case 'pwsh': case 'powershell': return 'powershell';
		case 'cmd': return 'cmd';
		case 'wsl': case 'node': case 'python': case 'julia': return undefined;
		default: return 'other';
	}
}

const QUOTE: Record<ShellFamily, (text: string) => string> = {
	posix: text => `'${text.replace(/'/g, '\'\\\'\'')}'`,
	other: text => `'${text.replace(/'/g, '\'\\\'\'')}'`,
	powershell: text => `'${text.replace(/'/g, '\'\'')}'`,
	cmd: text => `"${text.replace(/"/g, '\\"')}"`,
};

/** The line to type into a terminal to run an alias there. `loaded` means the terminal already knows the alias file. */
export function aliasLine(alias: AliasSource, args: string, family: ShellFamily, loaded: boolean, launcher: string, bash: () => string): string {
	const quote = QUOTE[family];
	const withArgs = (command: string) => args ? `${command} ${args}` : command;
	if (alias.shell === 'json') {
		return withArgs(alias.detail);
	}
	const call = withArgs(alias.name);
	const file = alias.file.replace(/\\/g, '/');
	if (alias.shell === 'powershell') {
		if (family === 'powershell') {
			return loaded ? call : `. ${quote(alias.file)}; ${call}`;
		}
		return [powershell, ...powershellArgs, '-Command', quote(`. '${alias.file.replace(/'/g, '\'\'')}'; ${call}`)].join(' ');
	}
	if (family === 'posix') {
		return loaded ? call : `. ${quote(file)}; eval ${quote(call)}`;
	}
	// Another kind of shell: go through Bash, which starts in the terminal's current folder
	const program = alias.shell === 'zsh' ? 'zsh' : bash();
	const words = [program, '-i', launcher, file, alias.name, ...splitArgs(args)].map((word, i) => i === 1 ? word : quote(word));
	return (family === 'powershell' ? '& ' : '') + words.join(' ');
}

/** Runs aliases in the terminal the user last worked in, so they act on the folder it is in. */
export class CurrentTerminal implements vscode.Disposable {
	/** Most recently used first. */
	private recent: vscode.Terminal[];
	private readonly busy = new Set<vscode.Terminal>();
	private readonly taskProcesses = new Set<number>();
	/** The alias files each terminal has loaded, with their modification times. */
	private readonly loaded = new WeakMap<vscode.Terminal, Map<string, number>>();
	private readonly sent = new Map<vscode.Terminal, { id: string; file: string; execution?: vscode.TerminalShellExecution }>();
	private readonly subscriptions: vscode.Disposable[];

	constructor(private readonly runner: Runner, private readonly launcher: string) {
		const active = vscode.window.activeTerminal;
		this.recent = active ? [active] : [];
		this.subscriptions = [
			vscode.window.onDidChangeActiveTerminal(terminal => {
				if (terminal) {
					this.recent = [terminal, ...this.recent.filter(t => t !== terminal)];
				}
			}),
			vscode.window.onDidCloseTerminal(terminal => {
				this.recent = this.recent.filter(t => t !== terminal);
				this.busy.delete(terminal);
				this.finish(terminal);
			}),
			vscode.tasks.onDidStartTaskProcess(e => this.taskProcesses.add(e.processId)),
			vscode.window.onDidStartTerminalShellExecution(({ terminal, execution }) => {
				this.busy.add(terminal);
				const sent = this.sent.get(terminal);
				if (sent && !sent.execution) {
					sent.execution = execution;
					this.runner.begin(sent.id, () => terminal.sendText('\x03', false));
				}
			}),
			vscode.window.onDidEndTerminalShellExecution(({ terminal, execution, exitCode }) => {
				this.busy.delete(terminal);
				if (this.sent.get(terminal)?.execution === execution) {
					this.finish(terminal, exitCode);
				}
			}),
		];
	}

	/** Returns false when the user chose to run the alias in its own terminal instead. */
	async run(id: string, alias: AliasSource, args: string, show: boolean): Promise<boolean> {
		const terminal = await this.find() ?? await this.create();
		const family = shellFamily(terminal.state.shell ?? this.launchedShell(terminal));
		if (this.busy.has(terminal) || !family) {
			const reason = family ? 'is busy' : 'can\'t run this alias';
			const choice = 'Run in New Terminal';
			const picked = await vscode.window.showWarningMessage(`The current terminal ("${terminal.name}") ${reason}.`, choice);
			return picked !== choice;
		}
		const files = this.loaded.get(terminal) ?? new Map<string, number>();
		const modified = fs.statSync(alias.file).mtimeMs;
		const line = aliasLine(alias, args.trim(), family, files.get(alias.file) === modified, this.launcher, findBash);
		this.loaded.set(terminal, files.set(alias.file, modified));
		if (show) {
			terminal.show(true);
		}
		// Not executeCommand: it presses Ctrl+C first, which could stop something we failed to notice
		this.sent.set(terminal, { id, file: alias.file });
		terminal.sendText(line);
		return true;
	}

	private async find(): Promise<vscode.Terminal | undefined> {
		for (const terminal of this.recent) {
			const processId = await terminal.processId;
			// Terminals that belong to tasks or show logs don't accept input
			if (!('pty' in terminal.creationOptions) && terminal.exitStatus === undefined && !(processId !== undefined && this.taskProcesses.has(processId))) {
				return terminal;
			}
		}
		return undefined;
	}

	/** Opens a terminal and gives its shell a moment to start. */
	private async create(): Promise<vscode.Terminal> {
		const terminal = vscode.window.createTerminal();
		await new Promise<void>(resolve => {
			const done = () => {
				clearTimeout(timer);
				listener.dispose();
				resolve();
			};
			const timer = setTimeout(done, 3000);
			const listener = vscode.window.onDidChangeTerminalShellIntegration(e => e.terminal === terminal && done());
		});
		return terminal;
	}

	private launchedShell(terminal: vscode.Terminal): string {
		return ('shellPath' in terminal.creationOptions && terminal.creationOptions.shellPath) || vscode.env.shell;
	}

	private finish(terminal: vscode.Terminal, exitCode?: number) {
		const sent = this.sent.get(terminal);
		this.sent.delete(terminal);
		if (!sent) {
			return;
		}
		if (exitCode === 127) {
			// Command not found: the shell was probably replaced, so load the file again next time
			this.loaded.get(terminal)?.delete(sent.file);
		}
		this.runner.end(sent.id, exitCode);
	}

	dispose() {
		vscode.Disposable.from(...this.subscriptions).dispose();
	}
}

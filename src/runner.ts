import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { AliasShell, splitArgs } from './aliases';
import { RunStatus, Scalars } from './shared';

/** Builds the command for an item, given the raw arguments the user typed. */
export type Execution = (args: string) => vscode.ProcessExecution | vscode.ShellExecution;

export interface Runnable { id: string; name: string; execution: Execution }

const TASK_TYPE = 'debugMenu';
const isWindows = process.platform === 'win32';

/** Runs items as VS Code tasks, which gives each one its own terminal, an exit code and a way to stop it. */
export class Runner implements vscode.Disposable {
	private readonly running = new Map<string, () => void>();
	private readonly statuses: Record<string, RunStatus> = {};
	private readonly changed = new vscode.EventEmitter<Record<string, RunStatus>>();
	readonly onDidChange = this.changed.event;
	private readonly subscriptions: vscode.Disposable[];

	constructor() {
		this.subscriptions = [
			this.changed,
			vscode.tasks.onDidEndTaskProcess(e => this.endTask(e.execution, e.exitCode)),
			// Covers tasks that end without ever starting a process
			vscode.tasks.onDidEndTask(e => this.endTask(e.execution)),
		];
	}

	async run(item: Runnable, args: string, reveal: Scalars['revealTerminal']): Promise<void> {
		if (this.isRunning(item.id)) {
			return;
		}
		const execution = item.execution(args.trim());
		if (!vscode.workspace.workspaceFolders?.length) {
			// VS Code only allows the home folder when no folder is open
			execution.options = { ...execution.options, cwd: os.homedir() };
		}
		const scope = vscode.workspace.workspaceFolders?.[0] ?? vscode.TaskScope.Workspace;
		const task = new vscode.Task({ type: TASK_TYPE, id: item.id }, scope, item.name, 'Debug Menu', execution, []);
		task.presentationOptions = {
			reveal: { always: vscode.TaskRevealKind.Always, silent: vscode.TaskRevealKind.Silent, never: vscode.TaskRevealKind.Never }[reveal],
			panel: vscode.TaskPanelKind.Dedicated,
			clear: true,
			showReuseMessage: false,
		};
		this.set(item.id, { state: 'running' });
		try {
			const started = await vscode.tasks.executeTask(task);
			if (this.isRunning(item.id)) {
				this.running.set(item.id, () => started.terminate());
			}
		} catch (e) {
			this.set(item.id, { state: 'failed' });
			throw e;
		}
	}

	stop(id: string): void {
		this.running.get(id)?.();
	}

	exitCode(id: string): number | undefined {
		return this.statuses[id]?.exitCode;
	}

	isRunning(id: string): boolean {
		return this.statuses[id]?.state === 'running';
	}

	/** Marks an item as running when something other than a task runs it. */
	begin(id: string, stop: () => void): void {
		this.running.set(id, stop);
		this.set(id, { state: 'running' });
	}

	end(id: string, exitCode?: number): void {
		if (this.isRunning(id)) {
			this.running.delete(id);
			this.set(id, { state: exitCode === undefined ? 'stopped' : exitCode === 0 ? 'ok' : 'failed', exitCode });
		}
	}

	private endTask(execution: vscode.TaskExecution, exitCode?: number) {
		const { type, id } = execution.task.definition;
		if (type === TASK_TYPE) {
			this.end(id, exitCode);
		}
	}

	private set(id: string, status: RunStatus) {
		this.statuses[id] = status;
		this.changed.fire({ ...this.statuses });
	}

	dispose() {
		vscode.Disposable.from(...this.subscriptions).dispose();
	}
}

/** Git Bash on Windows. The bash.exe in System32 is WSL, which sees different paths, so it is not used. */
export function findBash(): string {
	const configured = vscode.workspace.getConfiguration('debugMenu').get<string>('bashPath')?.trim();
	if (configured) {
		return configured;
	}
	if (!isWindows) {
		return 'bash';
	}
	const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')]
		.filter(root => root !== undefined && root !== '')
		.map(root => path.join(root as string, 'Git'));
	for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
		if (dir && fs.existsSync(path.join(dir, 'git.exe'))) {
			roots.push(path.dirname(dir), path.dirname(path.dirname(dir)));
		}
	}
	const found = roots.map(root => path.join(root, 'bin', 'bash.exe')).find(file => fs.existsSync(file));
	if (!found) {
		throw new Error('Git Bash was not found. Set "debugMenu.bashPath" to run shell scripts.');
	}
	return found;
}

export const powershell = isWindows ? 'powershell.exe' : 'pwsh';
export const powershellArgs = ['-NoLogo', '-ExecutionPolicy', 'Bypass'];

/** The program on a script's "#!" line. Like the system does, everything after it counts as one argument. */
export function shebang(text: string): { program: string; args: string[] } | undefined {
	const match = /^#![ \t]*(\S+)[ \t]*([^\r\n]*?)[ \t]*(?:\r?\n|$)/.exec(text);
	return match ? { program: match[1], args: match[2] ? [match[2]] : [] } : undefined;
}

/** Whether a file from a script folder can run on this system. `text` is the start of the file. */
export function isScript(name: string, text: string, extensions: Set<string>, windows: boolean): boolean {
	const ext = path.extname(name).toLowerCase();
	if (!ext) {
		const program = shebang(text);
		return !name.startsWith('.') && program !== undefined && (!windows || /\b(ba|z|k)?sh\b/.test([program.program, ...program.args].join(' ')));
	}
	return extensions.has(ext) && !/\.(d|test|spec)\.\w+$/.test(name) && (windows || !/^\.(cmd|bat)$/.test(ext));
}

/** Finds a program on the PATH. */
export function onPath(program: string): boolean {
	return (process.env.PATH ?? '').split(path.delimiter).some(dir => dir !== '' && fs.existsSync(path.join(dir, program)));
}

export function scriptExecution(file: string, cwd: string, text: string): Execution {
	return args => {
		const rest = splitArgs(args);
		// Going through the "#!" program works without the executable bit and on noexec mounts
		const line = isWindows ? undefined : shebang(text);
		if (line && fs.existsSync(line.program)) {
			return new vscode.ProcessExecution(line.program, [...line.args, file, ...rest], { cwd });
		}
		if (isWindows && !path.extname(file) && !/\b(ba|z|k)?sh\b/.test(text.split('\n', 1)[0])) {
			// Git Bash understands "#!" lines when it starts the script itself
			return new vscode.ProcessExecution(findBash(), ['-c', '"$0" "$@"', file.replace(/\\/g, '/'), ...rest], { cwd });
		}
		const run = (command: string, ...before: string[]) => new vscode.ProcessExecution(command, [...before, file, ...rest], { cwd });
		switch (path.extname(file).toLowerCase()) {
			case '.ps1': return run(powershell, ...powershellArgs, '-File');
			case '.cmd':
			// Without "call", cmd strips the outer quotes when both the path and an argument are quoted
			case '.bat': return run('cmd.exe', '/d', '/c', 'call');
			case '.js':
			case '.cjs':
			case '.mjs':
			case '.ts':
			case '.mts': return run('node');
			case '.py': return run(isWindows ? 'python' : 'python3');
			case '.zsh': return run('zsh');
			case '.ksh': return run('ksh');
			default: return run(findBash());
		}
	};
}

export function aliasExecution(file: string, shell: AliasShell, name: string, detail: string, cwd: string): Execution {
	return args => {
		const line = args ? `${name} ${args}` : name;
		if (shell === 'json') {
			return new vscode.ShellExecution(args ? `${detail} ${args}` : detail, { cwd });
		}
		if (shell === 'powershell') {
			const command = `. '${file.replace(/'/g, '\'\'')}'; ${line}`;
			return new vscode.ProcessExecution(powershell, [...powershellArgs, '-Command', command], { cwd });
		}
		// Aliases only expand in interactive shells, and only in text parsed after they are defined
		const source = file.replace(/\\/g, '/');
		return new vscode.ProcessExecution(shell === 'zsh' ? 'zsh' : findBash(), ['-ic', 'source "$0"; eval "$1"', source, line], { cwd });
	};
}

export function shellExecution(command: string, cwd?: string): Execution {
	return args => new vscode.ShellExecution(args ? `${command} ${args}` : command, { cwd });
}

export function commandExecution(command: string, fixed: string[], cwd: string): Execution {
	return args => new vscode.ShellExecution(command, [...fixed, ...splitArgs(args)], { cwd });
}

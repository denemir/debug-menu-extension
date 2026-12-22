import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { Action, listActions } from './actions';
import { BrowserShortcuts } from './browser/shortcuts';
import { StoreWatch } from './browser/storeWatch';
import { Clusters } from './clusters';
import { addNamed, addPath, exportPresets, loadOptions, pathContext, removeEntry, setPresetsFile, setScalar } from './config';
import { commonAliasFiles, isEnvironment, setEnvironment } from './environment';
import { readBranch, readFileHistory } from './git';
import { relativeInside, toPortable } from './paths';
import { isValidScalar, PRESETS_FILE, toServer, toShortcut } from './presets';
import { areaOfFile, findProjects, findSolutions, Project, projectOf } from './project';
import { aliasShell, writeAlias } from './aliases';
import { Runner } from './runner';
import { checkServer, listServers } from './servers';
import { ActionView, FileView, GroupView, PathList, State, ToHost } from './shared';
import { Group, Item, loadGroups } from './sources';
import { CurrentTerminal } from './terminals';

const PINS = 'pins';
const AREA = 'area';

/** Holds the state behind every open view, keeps it up to date, and carries out what the views ask for. */
export class Controller implements vscode.Disposable {
	readonly runner = new Runner();
	private readonly currentTerminal: CurrentTerminal;
	readonly clusters: Clusters;
	readonly browser: BrowserShortcuts;
	state: State;

	private readonly updated = new vscode.EventEmitter<Partial<State>>();
	/** Fires with the parts of the state that changed. */
	readonly onDidUpdate = this.updated.event;

	private projects: Project[] = [];
	private solutions: string[] = [];
	private groups: Group[] = [];
	private actions: Action[] = [];
	private currentFile?: string;
	private sourceWatchers: vscode.Disposable[] = [];
	private serverTimer?: NodeJS.Timeout;
	private serversVisible = false;
	private readonly timers = new Map<string, NodeJS.Timeout>();
	private readonly subscriptions: vscode.Disposable[] = [];
	private reloads = 0;
	private contextReads = 0;

	constructor(private readonly memento: vscode.Memento, private readonly openOptions: () => void, extensionPath: string, secrets: vscode.SecretStorage, storage: string) {
		this.currentTerminal = new CurrentTerminal(this.runner, path.join(extensionPath, 'media', 'run-alias.sh').replace(/\\/g, '/'));
		this.clusters = new Clusters(this.runner, memento, clusters => this.update({ clusters }));
		this.browser = new BrowserShortcuts(this.runner, secrets, storage, new StoreWatch(memento, store => this.update({ store })), browser => this.update({ browser }));
		this.state = {
			context: { hasWorkspace: false, projects: [] },
			groups: [], runs: {}, actions: [], servers: [], clusters: [], aliasSaves: 0, browser: { results: {}, states: [], remembered: [] },
			store: { pins: memento.get<string[]>('storePins', []), tracked: [] },
			options: loadOptions(),
			pins: memento.get<string[]>(PINS, []),
			area: memento.get<State['area']>(AREA, 'all'),
		};

		const reload = () => this.later('reload', 250, () => this.reload());
		const context = () => this.later('context', 200, () => this.refreshContext());
		const projectFiles = vscode.workspace.createFileSystemWatcher('**/{package.json,*.csproj,*.sln,*.slnx,launchSettings.json}');
		const gitFiles = vscode.workspace.createFileSystemWatcher('**/.git/{HEAD,index,MERGE_HEAD}');
		const onProjectFile = (uri: vscode.Uri) => {
			if (!/[\\/](node_modules|bin|obj|\.vscode-test)[\\/]/.test(uri.fsPath)) {
				reload();
			}
		};
		this.subscriptions.push(
			this.runner, this.currentTerminal, this.clusters, this.browser, this.updated, projectFiles, gitFiles,
			projectFiles.onDidChange(onProjectFile), projectFiles.onDidCreate(onProjectFile), projectFiles.onDidDelete(onProjectFile),
			gitFiles.onDidChange(context), gitFiles.onDidCreate(context), gitFiles.onDidDelete(context),
			this.runner.onDidChange(runs => {
				this.update({ runs });
				context();
			}),
			vscode.workspace.onDidChangeConfiguration(e => e.affectsConfiguration('debugMenu') && reload()),
			vscode.workspace.onDidChangeWorkspaceFolders(reload),
			vscode.workspace.onDidSaveTextDocument(context),
			vscode.window.onDidChangeActiveTextEditor(context),
			vscode.window.onDidChangeWindowState(e => e.focused && context()),
			vscode.languages.onDidChangeDiagnostics(e => e.uris.some(u => u.fsPath === this.currentFile) && context()),
		);
	}

	/** Re-reads settings, presets, projects and script locations. */
	async reload(): Promise<void> {
		const turn = ++this.reloads;
		const options = loadOptions();
		const [projects, solutions] = await Promise.all([findProjects(), findSolutions()]);
		const groups = await loadGroups(options, projects);
		if (turn !== this.reloads) {
			return; // A newer reload has started
		}
		this.projects = projects;
		this.solutions = solutions;
		this.groups = groups;
		this.update({
			options,
			groups: groups.map((group): GroupView => ({ ...group, items: group.items.map(({ execution: _, source: __, alias: ___, ...item }) => item) })),
			servers: listServers(options, projects, this.state.servers),
		});
		this.clusters.configure(options);
		await this.browser.configure(options);
		this.watchSources();
		this.scheduleServerChecks();
		await this.refreshContext();
	}

	private watchSources() {
		vscode.Disposable.from(...this.sourceWatchers).dispose();
		const { aliasFiles, scriptLocations, presets } = this.state.options;
		const reload = () => this.later('reload', 250, () => this.reload());
		const files = [...aliasFiles.map(e => e.resolved), presets.path && path.isAbsolute(presets.path) ? presets.path : undefined];
		const patterns = files.filter(f => f !== undefined).map(f => new vscode.RelativePattern(vscode.Uri.file(path.dirname(f)), path.basename(f)));
		for (const { resolved } of scriptLocations) {
			if (resolved) {
				const isFolder = fs.statSync(resolved, { throwIfNoEntry: false })?.isDirectory();
				patterns.push(new vscode.RelativePattern(vscode.Uri.file(isFolder ? resolved : path.dirname(resolved)), isFolder ? '*' : path.basename(resolved)));
			}
		}
		// Pick up a presets file that is added later
		patterns.push(...pathContext().folders.map(f => new vscode.RelativePattern(vscode.Uri.file(f), PRESETS_FILE)));
		this.sourceWatchers = patterns.map(pattern => {
			const watcher = vscode.workspace.createFileSystemWatcher(pattern);
			watcher.onDidChange(reload);
			watcher.onDidCreate(reload);
			watcher.onDidDelete(reload);
			return watcher;
		});
	}

	/** Re-reads the branch and the details of the current file. */
	async refreshContext(): Promise<void> {
		const turn = ++this.contextReads;
		const active = vscode.window.activeTextEditor;
		const visible = vscode.window.visibleTextEditors;
		// A focused webview has no active text editor: keep showing the file that is still on screen
		const editor = active?.document.uri.scheme === 'file' ? active : visible.find(e => e.document.uri.fsPath === this.currentFile);
		const document = editor?.document;
		this.currentFile = document?.uri.fsPath;
		const folders = pathContext().folders;
		const file = this.currentFile;
		const root = file && folders.some(f => relativeInside(f, file) !== undefined) ? path.dirname(file) : folders[0];

		const [branch, history] = await Promise.all([
			root ? readBranch(root) : undefined,
			file ? readFileHistory(file) : undefined,
		]);
		if (turn !== this.contextReads) {
			return;
		}
		this.actions = listActions(this.projects, this.solutions, this.state.servers, file);
		this.update({
			context: {
				hasWorkspace: folders.length > 0,
				branch,
				file: document && { ...this.describeFile(document), ...history },
				projects: this.projects.map(({ name, tech, area, path: p }) => ({ name, tech, area, path: p })),
			},
			actions: this.actions.map(({ id, label, icon, hint, area }): ActionView => ({ id, label, icon, hint, area })),
		});
	}

	private describeFile(document: vscode.TextDocument): FileView {
		const file = document.uri.fsPath;
		const project = projectOf(file, this.projects);
		const problems = vscode.languages.getDiagnostics(document.uri);
		const count = (severity: vscode.DiagnosticSeverity) => problems.filter(p => p.severity === severity).length;
		const bytes = fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
		return {
			name: path.basename(file),
			path: vscode.workspace.asRelativePath(document.uri),
			language: document.languageId,
			lines: document.lineCount,
			size: bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`,
			area: areaOfFile(file, this.projects),
			project: project && `${project.name} (${project.tech})`,
			errors: count(vscode.DiagnosticSeverity.Error),
			warnings: count(vscode.DiagnosticSeverity.Warning),
		};
	}

	async checkServers(id?: string): Promise<void> {
		const targets = this.state.servers.filter(s => (!id || s.id === id) && s.status !== 'checking');
		const patch = (serverId: string, change: Partial<State['servers'][number]>) =>
			this.update({ servers: this.state.servers.map(s => s.id === serverId ? { ...s, ...change } : s) });
		await Promise.all(targets.map(async server => {
			patch(server.id, { status: 'checking' });
			patch(server.id, await checkServer(server.url));
		}));
	}

	/** Called by the sidebar, so servers are only polled while someone can see the result. */
	setServersVisible(visible: boolean) {
		if (visible && !this.serversVisible) {
			void this.checkServers();
		}
		this.serversVisible = visible;
		this.clusters.setVisible(visible);
		this.scheduleServerChecks();
	}

	private scheduleServerChecks() {
		clearInterval(this.serverTimer);
		const seconds = this.state.options.scalars.serverCheckInterval;
		if (this.serversVisible && seconds > 0) {
			this.serverTimer = setInterval(() => void this.checkServers(), Math.max(2, seconds) * 1000);
		}
	}

	private findItem(id: string): Item | undefined {
		return this.groups.flatMap(g => g.items).find(item => item.id === id);
	}

	async run(id: string, args = ''): Promise<void> {
		const item = this.findItem(id);
		if (item) {
			await this.start(item, args);
		}
	}

	private async start(item: Item, args: string) {
		const { confirmBeforeRun, revealTerminal, aliasTerminal } = this.state.options.scalars;
		if (confirmBeforeRun && await vscode.window.showWarningMessage(`Run "${item.name}"?`, { modal: true }, 'Run') !== 'Run') {
			return;
		}
		if (item.alias && aliasTerminal === 'current' && !this.runner.isRunning(item.id)
			&& await this.currentTerminal.run(item.id, item.alias, args, revealTerminal !== 'never')) {
			return;
		}
		if (!vscode.workspace.workspaceFolders?.length) {
			const [open, home] = ['Open Folder…', 'Run in Home Folder'];
			const picked = await vscode.window.showWarningMessage('No folder is open in this window, so VS Code can only run this in your home folder.', open, home);
			if (picked === open) {
				await vscode.commands.executeCommand('vscode.openFolder');
			}
			if (picked !== home) {
				return;
			}
		}
		await this.runner.run(item, args, revealTerminal);
	}

	async pickAndRun(): Promise<void> {
		type Pick = vscode.QuickPickItem & { id?: string };
		const icons = { alias: 'symbol-key', script: 'terminal', package: 'package', shortcut: 'zap' };
		const picks = this.groups.filter(g => g.items.length).flatMap((group): Pick[] => [
			{ label: group.short, kind: vscode.QuickPickItemKind.Separator },
			...group.items.map(item => ({ label: `$(${icons[item.kind]}) ${item.name}`, description: item.detail, id: item.id })),
		]);
		const picked = await vscode.window.showQuickPick(picks, { placeHolder: 'Run a script, alias or shortcut', matchOnDescription: true });
		if (picked?.id) {
			await this.run(picked.id);
		}
	}

	async runBrowser(name?: string, args: Record<string, string> = {}): Promise<void> {
		const { browserShortcuts, scalars } = this.state.options;
		const picked = name ?? (await vscode.window.showQuickPick(browserShortcuts.map(s => ({ label: s.name, description: s.url })), { placeHolder: 'Run a browser shortcut' }))?.label;
		if (picked) {
			await this.browser.run(picked, args, scalars.confirmBeforeRun, scalars.revealTerminal);
		}
	}

	async browsePath(list: PathList): Promise<void> {
		const isAlias = list === 'aliasFiles';
		if (isAlias && await this.suggestAliasFiles()) {
			return;
		}
		const picked = await vscode.window.showOpenDialog({
			canSelectFiles: isAlias, canSelectFolders: !isAlias, canSelectMany: true,
			title: isAlias ? 'Choose alias files' : 'Choose script folders',
			openLabel: 'Add',
			defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri,
		});
		for (const uri of picked ?? []) {
			await addPath(list, uri.fsPath);
		}
	}

	/** Offers the usual shell files, which file dialogs often hide. Returns false when the user wants to browse. */
	private async suggestAliasFiles(): Promise<boolean> {
		const { home } = pathContext();
		const added = new Set(this.state.options.aliasFiles.map(e => e.resolved));
		const files = commonAliasFiles(this.state.options.environment.active, home).filter(file => !added.has(file));
		if (!files.length) {
			return false;
		}
		const browse: vscode.QuickPickItem & { file?: string } = { label: '$(folder-opened) Browse for another file…' };
		const picked = await vscode.window.showQuickPick(
			[...files.map(file => ({ label: toPortable(file, pathContext()), file })), browse],
			{ placeHolder: 'Choose an alias file' });
		if (picked?.file) {
			await addPath('aliasFiles', picked.file);
		}
		return picked !== browse;
	}

	private async saveAlias(groupId: string, id: string | undefined, name: string, command: string): Promise<void> {
		const group = this.groups.find(g => g.id === groupId && g.kind === 'alias');
		const item = id === undefined ? undefined : group?.items.find(i => i.id === id);
		if (!group || (id !== undefined && !item)) {
			throw new Error('That alias is no longer in the file.');
		}
		const document = await vscode.workspace.openTextDocument(vscode.Uri.file(group.full));
		if (document.isDirty) {
			throw new Error(`Save or undo your open changes in ${path.basename(group.full)} first.`);
		}
		const shell = aliasShell(group.full);
		const original = document.getText();
		const change = writeAlias(original, shell, name, command, item?.name);
		if (item && change.before === change.after) {
			return this.update({ aliasSaves: this.state.aliasSaves + 1 });
		}
		if (item && this.state.options.scalars.confirmAliasEdits) {
			const detail = `Before:\n${change.before}\n\nAfter:\n${change.after}\n\nFile: ${group.full}`;
			if (await vscode.window.showWarningMessage(`Save changes to "${item.name}"?`, { modal: true, detail }, 'Save') !== 'Save') {
				return;
			}
			if (document.getText() !== original) {
				throw new Error('The file changed in the meantime. Try again.');
			}
		}
		const edit = new vscode.WorkspaceEdit();
		edit.replace(document.uri, new vscode.Range(0, 0, document.lineCount, 0), change.text);
		if (!await vscode.workspace.applyEdit(edit) || !await document.save()) {
			throw new Error(`${path.basename(group.full)} could not be saved. Check that you can write to it.`);
		}
		if (item && item.name !== name && this.state.pins.includes(item.id)) {
			const renamed = `alias:${group.full}:${name}`;
			const pins = this.state.pins.map(p => p === item.id ? renamed : p);
			await this.memento.update(PINS, pins);
			this.update({ pins });
		}
		this.update({ aliasSaves: this.state.aliasSaves + 1 });
		await this.reload();
	}

	async selectPresets(): Promise<void> {
		const picked = await vscode.window.showOpenDialog({
			title: 'Choose a presets file', openLabel: 'Use presets', filters: { JSON: ['json'] },
			defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri,
		});
		if (picked?.[0]) {
			await setPresetsFile(picked[0].fsPath);
		}
	}

	/** Saves the current setup as a presets file in the workspace, or opens the one that is there. */
	async createPresets(): Promise<void> {
		const folder = vscode.workspace.workspaceFolders?.[0];
		if (!folder) {
			vscode.window.showInformationMessage('Open a folder first. The presets file is saved in it.');
			return;
		}
		const file = path.join(folder.uri.fsPath, PRESETS_FILE);
		if (!fs.existsSync(file)) {
			await fs.promises.writeFile(file, exportPresets(this.state.options), { flag: 'wx' });
		}
		await vscode.window.showTextDocument(vscode.Uri.file(file));
	}

	/** Handles a message from a view and reports any failure to the user. */
	async handle(message: ToHost): Promise<void> {
		try {
			await this.dispatch(message);
		} catch (e) {
			vscode.window.showErrorMessage(`Debug Menu: ${(e as Error).message}`);
		}
	}

	private async dispatch(message: ToHost): Promise<void> {
		switch (message.type) {
			case 'run': return this.run(message.id, message.args);
			case 'stop': return this.runner.stop(message.id);
			case 'open': {
				const source = this.findItem(message.id)?.source;
				if (source) {
					await vscode.window.showTextDocument(vscode.Uri.file(source.file), { selection: new vscode.Range(source.line, 0, source.line, 0) });
				}
				return;
			}
			case 'pin': {
				const { pins } = this.state;
				const next = pins.includes(message.id) ? pins.filter(p => p !== message.id) : [...pins, message.id];
				await this.memento.update(PINS, next);
				return this.update({ pins: next });
			}
			case 'saveAlias': return this.saveAlias(message.group, message.id, message.name.trim(), message.command.trim());
			case 'area':
				await this.memento.update(AREA, message.area);
				return this.update({ area: message.area });
			case 'action': {
				const action = this.actions.find(a => a.id === message.id);
				if (action && 'execution' in action) {
					// Build, test and similar actions are harmless, so they skip the confirmation
					await this.runner.run({ id: `action:${action.id}`, name: action.label, execution: action.execution }, '', this.state.options.scalars.revealTerminal);
				} else if (action) {
					await action.perform();
				}
				return;
			}
			case 'checkServers': return this.checkServers(message.id);
			case 'openServer': {
				const server = this.state.servers.find(s => s.id === message.id && s.web);
				if (server) {
					await vscode.env.openExternal(vscode.Uri.parse(server.url));
				}
				return;
			}
			case 'addCluster': return this.clusters.add();
			case 'renewCluster': return this.clusters.renew(message.id);
			case 'loadCluster': return this.clusters.load(message.id);
			case 'workload': return this.clusters.act(message.cluster, message.key, message.action, this.state.options.scalars.confirmBeforeRun);
			case 'loadEvents': return this.clusters.loadEvents(message.cluster, message.key);
			case 'podLogs': return this.clusters.logs(message.cluster, message.key, message.pod, message.previous);
			case 'runBrowser': return this.runBrowser(message.name, message.args);
			case 'browser': switch (message.do) {
				case 'record': return this.browser.record(this.state.servers);
				case 'saveRecording': return this.browser.stopRecording(true);
				case 'cancelRecording': return this.browser.stopRecording(false);
				case 'create': return this.browser.create(this.state.servers);
				case 'saveState': return this.browser.saveState();
				case 'watchStore': return this.browser.watchStore(this.state.servers);
				case 'stopStore': return this.browser.store.stop();
				case 'resetStore': return this.browser.store.reset();
				case 'trackPath': return this.browser.trackPath();
			}
			 
			case 'storeView': return this.browser.store.setView(message.open, message.onlyChanges);
			case 'storePin': return this.browser.store.pin(message.path);
			case 'browserItem': switch (message.do) {
				case 'edit': return this.browser.edit(message.name, this.state.options.presets.path);
				case 'devTools': return this.browser.openDevTools(message.name);
				case 'screenshot': return this.browser.openScreenshot(message.name);
				case 'forget': return this.browser.forgetSecrets(message.name);
				case 'openState': return this.browser.openState(message.name);
				case 'deleteState': return this.browser.deleteState(message.name);
			}
			 
			case 'browsePath': return this.browsePath(message.list);
			case 'addPath': return message.value.trim() ? addPath(message.list, message.value.trim()) : undefined;
			case 'addShortcut': {
				const shortcut = toShortcut(message.value);
				return shortcut && addNamed('shortcuts', shortcut);
			}
			case 'addServer': {
				const server = toServer(message.value);
				if (!server) {
					throw new Error('Enter a name and an address such as http://localhost:3000, 3000 or tcp://localhost:5432.');
				}
				return addNamed('servers', server);
			}
			case 'removeEntry': return removeEntry(message.list, message.key, message.origin);
			case 'setEnvironment': return isEnvironment(message.value) ? setEnvironment(message.value) : undefined;
			case 'setScalar':
				if (!isValidScalar(message.key, message.value)) {
					throw new Error('That value is not valid.');
				}
				return setScalar(message.key, message.value);
			case 'command': return this.command(message.id);
		}
	}

	private async command(id: Extract<ToHost, { type: 'command' }>['id']): Promise<void> {
		switch (id) {
			case 'openOptions': return this.openOptions();
			case 'selectPresets': return this.selectPresets();
			case 'clearPresets': return setPresetsFile(undefined);
			case 'createPresets': return this.createPresets();
			case 'openPresets': {
				const file = this.state.options.presets.path;
				if (file && fs.existsSync(file)) {
					await vscode.window.showTextDocument(vscode.Uri.file(file));
				}
				return;
			}
			case 'openSettings': await vscode.commands.executeCommand('workbench.action.openSettings', 'debugMenu'); return;
			case 'sourceControl': await vscode.commands.executeCommand('workbench.view.scm'); return;
		}
	}

	private update(change: Partial<State>) {
		this.state = { ...this.state, ...change };
		this.updated.fire(change);
	}

	private later(key: string, delay: number, fn: () => Promise<void>) {
		clearTimeout(this.timers.get(key));
		this.timers.set(key, setTimeout(() => fn().catch(e => console.error('Debug Menu:', e)), delay));
	}

	dispose() {
		clearInterval(this.serverTimer);
		this.timers.forEach(timer => clearTimeout(timer));
		vscode.Disposable.from(...this.sourceWatchers, ...this.subscriptions).dispose();
	}
}

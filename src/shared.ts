// Types shared by the extension host and the webviews. Must not import 'vscode' or Node modules.

export type Area = 'frontend' | 'backend';
export type AreaFilter = 'all' | Area;
export type Kind = 'alias' | 'script' | 'package' | 'shortcut';
export type Origin = 'user' | 'workspace' | 'preset';

export interface ShortcutDef { name: string; command: string; cwd?: string; area?: Area }
export interface ServerDef { name: string; url: string; area?: Area }

/** A Kubernetes context to show pods from. Without a namespace, all of them are shown. */
export interface ClusterDef { name: string; context: string; namespace?: string; kubeconfig?: string }

export interface BrowserArg {
	name: string;
	label?: string;
	options?: { label: string; value: string }[];
	/** Used without asking when no value is given. */
	default?: string;
	/** Typed hidden, and only ever kept in the system's password store. */
	secret?: boolean;
}

/** A command to run before the page opens. With `waitFor` it keeps running, and is skipped when that address is already up. */
export interface BrowserCommand { command: string; cwd?: string; waitFor?: string; timeout?: number }

/** One thing to do in the page. Elements are found by CSS, text=, text*=, label=, placeholder= or testid=. Times are in seconds. */
export type BrowserStep = { timeout?: number; label?: string } & (
	| { click: string }
	| { hover: string }
	| { fill: string; with: string }
	| { select: string; option: string }
	| { press: string }
	| { waitFor: string }
	| { waitUntilGone: string }
	| { goto: string }
	| { wait: number }
	| { dispatch: string; payload?: unknown }
	| { loadState: string }
	/** Values to put in the store, by path. The rest of the store stays as it is. */
	| { setState: Record<string, unknown> }
	| { saveState: string }
	| { ifShown: string; within?: number; steps: BrowserStep[] }
);

export interface BrowserShortcutDef {
	name: string;
	url?: string;
	/** Run in a window that stays open, instead of hidden. */
	show: boolean;
	/** The remote debugging port of a browser that the user started. */
	connect?: number;
	/** Open the dev tools when a run fails. */
	devTools: boolean;
	args: BrowserArg[];
	commands: BrowserCommand[];
	steps: BrowserStep[];
}

export interface BrowserResult {
	ok: boolean;
	text: string;
	/** Position of the step that failed, such as [2, 1] for the first step inside the second. */
	step?: number[];
	errors?: string[];
	screenshot?: boolean;
	/** Whether the failed page was kept for the dev tools. */
	inspectable?: boolean;
}

export interface BrowserState {
	/** The last run of each shortcut, by name. */
	results: Record<string, BrowserResult>;
	/** Names of saved store states. */
	states: string[];
	/** Shortcuts with a saved password. */
	remembered: string[];
	recording?: { name: string; steps: string[] };
}

/** One entry of the store as shown in the tree. */
export interface StoreNode {
	/** Tells apart the same path in the tracked list and in the whole tree. */
	id: string;
	key: string;
	/** As accepted by `setState`, such as orders.list[0].title. Empty for the store itself. */
	path: string;
	container: boolean;
	value: string;
	/** The earlier value, when it is shown next to the new one. */
	before?: string;
	change?: 'added' | 'removed' | 'changed';
	/** What changed inside. */
	counts?: { added: number; removed: number; changed: number };
	/** There was too much to count. */
	partial?: boolean;
	children?: StoreNode[];
	/** How many children were left out. */
	hidden?: number;
}

export interface StoreState {
	/** The page being watched. */
	page?: string;
	note?: string;
	lastAction?: string;
	pins: string[];
	tracked: StoreNode[];
	root?: StoreNode;
}

export type WorkloadAction = 'restart' | 'start' | 'stop';

export interface PodView {
	name: string;
	namespace: string;
	/** Kubernetes' own word for its state, such as CrashLoopBackOff. */
	reason: string;
	health: 'ok' | 'waiting' | 'bad';
	ready: string;
	restarts: number;
	created?: string;
	/** Why it isn't healthy. */
	details: string[];
	/** A container that has crashed before, whose earlier logs can be read. */
	crashed?: string;
	containers: string[];
}

/** A service: a deployment, stateful set or daemon set with its pods. */
export interface WorkloadView {
	key: string;
	kind: string;
	name: string;
	namespace: string;
	status: 'up' | 'starting' | 'degraded' | 'down' | 'stopped';
	ready: number;
	desired: number;
	images: string[];
	note?: string;
	pods: PodView[];
	actions: WorkloadAction[];
}

export interface ClusterView extends ClusterDef {
	id: string;
	origin: Origin;
	status: 'unknown' | 'loading' | 'ok' | 'error';
	problem?: string;
	workloads: WorkloadView[];
	/** The login is missing or expired. */
	needsLogin?: boolean;
	/** The account may look but not change anything. */
	readOnly?: boolean;
	/** What is being done to a service right now, by workload key. */
	busy: Record<string, string>;
	/** Recent warnings by pod name, loaded on request. */
	events: Record<string, string[]>;
}

export interface Scalars {
	includePackageScripts: boolean;
	detectServers: boolean;
	scriptExtensions: string[];
	scriptCwd: 'workspace' | 'script';
	aliasTerminal: 'current' | 'new';
	revealTerminal: 'always' | 'silent' | 'never';
	confirmBeforeRun: boolean;
	confirmAliasEdits: boolean;
	serverCheckInterval: number;
	podCheckInterval: number;
}

export interface ItemView {
	id: string;
	kind: Kind;
	name: string;
	/** The command or file behind the item. */
	detail: string;
	area?: Area;
	openable: boolean;
	/** Whether the alias can be changed from the menu. */
	editable?: boolean;
}

export interface GroupView {
	id: string;
	kind: Kind;
	short: string;
	full: string;
	items: ItemView[];
	problem?: string;
}

export interface RunStatus { state: 'running' | 'ok' | 'failed' | 'stopped'; exitCode?: number }

export interface ActionView {
	id: string;
	label: string;
	icon: string;
	hint: string;
	area?: Area;
}

export interface BranchView {
	name: string;
	detached: boolean;
	upstream?: string;
	ahead: number;
	behind: number;
	staged: number;
	changed: number;
	untracked: number;
	conflicts: number;
	operation?: string;
	lastCommit?: string;
}

export interface FileView {
	name: string;
	path: string;
	language: string;
	lines: number;
	size: string;
	area?: Area;
	project?: string;
	errors: number;
	warnings: number;
	/** Uncommitted changes, such as "+12 −3" or "Untracked". */
	changes?: string;
	lastCommit?: string;
}

export interface ProjectView { name: string; tech: string; area: Area; path: string }

export interface ContextView {
	hasWorkspace: boolean;
	branch?: BranchView;
	file?: FileView;
	projects: ProjectView[];
}

export interface ServerView extends ServerDef {
	id: string;
	/** Undefined when the server was detected from project files. */
	origin?: Origin;
	status: 'unknown' | 'checking' | 'up' | 'error' | 'down';
	info?: string;
	/** Whether the address can be opened in a browser. */
	web: boolean;
}

export interface PathEntryView { value: string; origin: Origin; resolved?: string }

export type EnvironmentId = 'windows' | 'redhat' | 'linux' | 'macos';
export type EnvironmentChoice = 'auto' | EnvironmentId;

export interface EnvironmentView {
	choice: EnvironmentChoice;
	detected: EnvironmentId;
	/** Such as "RHEL 9.4". */
	detectedName: string;
	/** The one in effect. */
	active: EnvironmentId;
}

export interface OptionsView {
	environment: EnvironmentView;
	presets: { path?: string; name?: string; configured: boolean; problems: string[] };
	aliasFiles: PathEntryView[];
	scriptLocations: PathEntryView[];
	shortcuts: (ShortcutDef & { origin: Origin })[];
	servers: (ServerDef & { origin: Origin })[];
	clusters: (ClusterDef & { origin: Origin })[];
	browserShortcuts: (BrowserShortcutDef & { origin: Origin })[];
	/** Browser shortcuts that can't be used, and why. */
	browserProblems: { name: string; problem: string; origin: Origin }[];
	scalars: Scalars;
	/** Settings whose current value comes from the presets file. */
	fromPreset: string[];
}

export interface State {
	context: ContextView;
	groups: GroupView[];
	pins: string[];
	runs: Record<string, RunStatus>;
	actions: ActionView[];
	servers: ServerView[];
	clusters: ClusterView[];
	browser: BrowserState;
	store: StoreState;
	options: OptionsView;
	area: AreaFilter;
	/** Goes up each time an alias is saved, so that its form can close. */
	aliasSaves: number;
}

export type PathList = 'aliasFiles' | 'scriptLocations';

export type ToHost =
	| { type: 'ready' }
	| { type: 'tab'; tab: string }
	| { type: 'run'; id: string; args?: string }
	| { type: 'stop'; id: string }
	| { type: 'open'; id: string }
	| { type: 'pin'; id: string }
	/** Changes the alias `id`, or adds one to the group when there is no ID. */
	| { type: 'saveAlias'; group: string; id?: string; name: string; command: string }
	| { type: 'action'; id: string }
	| { type: 'area'; area: AreaFilter }
	| { type: 'checkServers'; id?: string }
	| { type: 'openServer'; id: string }
	| { type: 'addCluster' }
	| { type: 'renewCluster'; id: string }
	| { type: 'loadCluster'; id: string }
	| { type: 'workload'; cluster: string; key: string; action: WorkloadAction }
	| { type: 'loadEvents'; cluster: string; key: string }
	| { type: 'podLogs'; cluster: string; key: string; pod: string; previous: boolean }
	| { type: 'runBrowser'; name: string; args: Record<string, string> }
	| { type: 'browser'; do: 'record' | 'saveRecording' | 'cancelRecording' | 'create' | 'saveState' | 'watchStore' | 'stopStore' | 'resetStore' | 'trackPath' }
	/** Which parts of the store are expanded. */
	| { type: 'storeView'; open: string[]; onlyChanges: boolean }
	/** Tracks a path, or stops tracking it. */
	| { type: 'storePin'; path: string }
	| { type: 'browserItem'; do: 'edit' | 'devTools' | 'screenshot' | 'forget' | 'openState' | 'deleteState'; name: string }
	| { type: 'browsePath'; list: PathList }
	| { type: 'addPath'; list: PathList; value: string }
	| { type: 'addShortcut'; value: ShortcutDef }
	| { type: 'addServer'; value: ServerDef }
	| { type: 'removeEntry'; list: PathList | 'shortcuts' | 'servers' | 'clusters' | 'browserShortcuts'; key: string; origin: Origin }
	| { type: 'setEnvironment'; value: EnvironmentChoice }
	| { type: 'setScalar'; key: keyof Scalars; value: unknown }
	| { type: 'command'; id: 'openOptions' | 'selectPresets' | 'clearPresets' | 'createPresets' | 'openPresets' | 'openSettings' | 'sourceControl' };

export interface ScalarInfo {
	key: keyof Scalars;
	label: string;
	help: string;
	type: 'bool' | 'number' | 'enum' | 'list';
	choices?: [value: string, label: string][];
	/** Also shown in the sidebar's Options tab. */
	basic?: boolean;
}

export const SCALARS: ScalarInfo[] = [
	{ key: 'includePackageScripts', label: 'List package.json scripts', help: 'Show the scripts of every package.json in the workspace.', type: 'bool', basic: true },
	{ key: 'detectServers', label: 'Detect dev servers', help: 'Suggest servers from launchSettings.json, Vite config and package.json.', type: 'bool', basic: true },
	{ key: 'confirmBeforeRun', label: 'Confirm before running', help: 'Ask before a script, alias or shortcut runs.', type: 'bool', basic: true },
	{ key: 'confirmAliasEdits', label: 'Confirm alias changes', help: 'Show the old and new line before an edited alias is saved.', type: 'bool', basic: true },
	{ key: 'aliasTerminal', label: 'Run aliases in', help: 'The current terminal keeps the folder you are in.', type: 'enum', choices: [['current', 'Current terminal'], ['new', 'Their own terminal']], basic: true },
	{ key: 'revealTerminal', label: 'Show terminal on run', help: 'When to bring the terminal into view.', type: 'enum', choices: [['always', 'Always'], ['silent', 'Only on problems'], ['never', 'Never']] },
	{ key: 'scriptCwd', label: 'Run scripts from', help: 'The working directory for scripts and aliases.', type: 'enum', choices: [['workspace', 'Workspace folder'], ['script', 'The script\'s own folder']] },
	{ key: 'serverCheckInterval', label: 'Re-check servers every (seconds)', help: 'Only while the Servers tab is visible. 0 turns this off.', type: 'number' },
	{ key: 'podCheckInterval', label: 'Refresh pods every (seconds)', help: 'Only while the Servers tab is visible. 0 turns this off.', type: 'number' },
	{ key: 'scriptExtensions', label: 'Script file types', help: 'Separated by commas. Leave empty to use the usual ones for your environment. Files without an extension are listed if they start with "#!".', type: 'list' },
];

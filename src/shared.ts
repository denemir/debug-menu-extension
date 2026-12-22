// Types shared by the extension host and the webviews. Must not import 'vscode' or Node modules.

export type Area = 'frontend' | 'backend';
export type AreaFilter = 'all' | Area;
export type Kind = 'alias' | 'script' | 'package' | 'shortcut';
export type Origin = 'user' | 'workspace' | 'preset';

export interface ShortcutDef { name: string; command: string; cwd?: string; area?: Area }
export interface ServerDef { name: string; url: string; area?: Area }

/** A Kubernetes context to show pods from. Without a namespace, all of them are shown. */
export interface ClusterDef { name: string; context: string; namespace?: string; kubeconfig?: string }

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
	| { type: 'browsePath'; list: PathList }
	| { type: 'addPath'; list: PathList; value: string }
	| { type: 'addShortcut'; value: ShortcutDef }
	| { type: 'addServer'; value: ServerDef }
	| { type: 'removeEntry'; list: PathList | 'shortcuts' | 'servers' | 'clusters'; key: string; origin: Origin }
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

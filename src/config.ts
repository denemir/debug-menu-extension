import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { toBrowserShortcut } from './browser/definition';
import { PROFILES, readEnvironment } from './environment';
import { PathContext, resolvePath, toPortable } from './paths';
import { parsePresets, Presets, PRESETS_FILE, SCALAR_KEYS, toCluster, toServer, toShortcut } from './presets';
import { BrowserStep, ClusterDef, OptionsView, Origin, PathEntryView, PathList, Scalars, ServerDef, ShortcutDef } from './shared';

const SECTION = 'debugMenu';
type ListKey = PathList | 'shortcuts' | 'servers' | 'clusters' | 'browserShortcuts';
/** A browser shortcut as written in the settings, where most fields may be left out. */
interface NewBrowserShortcut { name: string; url: string; show?: boolean; args?: object[]; steps: BrowserStep[] }

export function pathContext(): PathContext {
	return {
		home: os.homedir(),
		folders: (vscode.workspace.workspaceFolders ?? []).filter(f => f.uri.scheme === 'file').map(f => f.uri.fsPath),
	};
}

const settings = () => vscode.workspace.getConfiguration(SECTION);
const defaultTarget = () => vscode.workspace.workspaceFolders?.length
	? vscode.ConfigurationTarget.Workspace
	: vscode.ConfigurationTarget.Global;

/**
 * Combines settings and the presets file. Lists are joined across user settings, workspace settings
 * and presets (VS Code itself would let one replace the other). For single values, a setting the
 * user has set wins over the presets file.
 */
export function loadOptions(): OptionsView {
	const config = settings();
	const ctx = pathContext();
	const { presets, ...presetsInfo } = loadPresets(ctx);

	const list = (key: ListKey): { value: unknown; origin: Origin }[] => {
		const found = config.inspect<unknown[]>(key);
		const tag = (values: unknown, origin: Origin) => Array.isArray(values) ? values.map(value => ({ value, origin })) : [];
		return [
			...tag(found?.globalValue, 'user'),
			...tag(found?.workspaceValue, 'workspace'),
			...tag(presets[key], 'preset'),
		];
	};
	const paths = (key: PathList): PathEntryView[] => unique(
		list(key).flatMap(({ value, origin }) => typeof value === 'string' && value.trim()
			? [{ value, origin, resolved: resolvePath(value, ctx) }]
			: []),
		entry => entry.resolved ?? entry.value,
	);
	const named = <T extends { name: string }>(key: ListKey, convert: (v: unknown) => T | undefined) => unique(
		list(key).flatMap(({ value, origin }) => {
			const converted = convert(value);
			return converted ? [{ ...converted, origin }] : [];
		}),
		entry => entry.name,
	);

	const scalars: Record<string, unknown> = {};
	const fromPreset: string[] = [];
	for (const key of SCALAR_KEYS) {
		const found = config.inspect(key);
		const isSet = found?.globalValue !== undefined || found?.workspaceValue !== undefined;
		if (!isSet && presets.scalars[key] !== undefined) {
			scalars[key] = presets.scalars[key];
			fromPreset.push(key);
		} else {
			scalars[key] = config.get(key);
		}
	}

	const browserProblems: OptionsView['browserProblems'] = [];
	const browserShortcuts = unique(list('browserShortcuts').flatMap(({ value, origin }) => {
		try {
			return [{ ...toBrowserShortcut(value), origin }];
		} catch (e) {
			browserProblems.push({ name: String((value as { name?: unknown } | null)?.name ?? 'Unnamed'), problem: (e as Error).message, origin });
			return [];
		}
	}), entry => entry.name);

	const environment = readEnvironment();
	if (!(scalars.scriptExtensions as string[]).length) {
		scalars.scriptExtensions = PROFILES[environment.active].scriptExtensions;
	}

	return {
		environment,
		presets: presetsInfo,
		aliasFiles: paths('aliasFiles'),
		scriptLocations: paths('scriptLocations'),
		shortcuts: named<ShortcutDef>('shortcuts', toShortcut),
		servers: named<ServerDef>('servers', toServer),
		clusters: named<ClusterDef>('clusters', toCluster),
		browserShortcuts,
		browserProblems,
		scalars: scalars as unknown as Scalars,
		fromPreset,
	};
}

function unique<T>(items: T[], key: (item: T) => string): T[] {
	const seen = new Set<string>();
	return items.filter(item => !seen.has(key(item)) && seen.add(key(item)));
}

function loadPresets(ctx: PathContext): OptionsView['presets'] & { presets: Presets } {
	const empty = parsePresets('{}').presets;
	const setting = settings().get<string>('presetsFile')?.trim();
	const file = resolvePath(setting || PRESETS_FILE, ctx);
	if (!file) {
		return {
			presets: empty,
			configured: !!setting,
			path: setting || undefined,
			problems: setting ? ['The presets file was not found.'] : [],
		};
	}
	try {
		const { presets, problems } = parsePresets(fs.readFileSync(file, 'utf8'));
		return { presets, configured: !!setting, path: file, name: presets.name, problems };
	} catch (e) {
		return { presets: empty, configured: !!setting, path: file, problems: [(e as Error).message] };
	}
}

/** Adds a path to a list. Paths in the workspace go to workspace settings, others to user settings. */
export async function addPath(list: PathList, value: string): Promise<void> {
	const portable = path.isAbsolute(value) ? toPortable(value, pathContext()) : value.trim();
	const personal = /^~\/(?!\.\.\.)/.test(portable) || path.isAbsolute(portable);
	await append(list, portable, personal ? vscode.ConfigurationTarget.Global : defaultTarget());
}

export async function addNamed(list: 'shortcuts' | 'servers' | 'clusters' | 'browserShortcuts', value: ShortcutDef | ServerDef | ClusterDef | NewBrowserShortcut, target = defaultTarget()): Promise<void> {
	// Drop undefined fields so they aren't written as empty settings
	await append(list, JSON.parse(JSON.stringify(value)), target, entry => (entry as ShortcutDef)?.name === value.name);
}

async function append(key: ListKey, value: unknown, target: vscode.ConfigurationTarget, replaces = (v: unknown) => v === value) {
	const current = valueAt(key, target).filter(v => !replaces(v));
	await settings().update(key, [...current, value], target);
}

export async function removeEntry(list: ListKey, key: string, origin: Origin): Promise<void> {
	if (origin === 'preset') {
		return;
	}
	const target = origin === 'user' ? vscode.ConfigurationTarget.Global : vscode.ConfigurationTarget.Workspace;
	const kept = valueAt(list, target).filter(v => {
		const id = typeof v === 'string' ? v : (v as { name?: unknown } | null)?.name;
		return typeof id !== 'string' || id.trim() !== key.trim();
	});
	await settings().update(list, kept.length ? kept : undefined, target);
}

function valueAt(key: ListKey, target: vscode.ConfigurationTarget): unknown[] {
	const found = settings().inspect<unknown[]>(key);
	const value = target === vscode.ConfigurationTarget.Global ? found?.globalValue : found?.workspaceValue;
	return Array.isArray(value) ? value : [];
}

export async function setScalar(key: keyof Scalars, value: unknown): Promise<void> {
	const inWorkspace = settings().inspect(key)?.workspaceValue !== undefined;
	await settings().update(key, value, inWorkspace ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global);
}

export async function setPresetsFile(file: string | undefined): Promise<void> {
	if (file === undefined) {
		const found = settings().inspect('presetsFile');
		if (found?.workspaceValue !== undefined) {
			await settings().update('presetsFile', undefined, vscode.ConfigurationTarget.Workspace);
		}
		if (found?.globalValue !== undefined) {
			await settings().update('presetsFile', undefined, vscode.ConfigurationTarget.Global);
		}
		return;
	}
	await settings().update('presetsFile', toPortable(file, pathContext()), defaultTarget());
}

/** The current setup as presets file content. */
export function exportPresets(options: OptionsView): string {
	const { scriptExtensions, ...scalars } = options.scalars;
	// The usual file types depend on each person's system, so only a custom list is worth sharing
	const isCustom = scriptExtensions.join() !== PROFILES[options.environment.active].scriptExtensions.join();
	const plain = ({ origin: _, ...rest }: { origin: Origin }) => rest;
	return JSON.stringify({
		name: vscode.workspace.name ?? 'My presets',
		aliasFiles: options.aliasFiles.map(e => e.value),
		scriptLocations: options.scriptLocations.map(e => e.value),
		shortcuts: options.shortcuts.map(plain),
		servers: options.servers.map(plain),
		clusters: options.clusters.map(plain),
		browserShortcuts: options.browserShortcuts.map(plain),
		...scalars,
		...isCustom && { scriptExtensions },
	}, undefined, '\t') + '\n';
}

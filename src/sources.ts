import * as fs from 'fs';
import * as path from 'path';
import { aliasShell, parseAliases } from './aliases';
import { pathContext } from './config';
import { relativeInside, resolvePath, shortLabel } from './paths';
import { guessArea, packageManager, Project } from './project';
import { aliasExecution, commandExecution, Execution, isScript, scriptExecution, shellExecution } from './runner';
import { AliasSource } from './terminals';
import { GroupView, ItemView, OptionsView, Origin, PathEntryView } from './shared';

export interface Item extends ItemView {
	execution: Execution;
	source?: { file: string; line: number };
	alias?: AliasSource;
}

export interface Group extends GroupView { items: Item[] }

/** Collects everything that can be run, grouped by the file or folder it comes from. */
export async function loadGroups(options: OptionsView, projects: Project[]): Promise<Group[]> {
	return [
		...shortcutGroups(options),
		...await Promise.all(options.aliasFiles.map(loadAliasFile)),
		...await Promise.all(options.scriptLocations.map(entry => loadScripts(entry, options))),
		...options.scalars.includePackageScripts ? packageGroups(projects) : [],
	];
}

function missing(kind: 'alias' | 'script', entry: PathEntryView): Group {
	return { id: `${kind}:${entry.value}`, kind, short: entry.value, full: entry.value, items: [], problem: 'Not found on this machine' };
}

/** The workspace folder that contains a path, or the first one. */
function workspaceRoot(file: string): string | undefined {
	const { folders } = pathContext();
	return folders.find(folder => relativeInside(folder, file) !== undefined) ?? folders[0];
}

const relativePath = (file: string) => {
	const root = workspaceRoot(file);
	return root ? relativeInside(root, file) ?? '' : '';
};

function shortcutGroups(options: OptionsView): Group[] {
	const ctx = pathContext();
	const labels: Record<Origin, string> = { workspace: 'Workspace shortcuts', user: 'My shortcuts', preset: 'Preset shortcuts' };
	const sources: Record<Origin, string> = { workspace: 'Workspace settings', user: 'User settings', preset: options.presets.path ?? '' };
	return (['workspace', 'user', 'preset'] as const).flatMap(origin => {
		const items = options.shortcuts.filter(s => s.origin === origin).map((shortcut): Item => ({
			id: `shortcut:${shortcut.name}`,
			kind: 'shortcut',
			name: shortcut.name,
			detail: shortcut.command,
			area: shortcut.area ?? guessArea(shortcut.command),
			openable: false,
			execution: args => {
				const cwd = shortcut.cwd ? resolvePath(shortcut.cwd, ctx) : ctx.folders[0];
				if (shortcut.cwd && !cwd) {
					throw new Error(`The folder "${shortcut.cwd}" was not found.`);
				}
				return shellExecution(shortcut.command, cwd)(args);
			},
		}));
		return items.length ? [{ id: `shortcut:${origin}`, kind: 'shortcut' as const, short: labels[origin], full: sources[origin], items }] : [];
	});
}

async function loadAliasFile(entry: PathEntryView): Promise<Group> {
	const file = entry.resolved;
	if (!file) {
		return missing('alias', entry);
	}
	const group: Group = { id: `alias:${file}`, kind: 'alias', short: shortLabel(file, pathContext()), full: file, items: [] };
	try {
		const shell = aliasShell(file);
		const cwd = workspaceRoot(file) ?? path.dirname(file);
		group.items = parseAliases(await fs.promises.readFile(file, 'utf8'), shell).map(alias => ({
			id: `alias:${file}:${alias.name}`,
			kind: 'alias',
			name: alias.name,
			detail: alias.detail,
			editable: alias.span !== undefined,
			area: guessArea(alias.detail, relativePath(file)),
			openable: true,
			source: { file, line: alias.line },
			alias: { file, shell, name: alias.name, detail: alias.detail },
			execution: aliasExecution(file, shell, alias.name, alias.detail, cwd),
		}));
	} catch (e) {
		group.problem = `Could not read this file: ${(e as Error).message}`;
	}
	return group;
}

async function loadScripts(entry: PathEntryView, options: OptionsView): Promise<Group> {
	const location = entry.resolved;
	if (!location) {
		return missing('script', entry);
	}
	const group: Group = { id: `script:${location}`, kind: 'script', short: shortLabel(location, pathContext()), full: location, items: [] };
	try {
		const isFolder = (await fs.promises.stat(location)).isDirectory();
		const extensions = new Set(options.scalars.scriptExtensions.map(e => '.' + e.toLowerCase().replace(/^\./, '')));
		const files = isFolder
			? (await fs.promises.readdir(location, { withFileTypes: true }))
				.filter(e => !e.isDirectory() && (!path.extname(e.name) || extensions.has(path.extname(e.name).toLowerCase())))
				.map(e => path.join(location, e.name))
				.sort((a, b) => a.localeCompare(b))
			: [location];
		const scripts = (await Promise.all(files.map(async file => ({ file, text: await readStart(file) }))))
			.filter(({ file, text }) => !isFolder || isScript(path.basename(file), text, extensions, options.environment.active === 'windows'));
		group.items = scripts.map(({ file, text }): Item => {
			const cwd = options.scalars.scriptCwd === 'script' ? path.dirname(file) : workspaceRoot(file) ?? path.dirname(file);
			return {
				id: `script:${file}`,
				kind: 'script',
				name: path.basename(file),
				detail: describe(text) ?? relativePath(file),
				area: guessArea(text, relativePath(file)),
				openable: true,
				source: { file, line: 0 },
				execution: scriptExecution(file, cwd, text),
			};
		});
	} catch (e) {
		group.problem = `Could not read this location: ${(e as Error).message}`;
	}
	return group;
}

async function readStart(file: string): Promise<string> {
	try {
		const handle = await fs.promises.open(file);
		try {
			const { buffer, bytesRead } = await handle.read(Buffer.alloc(4096), 0, 4096, 0);
			return buffer.toString('utf8', 0, bytesRead);
		} finally {
			await handle.close();
		}
	} catch {
		return '';
	}
}

/** The comment at the top of a script, if there is one. */
function describe(text: string): string | undefined {
	for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/).slice(0, 6)) {
		if (/^#!/.test(line) || /^\s*$/.test(line) || /^@echo off/i.test(line)) {
			continue;
		}
		return /^\s*(?:#+|\/\/+|::|rem\s)\s*(\S.*)$/i.exec(line)?.[1];
	}
	return undefined;
}

function packageGroups(projects: Project[]): Group[] {
	return projects.filter(p => Object.keys(p.scripts).length).map(project => {
		const manager = packageManager(project.dir, workspaceRoot(project.dir) ?? project.dir);
		return {
			id: `package:${project.file}`,
			kind: 'package',
			short: shortLabel(project.file, pathContext()),
			full: project.file,
			items: Object.entries(project.scripts).filter(([, command]) => typeof command === 'string').map(([name, command]): Item => ({
				id: `package:${project.file}:${name}`,
				kind: 'package',
				name,
				detail: command,
				area: project.area,
				openable: true,
				source: { file: project.file, line: 0 },
				execution: args => commandExecution(manager, ['run', name, ...(manager === 'npm' && args ? ['--'] : [])], project.dir)(args),
			})),
		};
	});
}

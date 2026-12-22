import * as fs from 'fs';
import * as path from 'path';

export interface PathContext {
	home: string;
	/** Workspace folder paths, in order. */
	folders: string[];
}

const SKIP_DIRS = new Set(['node_modules', '.git', '.vs', 'obj', 'dist', '.next']);
const MAX_DEPTH = 6;
const MAX_DIRS = 3000;

const slash = (p: string) => p.replace(/\\/g, '/');
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Returns `target` relative to `base` with forward slashes, or undefined if it is outside. */
export function relativeInside(base: string, target: string): string | undefined {
	const rel = path.relative(base, target);
	if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
		return undefined;
	}
	return slash(rel);
}

/**
 * Finds the existing file or folder that a configured path refers to on this machine.
 *
 * Supports `~`, `${workspaceFolder}`, `${env:NAME}`, workspace-relative paths, and `...` for
 * "any folders in between". An absolute path from another machine is matched to the same place
 * in the open workspace when the repository layout is identical.
 */
export function resolvePath(raw: string, ctx: PathContext): string | undefined {
	let value = slash(raw.trim()).replace(/\$\{env:(\w+)\}/g, (_, name) => slash(process.env[name] ?? ''));
	value = value.replace(/^\$\{userHome\}/, '~');
	if (!value) {
		return undefined;
	}
	const wsPrefix = /^\$\{workspaceFolder\}\/?/;
	const inWorkspace = wsPrefix.test(value);
	value = value.replace(wsPrefix, '');

	if (value.split('/').includes('...')) {
		return resolveWildcard(value, ctx);
	}
	if (!inWorkspace) {
		if (value === '~' || value.startsWith('~/')) {
			return existing(path.join(ctx.home, value.slice(1))) ?? resolveForeign(value, ctx);
		}
		// Git Bash style: /c/Users/... on Windows
		if (process.platform === 'win32') {
			value = value.replace(/^\/([a-zA-Z])\//, '$1:/');
		}
		if (path.isAbsolute(value) || /^[a-zA-Z]:\//.test(value)) {
			return (path.isAbsolute(value) ? existing(value) : undefined) ?? resolveForeign(value, ctx);
		}
	}
	return first(ctx.folders, folder => existing(path.join(folder, value)));
}

function resolveWildcard(value: string, ctx: PathContext): string | undefined {
	const parts = value.split('/');
	const anchor = parts.slice(0, parts.indexOf('...')).join('/');
	const tail = parts.slice(parts.lastIndexOf('...') + 1).filter(Boolean).join('/');
	if (!tail) {
		return undefined;
	}
	// "..." matches any number of folders, including none
	const rest = parts.slice(parts.indexOf('...')).filter(Boolean)
		.map(p => p === '...' ? '(?:[^/]+/)*' : escapeRegExp(p) + '/').join('').replace(/\/$/, '');
	const pattern = new RegExp('(?:^|/)' + rest + '$', process.platform === 'win32' ? 'i' : '');
	const accept = (dir: string) => {
		const found = existing(path.join(dir, tail));
		return found && pattern.test(slash(found)) ? found : undefined;
	};

	// "~/.../" means "wherever it lives on this machine", so look around the workspace
	if (anchor === '' || anchor === '~') {
		return first(ctx.folders, folder => accept(folder))
			?? first(ctx.folders, folder => searchDown(folder, accept))
			?? first(ctx.folders, folder => first(ancestors(folder), accept));
	}
	const base = resolvePath(anchor, ctx);
	return base && searchDown(base, accept);
}

/** Matches a path written on another machine against the same layout in this workspace. */
function resolveForeign(value: string, ctx: PathContext): string | undefined {
	const parts = value.split('/').filter(Boolean);
	return first(ctx.folders, folder => {
		const at = parts.lastIndexOf(path.basename(folder));
		const byName = at >= 0 && at < parts.length - 1
			? existing(path.join(folder, ...parts.slice(at + 1)))
			: undefined;
		if (byName) {
			return byName;
		}
		// The clone may have another name: accept a match of at least two segments
		for (let i = 1; i <= parts.length - 2; i++) {
			const found = existing(path.join(folder, ...parts.slice(i)));
			if (found) {
				return found;
			}
		}
		return undefined;
	});
}

function searchDown(root: string, accept: (dir: string) => string | undefined): string | undefined {
	let level = [root];
	let visited = 0;
	for (let depth = 0; depth <= MAX_DEPTH && level.length; depth++) {
		const next: string[] = [];
		for (const dir of level) {
			const found = accept(dir);
			if (found) {
				return found;
			}
			if (++visited > MAX_DIRS) {
				return undefined;
			}
			try {
				for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
					if (entry.isDirectory() && !SKIP_DIRS.has(entry.name)) {
						next.push(path.join(dir, entry.name));
					}
				}
			} catch {
				// Unreadable folder
			}
		}
		level = next;
	}
	return undefined;
}

function ancestors(dir: string): string[] {
	const result: string[] = [];
	for (let parent = path.dirname(dir); parent !== dir; dir = parent, parent = path.dirname(dir)) {
		result.push(parent);
	}
	return result;
}

function existing(p: string): string | undefined {
	return fs.existsSync(p) ? path.resolve(p) : undefined;
}

function first<T, R>(list: T[], fn: (item: T) => R | undefined): R | undefined {
	for (const item of list) {
		const result = fn(item);
		if (result !== undefined) {
			return result;
		}
	}
	return undefined;
}

/** Writes a path so that it still works on another machine, where possible. */
export function toPortable(full: string, ctx: PathContext): string {
	for (const folder of ctx.folders) {
		const rel = relativeInside(folder, full);
		if (rel !== undefined) {
			return rel ? '${workspaceFolder}/' + rel : '${workspaceFolder}';
		}
	}
	const rel = relativeInside(ctx.home, full);
	return rel ? '~/' + rel : slash(full);
}

/** A short label such as "./scripts" or "…/tools/deploy". */
export function shortLabel(full: string, ctx: PathContext): string {
	const portable = toPortable(full, ctx).replace('${workspaceFolder}', '.');
	const parts = portable.split('/');
	return parts.length <= 3 ? portable : '…/' + parts.slice(-2).join('/');
}

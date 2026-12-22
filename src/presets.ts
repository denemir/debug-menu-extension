import { Area, ClusterDef, Scalars, ServerDef, ShortcutDef } from './shared';

export const PRESETS_FILE = '.debugmenu.json';

export interface Presets {
	name?: string;
	aliasFiles: string[];
	scriptLocations: string[];
	shortcuts: ShortcutDef[];
	servers: ServerDef[];
	clusters: ClusterDef[];
	/** Checked together with those from the settings, so that problems are shown next to them. */
	browserShortcuts: unknown[];
	scalars: Partial<Scalars>;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
const toArea = (v: unknown): Area | undefined => v === 'frontend' || v === 'backend' ? v : undefined;

const isStringList = (v: unknown) => Array.isArray(v) && v.every(isText);
const SCALAR_CHECKS: Record<keyof Scalars, (v: unknown) => boolean> = {
	includePackageScripts: v => typeof v === 'boolean',
	detectServers: v => typeof v === 'boolean',
	confirmBeforeRun: v => typeof v === 'boolean',
	confirmAliasEdits: v => typeof v === 'boolean',
	scriptExtensions: isStringList,
	scriptCwd: v => v === 'workspace' || v === 'script',
	aliasTerminal: v => v === 'current' || v === 'new',
	revealTerminal: v => v === 'always' || v === 'silent' || v === 'never',
	serverCheckInterval: v => typeof v === 'number' && Number.isFinite(v) && v >= 0,
	podCheckInterval: v => typeof v === 'number' && Number.isFinite(v) && v >= 0,
};

export const SCALAR_KEYS = Object.keys(SCALAR_CHECKS) as (keyof Scalars)[];

export function isValidScalar(key: string, value: unknown): key is keyof Scalars {
	return Object.hasOwn(SCALAR_CHECKS, key) && SCALAR_CHECKS[key as keyof Scalars](value);
}

export function toShortcut(v: unknown): ShortcutDef | undefined {
	if (!isObject(v) || !isText(v.name) || !isText(v.command)) {
		return undefined;
	}
	return { name: v.name.trim(), command: v.command.trim(), cwd: isText(v.cwd) ? v.cwd.trim() : undefined, area: toArea(v.area) };
}

export function toServer(v: unknown): ServerDef | undefined {
	if (!isObject(v) || !isText(v.name)) {
		return undefined;
	}
	const url = normalizeAddress(v.url);
	return url ? { name: v.name.trim(), url, area: toArea(v.area) } : undefined;
}

export function toCluster(v: unknown): ClusterDef | undefined {
	if (!isObject(v) || !isText(v.name) || !isText(v.context)) {
		return undefined;
	}
	const optional = (value: unknown) => isText(value) ? value.trim() : undefined;
	return { name: v.name.trim(), context: v.context.trim(), namespace: optional(v.namespace), kubeconfig: optional(v.kubeconfig) };
}

/** Accepts a URL, "host:port", or just a port. Use tcp:// for services that don't speak HTTP. */
export function normalizeAddress(value: unknown): string | undefined {
	let text = typeof value === 'number' ? String(value) : isText(value) ? value.trim() : '';
	if (/^\d+$/.test(text)) {
		text = `http://localhost:${text}`;
	} else if (text && !/^\w+:\/\//.test(text)) {
		text = `http://${text}`;
	}
	try {
		const url = new URL(text);
		const ok = url.hostname && (/^https?:$/.test(url.protocol) || (url.protocol === 'tcp:' && url.port));
		return ok ? text : undefined;
	} catch {
		return undefined;
	}
}

/** Reads a presets file. Invalid entries are skipped and reported instead of failing the whole file. */
export function parsePresets(text: string): { presets: Presets; problems: string[] } {
	const presets: Presets = { aliasFiles: [], scriptLocations: [], shortcuts: [], servers: [], clusters: [], browserShortcuts: [], scalars: {} };
	const problems: string[] = [];
	let data: unknown;
	try {
		data = JSON.parse(text.replace(/^\uFEFF/, ''));
	} catch (e) {
		return { presets, problems: [`Not valid JSON: ${(e as Error).message}`] };
	}
	if (!isObject(data)) {
		return { presets, problems: ['The file must contain a JSON object.'] };
	}

	const readList = <T>(key: string, convert: (v: unknown) => T | undefined): T[] => {
		const value = (data as Record<string, unknown>)[key];
		if (value === undefined) {
			return [];
		}
		if (!Array.isArray(value)) {
			problems.push(`"${key}" must be a list.`);
			return [];
		}
		return value.flatMap((entry, i) => {
			const converted = convert(entry);
			if (converted === undefined) {
				problems.push(`"${key}" entry ${i + 1} is not valid.`);
				return [];
			}
			return [converted];
		});
	};

	const text_ = (v: unknown) => isText(v) ? v.trim() : undefined;
	presets.name = text_(data.name);
	presets.aliasFiles = readList('aliasFiles', text_);
	presets.scriptLocations = readList('scriptLocations', text_);
	presets.shortcuts = readList('shortcuts', toShortcut);
	presets.servers = readList('servers', toServer);
	presets.clusters = readList('clusters', toCluster);
	presets.browserShortcuts = readList('browserShortcuts', v => v ?? {});
	for (const key of SCALAR_KEYS) {
		const value = data[key];
		if (value === undefined) {
			continue;
		}
		if (isValidScalar(key, value)) {
			Object.assign(presets.scalars, { [key]: value });
		} else {
			problems.push(`"${key}" has an invalid value.`);
		}
	}
	return { presets, problems };
}

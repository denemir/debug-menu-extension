import * as path from 'path';

export type AliasShell = 'bash' | 'zsh' | 'powershell' | 'json';

export interface AliasDef {
	name: string;
	/** What the alias expands to, for display. */
	detail: string;
	/** Zero-based line of the definition. */
	line: number;
	/** The part of the line that an edit replaces. Undefined when the definition is too complex to edit safely. */
	span?: [start: number, end: number];
}

export function aliasShell(file: string): AliasShell {
	const base = path.basename(file).toLowerCase();
	if (/\.(ps1|psm1)$/.test(base)) {
		return 'powershell';
	}
	if (base.endsWith('.json')) {
		return 'json';
	}
	return base.includes('zsh') ? 'zsh' : 'bash';
}

/** Lists the aliases and top-level functions in a file. A later definition replaces an earlier one. */
export function parseAliases(text: string, shell: AliasShell): AliasDef[] {
	const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
	const found = new Map<string, AliasDef>();
	const add = (name: string, detail: string, line: number, span?: [number, number]) => {
		if (!name.startsWith('_')) {
			found.set(name, { name, detail: detail.trim(), line, span });
		}
	};

	if (shell === 'json') {
		const data = JSON.parse(lines.join('\n'));
		for (const [name, command] of Object.entries(data?.aliases ?? data ?? {})) {
			if (typeof command === 'string') {
				add(name, command, Math.max(0, lines.findIndex(l => l.includes(JSON.stringify(name)))), [0, 0]);
			}
		}
		return [...found.values()];
	}

	lines.forEach((line, i) => {
		if (shell === 'powershell') {
			const alias = /^\s*(?:Set|New)-Alias\s+(.+)$/i.exec(line);
			if (alias) {
				const tokens = splitArgs(alias[1]);
				const named = (flag: string) => {
					const at = tokens.findIndex(t => t.toLowerCase() === flag);
					return at >= 0 ? tokens[at + 1] : undefined;
				};
				const name = named('-name') ?? tokens[0];
				const value = named('-value') ?? (named('-name') ? undefined : tokens[1]);
				if (name && value && !name.startsWith('-')) {
					const isSimple = tokens.length === (named('-name') ? 4 : 2) && !/[#;|]/.test(alias[1]);
					add(name, value, i, isSimple ? [line.search(/\S/), line.length] : undefined);
				}
				return;
			}
			const fn = /^function\s+(?:global:)?([\w-]+)/i.exec(line);
			if (fn) {
				const body = /^function\s+[\w-]+\s*\{\s*(.+?)\s+@args\s*\}\s*$/i.exec(line)?.[1];
				add(fn[1], body ?? 'function', i, body ? [0, line.length] : undefined);
			}
			return;
		}
		const alias = /^(\s*alias\s+(?:--\s+)?)([^\s=-][^\s=]*)=(.*)$/.exec(line);
		if (alias) {
			const [, prefix, name, value] = alias;
			const word = readShellWord(value);
			const start = prefix.length;
			add(name, word.text, i, word.simple ? [start, start + name.length + 1 + word.end] : undefined);
			return;
		}
		const fn = /^(?:function\s+([\w:.-]+)|([\w:.-]+)\s*\(\s*\))/.exec(line);
		if (fn) {
			add(fn[1] ?? fn[2], 'function', i);
		}
	});
	return [...found.values()];
}

/** Reads one shell word, joining adjacent quoted parts: 'it'\''s' becomes it's. `simple` is false if it continues on the next line. */
function readShellWord(text: string): { text: string; end: number; simple: boolean } {
	let out = '';
	let quote = '';
	let i = 0;
	for (; i < text.length; i++) {
		const c = text[i];
		if (quote) {
			if (c === quote) {
				quote = '';
			} else if (c === '\\' && quote === '"' && /["\\$`]/.test(text[i + 1] ?? '')) {
				out += text[++i];
			} else {
				out += c;
			}
		} else if (c === '\'' || c === '"') {
			quote = c;
		} else if (c === '\\' && i + 1 < text.length) {
			out += text[++i];
		} else if (/[\s;]/.test(c)) {
			break;
		} else {
			out += c;
		}
	}
	return { text: out, end: i, simple: !quote && !text.endsWith('\\') && !/\$['"]/.test(text.slice(0, i)) };
}

/** Splits user-typed arguments on spaces, keeping quoted text together. Backslashes are literal. */
export function splitArgs(text: string): string[] {
	const args: string[] = [];
	const pattern = /(?:[^\s"']+|"[^"]*"|'[^']*')+/g;
	for (const match of text.match(pattern) ?? []) {
		args.push(match.replace(/"([^"]*)"|'([^']*)'/g, (_, a, b) => a ?? b));
	}
	return args;
}

/** Explains what is wrong with a new name or command, if anything. */
export function checkAlias(shell: AliasShell, name: string, command: string): string | undefined {
	const allowed = shell === 'json' ? /\S/ : shell === 'powershell' ? /^[a-z][\w-]*$/i : /^[a-z0-9.:@%+][\w.:@%+,-]*$/i;
	if (!allowed.test(name)) {
		return 'Use a name that starts with a letter and has no spaces or special characters.';
	}
	return !command.trim() || /[\r\n]/.test(command) ? 'Enter a command on a single line.' : undefined;
}

function definition(shell: AliasShell, name: string, command: string): string {
	if (shell !== 'powershell') {
		return `${name}='${command.replace(/'/g, '\'\\\'\'')}'`;
	}
	// A PowerShell alias can only stand for a single command, without arguments
	return /^[\w.:\\/-]+$/.test(command) ? `Set-Alias -Name ${name} -Value ${command}` : `function ${name} { ${command} @args }`;
}

/** Adds an alias to a file's text, or changes the one called `original`. */
export function writeAlias(text: string, shell: AliasShell, name: string, command: string, original?: string): { text: string; before?: string; after: string } {
	const problem = checkAlias(shell, name, command);
	if (problem) {
		throw new Error(problem);
	}
	const existing = parseAliases(text, shell);
	const same = (a: string, b?: string) => shell === 'powershell' ? a.toLowerCase() === b?.toLowerCase() : a === b;
	if (existing.some(a => same(a.name, name) && !same(a.name, original))) {
		throw new Error(`"${name}" already exists in this file.`);
	}
	const old = original === undefined ? undefined : existing.find(a => a.name === original);
	if (original !== undefined && !old?.span) {
		throw new Error(`"${original}" can't be edited here. Open the file to change it.`);
	}
	const eol = text.includes('\r\n') ? '\r\n' : '\n';

	if (shell === 'json') {
		const data = JSON.parse(text.replace(/^\uFEFF/, ''));
		const nested = data.aliases && typeof data.aliases === 'object';
		const entries = Object.entries(nested ? data.aliases : data);
		const next = Object.fromEntries(old ? entries.map(([k, v]) => k === original ? [name, command] : [k, v]) : [...entries, [name, command]]);
		const indent = /\n([ \t]+)"/.exec(text)?.[1] ?? '\t';
		const line = (k: string, v: string) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`;
		return {
			text: (JSON.stringify(nested ? { ...data, aliases: next } : next, undefined, indent) + '\n').replace(/\n/g, eol),
			before: old && line(old.name, old.detail), after: line(name, command),
		};
	}

	const lines = text.split(/\r?\n/);
	if (old?.span) {
		const before = lines[old.line];
		const after = before.slice(0, old.span[0]) + definition(shell, name, command) + before.slice(old.span[1]);
		lines[old.line] = after;
		return { text: lines.join(eol), before: before.trim(), after: after.trim() };
	}
	const after = (shell === 'powershell' ? '' : 'alias ') + definition(shell, name, command);
	const base = text && !text.endsWith('\n') ? text + eol : text;
	return { text: base + after + eol, after };
}

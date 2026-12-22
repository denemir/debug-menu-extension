import * as path from 'path';

export type AliasShell = 'bash' | 'zsh' | 'powershell' | 'json';

export interface AliasDef {
	name: string;
	/** What the alias expands to, for display. */
	detail: string;
	/** Zero-based line of the definition. */
	line: number;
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
	const add = (name: string, detail: string, line: number) => {
		if (!name.startsWith('_')) {
			found.set(name, { name, detail: detail.trim(), line });
		}
	};

	if (shell === 'json') {
		const data = JSON.parse(lines.join('\n'));
		for (const [name, command] of Object.entries(data?.aliases ?? data ?? {})) {
			if (typeof command === 'string') {
				add(name, command, Math.max(0, lines.findIndex(l => l.includes(JSON.stringify(name)))));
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
					add(name, value, i);
				}
				return;
			}
			const fn = /^function\s+(?:global:)?([\w-]+)/i.exec(line);
			if (fn) {
				add(fn[1], 'function', i);
			}
			return;
		}
		const alias = /^\s*alias\s+(?:--\s+)?([^\s=-][^\s=]*)=(.*)$/.exec(line);
		if (alias) {
			add(alias[1], readShellWord(alias[2]), i);
			return;
		}
		const fn = /^(?:function\s+([\w:.-]+)|([\w:.-]+)\s*\(\s*\))/.exec(line);
		if (fn) {
			add(fn[1] ?? fn[2], 'function', i);
		}
	});
	return [...found.values()];
}

/** Reads one shell word, joining adjacent quoted parts: 'it'\''s' becomes it's. */
function readShellWord(text: string): string {
	let out = '';
	let quote = '';
	for (let i = 0; i < text.length; i++) {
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
	return out;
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

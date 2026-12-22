import * as vscode from 'vscode';
import { BrowserArg } from '../shared';

const color = (code: number) => (text: string) => `\x1b[${code}m${text}\x1b[0m`;
export const [red, green, yellow, dim] = [31, 32, 33, 90].map(color);

/** Shows how a run goes, and asks for arguments that weren't given. */
export class RunTerminal implements vscode.Pseudoterminal {
	private readonly written = new vscode.EventEmitter<string>();
	readonly onDidWrite = this.written.event;
	/** What was written before the terminal was ready. */
	private early?: string[] = [];
	private line = '';
	private question?: { secret: boolean; answer(text: string): void };

	constructor(private readonly cancel: () => void) {}

	open() {
		const early = this.early?.join('') ?? '';
		this.early = undefined;
		this.written.fire(early);
	}

	close() {
		this.cancel();
	}

	write(text: string) {
		const converted = text.replace(/\r?\n/g, '\r\n');
		if (this.early) {
			this.early.push(converted);
		} else {
			this.written.fire(converted);
		}
	}

	print(text = '') {
		this.write(`${text}\n`);
	}

	handleInput(data: string) {
		if (data === '\x03') {
			return this.cancel();
		}
		if (data.startsWith('\x1b') && !data.startsWith('\x1b[200~')) {
			return; // Arrow keys and the like
		}
		for (const char of data.replace(/\x1b\[20[01]~/g, '')) {  
			if (!this.question) {
				return;
			}
			if (char === '\r' || char === '\n') {
				const { answer } = this.question;
				const text = this.line;
				this.line = '';
				this.question = undefined;
				this.print();
				answer(text);
			} else if (char === '\x7f' || char === '\b') {
				if (this.line) {
					this.line = [...this.line].slice(0, -1).join('');
					this.write('\b \b');
				}
			} else if (char >= ' ') {
				this.line += char;
				this.write(this.question.secret ? '•' : char);
			}
		}
	}

	private read(prompt: string, secret = false): Promise<string> {
		this.write(prompt);
		return new Promise(answer => this.question = { secret, answer });
	}

	async ask(arg: BrowserArg): Promise<string> {
		const label = arg.label ?? arg.name;
		if (!arg.options) {
			for (;;) {
				const text = await this.read(`${label}: `, arg.secret);
				if (text) {
					return text;
				}
			}
		}
		this.print(`${label}:`);
		arg.options.forEach((option, i) => this.print(`  ${i + 1}. ${option.label}`));
		for (;;) {
			const text = (await this.read(`Choose 1-${arg.options.length}: `)).trim();
			const picked = arg.options.find(o => [o.label, o.value].some(v => v.toLowerCase() === text.toLowerCase())) ?? arg.options[Number(text) - 1];
			if (picked) {
				return picked.value;
			}
		}
	}

	async confirm(question: string): Promise<boolean> {
		return /^y(es)?$/i.test((await this.read(`${question} (y/N) `)).trim());
	}
}

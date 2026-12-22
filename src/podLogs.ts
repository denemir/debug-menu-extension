import type { IncomingMessage } from 'http';
import * as vscode from 'vscode';
import { explainError, stream } from './kubeApi';
import { Connection } from './kubeconfig';

/** Shows a pod's logs in a terminal tab. Several containers are followed together, each line marked with its container. */
export class LogTerminal implements vscode.Pseudoterminal {
	private readonly written = new vscode.EventEmitter<string>();
	readonly onDidWrite = this.written.event;
	private readonly responses: IncomingMessage[] = [];
	private closed = false;

	constructor(
		private readonly connection: () => Promise<Connection>,
		private readonly paths: { container: string; path: string }[],
		private readonly ended: (exitCode?: number) => void,
	) {}

	async open() {
		const results = await Promise.all(this.paths.map(({ container, path }) =>
			this.follow(path, this.paths.length > 1 ? `[${container}] ` : '').then(() => true, error => {
				this.write(`${explainError(error)}\n`);
				return false;
			})));
		if (!this.closed) {
			this.write('--- End of logs ---\n');
			this.ended(results.every(Boolean) ? 0 : 1);
		}
	}

	private async follow(path: string, prefix: string) {
		const response = await stream(await this.connection(), path);
		this.responses.push(response);
		if (this.closed) {
			response.destroy();
			return;
		}
		let rest = '';
		for await (const chunk of response) {
			const lines = (rest + chunk).split('\n');
			rest = lines.pop() ?? '';
			if (lines.length) {
				this.write(lines.map(line => `${prefix}${line}\n`).join(''));
			}
		}
		if (rest) {
			this.write(`${prefix}${rest}\n`);
		}
	}

	private write(text: string) {
		this.written.fire(text.replace(/\r?\n/g, '\r\n'));
	}

	/** Called when the user closes the terminal, and by the Stop logs button. */
	close() {
		if (!this.closed) {
			this.closed = true;
			this.responses.forEach(response => response.destroy());
			this.ended();
		}
	}
}

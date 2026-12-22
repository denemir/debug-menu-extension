import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { onPath } from '../runner';

type Params = Record<string, unknown>;
export interface CdpEvent { method: string; params: Params; sessionId?: string }
export interface Target { targetId: string; type: string; url: string; title: string; attached?: boolean }

/** Speaks the Chrome DevTools Protocol to a running browser. */
export class Browser {
	private next = 0;
	private readonly waiting = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
	private readonly listeners = new Set<(event: CdpEvent) => void>();
	private readonly closers = new Set<() => void>();
	isOpen = true;

	private constructor(private readonly socket: WebSocket, readonly port: number) {
		socket.onmessage = ({ data }) => {
			const message = JSON.parse(String(data));
			const request = this.waiting.get(message.id);
			if (request) {
				this.waiting.delete(message.id);
				if (message.error) {
					request.reject(new Error(message.error.message));
				} else {
					request.resolve(message.result);
				}
			} else if (message.method) {
				this.listeners.forEach(listener => listener(message));
			}
		};
		socket.onclose = () => {
			this.isOpen = false;
			this.waiting.forEach(({ reject }) => reject(new Error('The browser was closed.')));
			this.waiting.clear();
			this.closers.forEach(run => run());
		};
	}

	static async connect(port: number, endpoint?: string): Promise<Browser> {
		if (!endpoint) {
			const response = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(3000) });
			endpoint = new URL((await response.json() as { webSocketDebuggerUrl: string }).webSocketDebuggerUrl).pathname;
		}
		const socket = new WebSocket(`ws://127.0.0.1:${port}${endpoint}`);
		await new Promise<void>((resolve, reject) => {
			socket.onopen = () => resolve();
			socket.onerror = () => reject(new Error('The browser refused the connection.'));
		});
		return new Browser(socket, port);
	}

	send<T = Params>(method: string, params: Params = {}, sessionId?: string): Promise<T> {
		if (!this.isOpen) {
			return Promise.reject(new Error('The browser was closed.'));
		}
		const id = ++this.next;
		return new Promise((resolve, reject) => {
			this.waiting.set(id, { resolve: resolve as (v: unknown) => void, reject });
			this.socket.send(JSON.stringify({ id, method, params, sessionId }));
		});
	}

	onEvent(listener: (event: CdpEvent) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	onClose(run: () => void) {
		this.closers.add(run);
	}

	async pages(): Promise<Target[]> {
		const { targetInfos } = await this.send<{ targetInfos: Target[] }>('Target.getTargets');
		return targetInfos.filter(t => t.type === 'page' && !/^(devtools|chrome-extension):/.test(t.url));
	}

	disconnect() {
		this.socket.close();
	}
}

/** The browser to start: the configured one, or the first that is installed. */
export function findBrowser(configured?: string): string | undefined {
	if (configured?.trim()) {
		return configured.trim();
	}
	if (process.platform === 'win32') {
		const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(r => r !== undefined);
		return ['Google/Chrome/Application/chrome.exe', 'Chromium/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe']
			.flatMap(file => roots.map(root => path.join(root, file))).find(file => fs.existsSync(file));
	}
	if (process.platform === 'darwin') {
		return ['Google Chrome', 'Chromium', 'Microsoft Edge'].map(name => `/Applications/${name}.app/Contents/MacOS/${name}`).find(file => fs.existsSync(file));
	}
	return ['chromium-browser', 'chromium', 'google-chrome-stable', 'google-chrome', 'microsoft-edge-stable', 'microsoft-edge'].find(onPath);
}

/** Starts a browser with its own profile, or connects to the one that already uses that profile. */
export async function openBrowser(program: string, profile: string, hidden: boolean, extra: string[]): Promise<Browser> {
	const portFile = path.join(profile, 'DevToolsActivePort');
	const attach = async () => {
		const [port, endpoint] = fs.readFileSync(portFile, 'utf8').split('\n');
		return Browser.connect(Number(port), endpoint.trim());
	};
	try {
		return await attach();
	} catch {
		// Not running, or the file is left over
	}
	fs.rmSync(portFile, { force: true });
	fs.mkdirSync(profile, { recursive: true });
	let failure: string | undefined;
	const child = spawn(program, [
		'--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
		// Lets the browser's own dev tools look at a hidden page. Web pages can't use this origin
		'--remote-allow-origins=devtools://devtools',
		...hidden ? ['--headless=new', '--window-size=1440,900'] : [], ...extra, 'about:blank',
	], { stdio: 'ignore', detached: !hidden });
	child.once('error', e => failure = (e as NodeJS.ErrnoException).code === 'ENOENT' ? `"${program}" was not found.` : e.message);
	child.once('exit', code => {
		if (code) {
			failure = `The browser stopped right after starting (code ${code}). Try starting ${path.basename(program)} from a terminal to see why.`;
		}
	});
	child.unref();
	for (let i = 0; i < 200; i++) {
		await new Promise(resolve => setTimeout(resolve, 100));
		if (failure) {
			throw new Error(failure);
		}
		try {
			return await attach();
		} catch {
			// Still starting
		}
	}
	child.kill();
	throw new Error('The browser did not start in time.');
}

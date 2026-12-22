import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import * as net from 'net';
import * as path from 'path';
import { Project } from './project';
import { OptionsView, ServerDef, ServerView } from './shared';

const TIMEOUT = 3000;
type Result = Pick<ServerView, 'status' | 'info'>;

export function checkServer(address: string): Promise<Result> {
	const url = new URL(address);
	const started = Date.now();
	return new Promise(resolve => {
		const fail = (error: NodeJS.ErrnoException) => {
			const reason = error.code === 'ECONNREFUSED' ? 'Not running' : error.code === 'ENOTFOUND' ? 'Unknown host' : error.code ?? error.message;
			resolve({ status: 'down', info: reason });
		};
		if (url.protocol === 'tcp:') {
			const socket = net.connect({ host: url.hostname.replace(/^\[|\]$/g, ''), port: Number(url.port) });
			socket.setTimeout(TIMEOUT, () => socket.destroy(new Error('Timed out')));
			socket.once('connect', () => {
				resolve({ status: 'up', info: `${Date.now() - started} ms` });
				socket.destroy();
			});
			socket.once('error', fail);
			return;
		}
		const isLocal = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(url.hostname);
		// Local dev certificates are usually self-signed
		const request = url.protocol === 'https:'
			? https.get(url, { rejectUnauthorized: !isLocal, agent: false })
			: http.get(url, { agent: false });
		const timer = setTimeout(() => request.destroy(new Error('Timed out')), TIMEOUT);
		request.once('response', response => {
			clearTimeout(timer);
			const code = response.statusCode ?? 0;
			resolve({ status: code >= 500 ? 'error' : 'up', info: `${code} · ${Date.now() - started} ms` });
			response.destroy();
		});
		request.on('error', error => {
			clearTimeout(timer);
			fail(error);
		});
	});
}

export function listServers(options: OptionsView, projects: Project[], previous: ServerView[]): ServerView[] {
	const view = (def: ServerDef, origin?: ServerView['origin']): ServerView => {
		const id = `${def.name}|${def.url}`;
		const known = previous.find(s => s.id === id);
		return { ...def, id, origin, web: /^https?:/.test(def.url), status: known?.status ?? 'unknown', info: known?.info };
	};
	const configured = options.servers.map(({ origin, ...def }) => view(def, origin));
	if (!options.scalars.detectServers) {
		return configured;
	}
	const address = (url: string) => new URL(url).href;
	const seen = new Set(configured.map(s => address(s.url)));
	const detected = projects.flatMap(detect).filter(s => !seen.has(address(s.url)) && seen.add(address(s.url)));
	return [...configured, ...detected.map(def => view(def))];
}

function detect(project: Project): ServerDef[] {
	try {
		if (project.file.endsWith('.csproj')) {
			const file = path.join(project.dir, 'Properties', 'launchSettings.json');
			const data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
			const urls = Object.values<{ applicationUrl?: string }>(data.profiles ?? {}).flatMap(p => p.applicationUrl?.split(';') ?? []);
			return [...new Set(urls)].filter(url => URL.canParse(url) && /^https?:/.test(url))
				.map(url => ({ name: `${project.name} (${new URL(url).protocol.slice(0, -1)})`, url, area: 'backend' }));
		}
		const port = devPort(project);
		return port ? [{ name: project.name, url: `http://localhost:${port}`, area: project.area }] : [];
	} catch {
		return []; // No launch settings, or not readable
	}
}

function devPort(project: Project): string | undefined {
	const command = project.scripts.dev ?? project.scripts.start ?? '';
	const explicit = /(?:--port[= ]|-p |\bPORT=)(\d{2,5})\b/.exec(command)?.[1];
	if (explicit) {
		return explicit;
	}
	if (project.deps.vite) {
		const config = ['ts', 'js', 'mts', 'mjs'].map(ext => path.join(project.dir, `vite.config.${ext}`)).find(f => fs.existsSync(f));
		return (config && /\bport\s*:\s*(\d{2,5})/.exec(fs.readFileSync(config, 'utf8'))?.[1]) || '5173';
	}
	return project.deps.next || project.deps['react-scripts'] ? '3000' : project.deps['@angular/core'] ? '4200' : undefined;
}

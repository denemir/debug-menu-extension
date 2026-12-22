import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { parse } from 'yaml';

interface Named { name: string }
interface ClusterInfo { server?: string; 'certificate-authority'?: string; 'certificate-authority-data'?: string; 'insecure-skip-tls-verify'?: boolean; 'tls-server-name'?: string }
interface ExecInfo { command: string; args?: string[] | null; env?: { name: string; value: string }[] | null; apiVersion?: string; installHint?: string }
interface UserInfo {
	token?: string; tokenFile?: string; username?: string; password?: string; exec?: ExecInfo; 'auth-provider'?: { name?: string };
	'client-certificate'?: string; 'client-certificate-data'?: string; 'client-key'?: string; 'client-key-data'?: string;
}
interface ContextInfo { cluster?: string; user?: string; namespace?: string }

export interface Kubeconfig {
	current?: string;
	contexts: Map<string, ContextInfo & { dir: string }>;
	clusters: Map<string, ClusterInfo & { dir: string }>;
	users: Map<string, UserInfo & { dir: string }>;
}

/** Everything needed to send a request to a cluster. */
export interface Connection {
	server: string;
	ca?: Buffer;
	insecure: boolean;
	servername?: string;
	cert?: Buffer | string;
	key?: Buffer | string;
	authorization?: string;
}

/** The login could not be obtained, so a new kubeconfig or another sign-in is needed. */
export class LoginError extends Error {}

/** The files kubectl would read. */
export function defaultKubeconfigs(): string[] {
	const files = process.env.KUBECONFIG?.split(path.delimiter).filter(Boolean) ?? [path.join(os.homedir(), '.kube', 'config')];
	return files.filter(file => fs.existsSync(file));
}

/** Reads and joins kubeconfig files. As in kubectl, the first file to define a name wins. */
export function readKubeconfig(files: string[]): Kubeconfig {
	const config: Kubeconfig = { contexts: new Map(), clusters: new Map(), users: new Map() };
	for (const file of files) {
		let text: string;
		try {
			text = fs.readFileSync(file, 'utf8');
		} catch (e) {
			throw new Error(`${path.basename(file)} could not be read (${(e as NodeJS.ErrnoException).code}).`);
		}
		let data: Record<string, unknown> | null;
		try {
			data = parse(text, { logLevel: 'error' });
		} catch {
			// The parser's own message can quote the file, which holds secrets
			throw new Error(`${path.basename(file)} is not valid YAML.`);
		}
		if (!data || typeof data !== 'object' || !Array.isArray(data.clusters) || !Array.isArray(data.contexts)) {
			throw new Error(`${path.basename(file)} is not a kubeconfig file.`);
		}
		const add = <T extends object>(target: Map<string, T & { dir: string }>, list: unknown, key: string) => {
			for (const entry of (Array.isArray(list) ? list : []) as (Named & Record<string, T | undefined>)[]) {
				if (typeof entry?.name === 'string' && !target.has(entry.name)) {
					target.set(entry.name, { ...entry[key] as T, dir: path.dirname(file) });
				}
			}
		};
		add<ContextInfo>(config.contexts, data.contexts, 'context');
		add<ClusterInfo>(config.clusters, data.clusters, 'cluster');
		add<UserInfo>(config.users, data.users, 'user');
		config.current ??= typeof data['current-context'] === 'string' ? data['current-context'] || undefined : undefined;
	}
	return config;
}

export async function connect(config: Kubeconfig, contextName: string): Promise<Connection> {
	const context = config.contexts.get(contextName);
	const cluster = config.clusters.get(context?.cluster ?? '');
	if (!context || !cluster?.server) {
		throw new Error(`The kubeconfig has no server called "${contextName}".`);
	}
	const read = (dir: string, data?: string, file?: string) => data ? Buffer.from(data, 'base64') : file ? fs.readFileSync(path.resolve(dir, file)) : undefined;
	const connection: Connection = {
		server: cluster.server.replace(/\/+$/, ''),
		ca: read(cluster.dir, cluster['certificate-authority-data'], cluster['certificate-authority']),
		insecure: cluster['insecure-skip-tls-verify'] === true,
		servername: cluster['tls-server-name'],
	};
	const user = config.users.get(context.user ?? '');
	if (!user) {
		throw new LoginError('This kubeconfig has no login in it.');
	}
	connection.cert = read(user.dir, user['client-certificate-data'], user['client-certificate']);
	connection.key = read(user.dir, user['client-key-data'], user['client-key']);
	const token = user.token || (user.tokenFile && fs.readFileSync(path.resolve(user.dir, user.tokenFile), 'utf8').trim());
	if (token) {
		connection.authorization = `Bearer ${token}`;
	} else if (user.username) {
		connection.authorization = `Basic ${Buffer.from(`${user.username}:${user.password ?? ''}`).toString('base64')}`;
	} else if (user.exec) {
		const login = await runLogin(user.exec, user.dir);
		connection.authorization = login.token ? `Bearer ${login.token}` : undefined;
		connection.cert = login.clientCertificateData ?? connection.cert;
		connection.key = login.clientKeyData ?? connection.key;
	} else if (!connection.cert) {
		throw new LoginError(user['auth-provider'] ? `This kubeconfig signs in with "${user['auth-provider'].name}", which is not supported.` : 'This kubeconfig has no login in it.');
	}
	return connection;
}

interface Login { token?: string; clientCertificateData?: string; clientKeyData?: string; expirationTimestamp?: string }
const logins = new Map<string, Login>();

/** Some kubeconfigs name a program that signs in, instead of holding a token. */
function runLogin(exec: ExecInfo, dir: string): Promise<Login> {
	const key = JSON.stringify([exec, dir]);
	const known = logins.get(key);
	if (known?.expirationTimestamp && Date.parse(known.expirationTimestamp) > Date.now() + 30_000) {
		return Promise.resolve(known);
	}
	const command = /[\\/]/.test(exec.command) ? path.resolve(dir, exec.command) : exec.command;
	const env = {
		...process.env, ...Object.fromEntries((exec.env ?? []).map(e => [e.name, e.value])),
		KUBERNETES_EXEC_INFO: JSON.stringify({ apiVersion: exec.apiVersion, kind: 'ExecCredential', spec: { interactive: false } }),
	};
	return new Promise((resolve, reject) => {
		const child = execFile(command, exec.args ?? [], { env, cwd: dir, timeout: 30_000, windowsHide: true }, (error, stdout) => {
			if (error && 'code' in error && error.code === 'ENOENT') {
				reject(new LoginError(`This kubeconfig doesn't contain a token. It signs in with the "${exec.command}" program, which isn't installed here. Install it, or create an API key in Rancher and use a kubeconfig that contains it.${exec.installHint ? ` ${exec.installHint.trim()}` : ''}`));
				return;
			}
			try {
				const { status } = JSON.parse(stdout) as { status?: Login };
				if (!error && (status?.token || status?.clientCertificateData)) {
					logins.set(key, status);
					resolve(status);
					return;
				}
			} catch {
				// Reported below
			}
			reject(new LoginError(`Signing in with "${exec.command}" didn't work. Run "${[exec.command, ...exec.args ?? []].join(' ')}" in a terminal to sign in, then refresh.`));
		});
		child.stdin?.end();
	});
}

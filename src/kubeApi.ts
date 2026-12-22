import * as http from 'http';
import * as https from 'https';
import { Connection, LoginError } from './kubeconfig';

export class ApiError extends Error {
	constructor(message: string, readonly status: number) {
		super(message);
	}
}

interface Options { method?: string; body?: unknown; contentType?: string; timeout?: number }

function open(connection: Connection, path: string, { method = 'GET', body, contentType = 'application/json', timeout = 15_000 }: Options): Promise<http.IncomingMessage> {
	const url = new URL(connection.server + path);
	const payload = body === undefined ? undefined : JSON.stringify(body);
	const headers: http.OutgoingHttpHeaders = {
		Accept: 'application/json, */*',
		...connection.authorization && { Authorization: connection.authorization },
		...payload !== undefined && { 'Content-Type': contentType, 'Content-Length': Buffer.byteLength(payload) },
	};
	return new Promise((resolve, reject) => {
		const { ca, cert, key, servername, insecure } = connection;
		const request = url.protocol === 'https:'
			? https.request(url, { method, headers, ca, cert, key, servername, rejectUnauthorized: !insecure })
			: http.request(url, { method, headers });
		const timer = setTimeout(() => request.destroy(new Error('Timed out')), timeout);
		request.once('response', response => {
			clearTimeout(timer);
			resolve(response);
		});
		request.once('error', error => {
			clearTimeout(timer);
			reject(error);
		});
		request.end(payload);
	});
}

function readAll(response: http.IncomingMessage): Promise<string> {
	return new Promise((resolve, reject) => {
		let text = '';
		const timer = setTimeout(() => response.destroy(new Error('Timed out')), 30_000);
		response.setEncoding('utf8').on('data', chunk => text += chunk).once('end', () => resolve(text)).once('error', reject).once('close', () => clearTimeout(timer));
	});
}

async function check(response: http.IncomingMessage): Promise<void> {
	const status = response.statusCode ?? 0;
	const isHtml = /text\/html/.test(response.headers['content-type'] ?? '');
	// Redirects are never followed: they would hand the token to another address
	if ((status >= 300 && status < 400) || (isHtml && status < 500)) {
		response.destroy();
		throw new ApiError('login page', 302);
	}
	if (status >= 400) {
		let message = `HTTP ${status}`;
		try {
			message = JSON.parse(await readAll(response)).message || message;
		} catch {
			// Not a Kubernetes error
		}
		throw new ApiError(message, status);
	}
}

export async function call<T>(connection: Connection, path: string, options: Options = {}): Promise<T> {
	const response = await open(connection, path, options);
	await check(response);
	return JSON.parse(await readAll(response)) as T;
}

/** Opens a response that keeps going, such as logs being followed. */
export async function stream(connection: Connection, path: string): Promise<http.IncomingMessage> {
	const response = await open(connection, path, {});
	await check(response);
	return response.setEncoding('utf8');
}

/** Whether another kubeconfig could help. It can't when SSO guards the address itself. */
export const isLoginProblem = (error: unknown) => error instanceof LoginError || (error instanceof ApiError && error.status === 401);

/** Says what to do about a failed request, followed by the original message. */
export function explainError(error: unknown): string {
	const { message } = error as Error;
	const code = (error as NodeJS.ErrnoException).code ?? '';
	const hint = error instanceof ApiError ? {
		302: 'The server answered with a sign-in page. Your SSO may be guarding the address itself, in which case a kubeconfig can\'t get through it. Ask your Rancher administrator for an address that accepts API tokens.',
		401: 'Your login has expired or was revoked. Download a new kubeconfig from Rancher and import it.',
		403: 'Your account isn\'t allowed to do this.',
	}[error.status]
		: /CERT|SIGNATURE|SELF_SIGNED|ISSUER|ALTNAME/.test(code) ? 'The server\'s certificate isn\'t trusted on this machine.'
		: /^(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH)$/.test(code) || message === 'Timed out' ? 'The server can\'t be reached. Check your network or VPN.'
		: undefined;
	return !hint ? message : error instanceof ApiError && error.status === 302 ? hint : `${hint} (${message || code})`;
}

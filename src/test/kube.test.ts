import * as assert from 'assert';
import * as fs from 'fs';
import * as http from 'http';
import { AddressInfo } from 'net';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import type { Controller } from '../controller';
import { Event, parseEvents, parseWorkloads, Resource } from '../kube';
import { ApiError, explainError } from '../kubeApi';
import { connect, LoginError, readKubeconfig } from '../kubeconfig';
import { parsePresets } from '../presets';

const deployment = (name: string, desired: number, status: object, extra: object = {}) => ({
	kind: 'Deployment', metadata: { name, namespace: 'dev', generation: 2 },
	spec: { replicas: desired, template: { spec: { containers: [{ image: `registry.local/team/${name}:1.0` }] } } }, status: { observedGeneration: 2, ...status }, ...extra,
});
const pod = (owner: string, id: string, status: object, kind = 'ReplicaSet') => ({
	kind: 'Pod', spec: { containers: [{ name: 'app' }] }, status,
	metadata: {
		name: `${owner}-${id}`, namespace: 'dev', labels: { 'pod-template-hash': '5d9c' }, creationTimestamp: '2026-12-01T00:00:00Z',
		ownerReferences: [{ kind, name: kind === 'ReplicaSet' ? `${owner}-5d9c` : owner, controller: true }],
	},
});
const running = { phase: 'Running', containerStatuses: [{ name: 'app', ready: true, restartCount: 0, state: { running: {} } }] };
const crashing = {
	phase: 'Running', containerStatuses: [{
		name: 'app', ready: false, restartCount: 7, state: { waiting: { reason: 'CrashLoopBackOff', message: 'back-off 5m0s restarting' } },
		lastState: { terminated: { reason: 'OOMKilled', exitCode: 137 } },
	}],
};
const noImage = { phase: 'Pending', containerStatuses: [{ name: 'app', ready: false, restartCount: 0, state: { waiting: { reason: 'ImagePullBackOff', message: 'Back-off pulling image "x"' } } }] };
const healthy = (n: number) => ({ replicas: n, readyReplicas: n, updatedReplicas: n });
const list = (...items: object[]) => items as Resource[];

suite('Pods', () => {
	test('Sorts services by how much attention they need', () => {
		const workloads = parseWorkloads(list(
			deployment('gateway', 1, healthy(1)), pod('gateway', 'a', running),
			deployment('billing-api', 2, { replicas: 2, updatedReplicas: 2 }), pod('billing-api', 'a', crashing), pod('billing-api', 'b', crashing),
			deployment('orders', 2, { replicas: 2, readyReplicas: 1, updatedReplicas: 2 }), pod('orders', 'a', running), pod('orders', 'b', noImage),
			deployment('search', 1, { replicas: 2, readyReplicas: 1, updatedReplicas: 1 }), pod('search', 'a', running),
			deployment('reports', 0, {}),
			{ kind: 'StatefulSet', metadata: { name: 'db', namespace: 'dev', generation: 1 }, spec: { replicas: 1 }, status: { observedGeneration: 1, readyReplicas: 1, currentRevision: 'r1', updateRevision: 'r1' } },
			{ kind: 'DaemonSet', metadata: { name: 'agent', namespace: 'dev', generation: 1 }, status: { observedGeneration: 1, desiredNumberScheduled: 3, numberReady: 3, updatedNumberScheduled: 3 } },
			pod('migrate', 'a', { phase: 'Succeeded' }, 'Job'), pod('import', 'a', { phase: 'Failed', containerStatuses: [{ name: 'app', state: { terminated: { reason: 'Error', exitCode: 1 } } }] }, 'Job'),
		));
		assert.deepStrictEqual(workloads.map(w => [w.name, w.status, w.actions.join()]), [
			['billing-api', 'down', 'restart,stop'], ['import', 'down', ''], ['orders', 'degraded', 'restart,stop'], ['search', 'starting', 'restart,stop'],
			['agent', 'up', 'restart'], ['db', 'up', 'restart,stop'], ['gateway', 'up', 'restart,stop'], ['reports', 'stopped', 'start'],
		]);
		const [crashed] = workloads[0].pods;
		assert.strictEqual(crashed.reason, 'CrashLoopBackOff');
		assert.strictEqual(crashed.restarts, 7);
		assert.strictEqual(crashed.crashed, 'app');
		assert.deepStrictEqual(crashed.details, ['It keeps crashing after it starts.', 'Last exit: OOMKilled, code 137. It ran out of memory.']);
	});

	test('Recognizes a crash loop between restarts', () => {
		const exited = (restartCount: number) => ({ phase: 'Running', containerStatuses: [{ name: 'app', ready: false, restartCount, state: { terminated: { reason: 'Error', exitCode: 3 } } }] });
		const details = (restarts: number) => parseWorkloads(list(deployment('a', 1, {}), pod('a', 'x', exited(restarts))))[0].pods[0].details;
		assert.deepStrictEqual(details(4), ['It keeps crashing after it starts.', 'Last exit: code 3.']);
		assert.deepStrictEqual(details(0), ['Last exit: code 3.']);
	});

	test('Explains pods that never started', () => {
		const pending = { phase: 'Pending', conditions: [{ type: 'PodScheduled', status: 'False', reason: 'Unschedulable', message: '0/3 nodes are available' }] };
		const init = { phase: 'Pending', initContainerStatuses: [{ name: 'wait', ready: false, state: { waiting: { reason: 'ErrImagePull' } } }], containerStatuses: [{ name: 'app', state: { waiting: { reason: 'PodInitializing' } } }] };
		const [a, b] = parseWorkloads(list(deployment('a', 1, {}), pod('a', 'x', pending), deployment('b', 1, {}), pod('b', 'x', init)));
		assert.strictEqual(a.status, 'down');
		assert.ok(a.pods[0].details.includes('0/3 nodes are available'));
		assert.strictEqual(b.pods[0].reason, 'ErrImagePull');
		const quota = deployment('c', 1, { conditions: [{ type: 'ReplicaFailure', status: 'True', message: 'exceeded quota' }] });
		assert.deepStrictEqual(parseWorkloads(list(quota)).map(w => [w.status, w.note]), [['down', 'exceeded quota']]);
	});

	test('Events and errors', () => {
		assert.deepStrictEqual(parseEvents([
			{ type: 'Normal', reason: 'Pulled', message: 'ok' },
			{ type: 'Warning', reason: 'Unhealthy', message: 'probe failed', lastTimestamp: '2026-12-01T00:00:00Z' },
			{ type: 'Warning', reason: 'BackOff', message: 'restarting', count: 4, lastTimestamp: '2026-12-02T00:00:00Z' },
		] as Event[]), ['BackOff: restarting (4 times)', 'Unhealthy: probe failed']);
		assert.match(explainError(new ApiError('must authenticate', 401)), /^Your login has expired.*\(must authenticate\)$/);
		assert.match(explainError(new ApiError('login page', 302)), /SSO/);
		assert.match(explainError(Object.assign(new Error('x'), { code: 'ENOTFOUND' })), /network or VPN/);
		assert.match(explainError(Object.assign(new Error('x'), { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' })), /certificate/);
		const { presets, problems } = parsePresets('{"clusters": [{"name": "Dev", "context": "dev", "namespace": "shop"}, {"name": "x"}]}');
		assert.strictEqual(presets.clusters[0].namespace, 'shop');
		assert.strictEqual(problems.length, 1);
	});

	suite('Kubeconfig', () => {
		let dir: string;
		const write = (user: string, server = 'https://rancher.test/k8s/clusters/c-1') => {
			const file = path.join(dir, 'config.yaml');
			fs.writeFileSync(file, `apiVersion: v1\nkind: Config\nclusters:\n- name: dev\n  cluster:\n    server: "${server}"\ncontexts:\n- name: dev\n  context: { user: me, cluster: dev, namespace: shop }\nusers:\n- name: me\n  user:\n    ${user}\ncurrent-context: dev\n`);
			return readKubeconfig([file]);
		};
		suiteSetup(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'debug-menu-kube-')); });
		suiteTeardown(() => fs.rmSync(dir, { recursive: true }));

		test('Reads tokens, and runs login programs', async () => {
			const connection = await connect(write('token: "kubeconfig-u-1:secret"'), 'dev');
			assert.strictEqual(connection.server, 'https://rancher.test/k8s/clusters/c-1');
			assert.strictEqual(connection.authorization, 'Bearer kubeconfig-u-1:secret');

			fs.writeFileSync(path.join(dir, 'login.js'), 'console.log(JSON.stringify({ status: { token: process.env.WHO + JSON.parse(process.env.KUBERNETES_EXEC_INFO).kind } }))');
			const exec = await connect(write('exec: { command: node, args: [login.js], env: [{ name: WHO, value: me }], apiVersion: v1 }'), 'dev');
			assert.strictEqual(exec.authorization, 'Bearer meExecCredential');
		});

		test('Explains files without a usable login', async () => {
			await assert.rejects(connect(write('exec: { command: no-such-rancher }'), 'dev'), (e: Error) => e instanceof LoginError && /doesn't contain a token.*"no-such-rancher"/.test(e.message));
			await assert.rejects(connect(write('{}'), 'dev'), /no login/);
			fs.writeFileSync(path.join(dir, 'other.yaml'), 'name: something else');
			assert.throws(() => readKubeconfig([path.join(dir, 'other.yaml')]), /not a kubeconfig/);
			fs.writeFileSync(path.join(dir, 'broken.yaml'), 'token: "secret\n  a: [');
			assert.throws(() => readKubeconfig([path.join(dir, 'broken.yaml')]), (e: Error) => /not valid YAML/.test(e.message) && !e.message.includes('secret'));
		});
	});

	suite('With a Rancher-like server', () => {
		let controller: Controller;
		let server: http.Server;
		let dir: string;
		let token = 'good';
		let canPatch = true;
		let ssoPage = false;
		const replicas: Record<string, number> = { orders: 3, billing: 1 };
		const patches: { path: string; type?: string; body: { spec: { template?: { metadata: { annotations: object } } } } }[] = [];
		const { showOpenDialog, showQuickPick, showInputBox, showWarningMessage } = vscode.window;
		const saved = { showOpenDialog, showQuickPick, showInputBox, showWarningMessage };
		const until = async (what: string, check: () => unknown) => {
			for (let i = 0; i < 100; i++) {
				if (check()) {
					return;
				}
				await new Promise(resolve => setTimeout(resolve, 100));
			}
			assert.fail(`Timed out waiting for ${what}`);
		};
		const cluster = () => controller.state.clusters.find(c => c.name === 'Dev')!;
		const service = (name: string) => cluster().workloads.find(w => w.name === name)!;
		const kubeconfig = () => path.join(dir, 'dev.yaml');
		const writeConfig = (withToken: string) => fs.writeFileSync(kubeconfig(), JSON.stringify({
			clusters: [{ name: 'dev', cluster: { server: `http://127.0.0.1:${(server.address() as AddressInfo).port}/k8s/clusters/c-1` } }],
			contexts: [{ name: 'dev', context: { cluster: 'dev', user: 'me' } }], users: [{ name: 'me', user: { token: withToken } }], 'current-context': 'dev',
		}));

		function respond(request: http.IncomingMessage, body: string): [number, object | string] {
			const url = new URL(request.url ?? '', 'http://x');
			const at = url.pathname.replace('/k8s/clusters/c-1', '');
			if (ssoPage) {
				return [200, '<html>Sign in</html>'];
			}
			if (request.headers.authorization !== `Bearer ${token}`) {
				return [401, { type: 'error', message: 'must authenticate' }];
			}
			if (at === '/api/v1/namespaces') {
				return [403, { message: 'namespaces is forbidden' }];
			}
			if (at === '/v1/namespaces') {
				return [200, { data: [{ id: 'dev' }, { id: 'other' }] }];
			}
			if (at.endsWith('/selfsubjectaccessreviews')) {
				return [201, { status: { allowed: canPatch } }];
			}
			if (request.method === 'PATCH') {
				const change = JSON.parse(body);
				patches.push({ path: at, type: request.headers['content-type'], body: change });
				const name = at.split('/').pop()!;
				replicas[name] = change.spec.replicas ?? replicas[name];
				return [200, {}];
			}
			switch (at) {
				case '/apis/apps/v1/namespaces/dev/deployments': return [200, { items: [
					deployment('orders', replicas.orders, healthy(replicas.orders)), deployment('billing', replicas.billing, { replicas: 1, updatedReplicas: 1 }),
				].map(({ kind: _, ...item }) => item) }];
				case '/api/v1/namespaces/dev/pods': return [200, { items: [pod('orders', 'a', running), pod('billing', 'a', crashing)].map(({ kind: _, ...item }) => item) }];
				case '/api/v1/namespaces/dev/events': return [200, { items: [{ type: 'Warning', reason: 'BackOff', message: url.searchParams.get('fieldSelector') }] }];
				case '/apis/apps/v1/namespaces/dev/statefulsets': return [200, { items: null }];
				case '/apis/apps/v1/namespaces/dev/daemonsets': return [403, { message: 'daemonsets is forbidden' }];
				default: return [404, { message: `not found: ${at}` }];
			}
		}

		suiteSetup(async () => {
			dir = fs.mkdtempSync(path.join(os.tmpdir(), 'debug-menu-rancher-'));
			server = http.createServer((request, response) => {
				let body = '';
				request.on('data', chunk => body += chunk).on('end', () => {
					if (request.url?.includes('/log?')) {
						response.writeHead(200, { 'Content-Type': 'text/plain' }).write('first line\nsecond');
						// Followed logs stay open
						return request.url.includes('previous=true') ? response.end() : undefined;
					}
					const [status, content] = respond(request, body);
					response.writeHead(status, { 'Content-Type': typeof content === 'string' ? 'text/html' : 'application/json' }).end(typeof content === 'string' ? content : JSON.stringify(content));
				});
			}).listen(0, '127.0.0.1');
			await new Promise(resolve => server.once('listening', resolve));
			writeConfig('good');
			controller = await vscode.extensions.all.find(e => e.packageJSON.name === 'debug-menu-extension')!.activate();
		});
		suiteTeardown(async () => {
			Object.assign(vscode.window, saved);
			await vscode.workspace.getConfiguration('debugMenu').update('clusters', undefined, vscode.ConfigurationTarget.Global);
			server.closeAllConnections();
			server.close();
			fs.rmSync(dir, { recursive: true });
		});

		test('Imports a kubeconfig and loads its services', async () => {
			let offered: string[] = [];
			Object.assign(vscode.window, {
				showOpenDialog: async () => [vscode.Uri.file(kubeconfig())],
				showQuickPick: async (items: vscode.QuickPickItem[]) => {
					const labels = items.map(i => i.label);
					if (labels.some(l => l.includes('Import'))) {
						return items.find(i => i.label.includes('Import'));
					}
					offered = labels;
					return items.find(i => i.label === 'dev');
				},
				showInputBox: async () => 'Dev',
			});
			await controller.handle({ type: 'addCluster' });
			await until('the cluster', cluster);
			// The account can't list namespaces, so they come from Rancher
			assert.deepStrictEqual(offered.slice(0, 2), ['dev', 'other']);
			assert.strictEqual(cluster().namespace, 'dev');
			assert.ok(!JSON.stringify(vscode.workspace.getConfiguration('debugMenu').get('clusters')).includes('good'));

			await controller.handle({ type: 'loadCluster', id: cluster().id });
			assert.deepStrictEqual(cluster().workloads.map(w => [w.name, w.status]), [['billing', 'down'], ['orders', 'up']]);
			assert.match(cluster().problem ?? '', /^Some items are missing.*daemonsets/);
			await controller.handle({ type: 'loadEvents', cluster: cluster().id, key: service('billing').key });
			assert.deepStrictEqual(cluster().events['billing-a'], ['BackOff: involvedObject.name=billing-a']);
		});

		test('Redeploys, stops after confirming, and starts with the same number of pods', async () => {
			const act = (action: 'restart' | 'start' | 'stop') => controller.handle({ type: 'workload', cluster: cluster().id, key: service('orders').key, action });
			await act('restart');
			assert.strictEqual(patches[0].path, '/apis/apps/v1/namespaces/dev/deployments/orders');
			assert.strictEqual(patches[0].type, 'application/merge-patch+json');
			assert.ok('kubectl.kubernetes.io/restartedAt' in patches[0].body.spec.template!.metadata.annotations);
			let answer: string | undefined;
			Object.assign(vscode.window, { showWarningMessage: async () => answer });
			await act('stop');
			assert.strictEqual(replicas.orders, 3);
			answer = 'Stop';
			await act('stop');
			assert.strictEqual(service('orders').status, 'stopped');
			await act('start');
			assert.strictEqual(replicas.orders, 3);
			assert.strictEqual(service('orders').status, 'up');
			assert.deepStrictEqual(cluster().busy, {});
		});

		test('Shows logs in a terminal that can be stopped', async () => {
			const logs = (previous: boolean) => controller.handle({ type: 'podLogs', cluster: cluster().id, key: service('billing').key, pod: 'billing-a', previous });
			const id = `logs:${cluster().id}:billing-a`;
			const state = (key: string) => controller.state.runs[key]?.state;
			await logs(true);
			await until('the earlier logs', () => state(`${id}:previous`) === 'ok');
			await logs(false);
			await new Promise(resolve => setTimeout(resolve, 500));
			assert.strictEqual(state(id), 'running');
			await logs(false);
			assert.strictEqual(state(id), 'stopped');
		});

		test('Hides actions from accounts that may only look', async () => {
			canPatch = false;
			await controller.clusters.load();
			assert.strictEqual(cluster().readOnly, true);
			assert.ok(cluster().workloads.every(w => !w.actions.length));
			canPatch = true;
		});

		test('Recognizes an SSO page and an expired login, and accepts a new kubeconfig', async () => {
			ssoPage = true;
			await controller.clusters.load();
			assert.match(cluster().problem ?? '', /sign-in page/);
			assert.ok(!cluster().needsLogin);
			ssoPage = false;

			token = 'renewed';
			await controller.clusters.load();
			assert.strictEqual(cluster().status, 'error');
			assert.ok(cluster().needsLogin);
			writeConfig('renewed');
			await controller.handle({ type: 'renewCluster', id: cluster().id });
			await until('the services', () => cluster().status === 'ok');
			assert.strictEqual(cluster().needsLogin, false);
			assert.strictEqual(controller.state.clusters.length, 1);

			// A file for another server is only used if the user picks it
			let asked = '';
			Object.assign(vscode.window, { showQuickPick: async (_: unknown, options: vscode.QuickPickOptions) => { asked = options.placeHolder ?? ''; } });
			fs.writeFileSync(kubeconfig(), fs.readFileSync(kubeconfig(), 'utf8').replace(/"name":"dev"/g, '"name":"prod"'));
			await controller.handle({ type: 'renewCluster', id: cluster().id });
			assert.match(asked, /no server called "dev"/);
			assert.strictEqual(cluster().context, 'dev');

			fs.rmSync(kubeconfig());
			await controller.clusters.load();
			assert.match(cluster().problem ?? '', /was not found/);
			assert.ok(cluster().needsLogin);
		});
	});
});

import * as assert from 'assert';
import * as vscode from 'vscode';
import type { Controller } from '../controller';
import { explainError, parseEvents, parseWorkloads } from '../kube';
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
const list = (...items: object[]) => JSON.stringify({ kind: 'List', items });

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
		assert.deepStrictEqual(parseEvents(list(
			{ type: 'Normal', reason: 'Pulled', message: 'ok' },
			{ type: 'Warning', reason: 'Unhealthy', message: 'probe failed', lastTimestamp: '2026-12-01T00:00:00Z' },
			{ type: 'Warning', reason: 'BackOff', message: 'restarting', count: 4, lastTimestamp: '2026-12-02T00:00:00Z' },
		)), ['BackOff: restarting (4 times)', 'Unhealthy: probe failed']);
		assert.match(explainError('E1201 10:00:00 memcache.go:265] noise\nerror: You must be logged in to the server (Unauthorized)'), /^Your login has expired.*Unauthorized\)\)$/);
		assert.match(explainError('Unable to connect to the server: dial tcp: lookup x: no such host'), /network or VPN/);
		const { presets, problems } = parsePresets('{"clusters": [{"name": "Dev", "context": "dev", "namespace": "shop"}, {"name": "x"}]}');
		assert.strictEqual(presets.clusters[0].namespace, 'shop');
		assert.strictEqual(problems.length, 1);
	});

	suite('In the extension', () => {
		let controller: Controller;
		const calls: string[] = [];
		const replicas: Record<string, number> = { orders: 3, billing: 1 };
		const original = vscode.window.showWarningMessage;
		const until = async (what: string, check: () => unknown) => {
			for (let i = 0; i < 100; i++) {
				if (check()) {
					return;
				}
				await new Promise(resolve => setTimeout(resolve, 100));
			}
			assert.fail(`Timed out waiting for ${what}`);
		};
		const cluster = (name: string) => controller.state.clusters.find(c => c.name === name)!;
		const service = (name: string) => cluster('Dev').workloads.find(w => w.name === name)!;

		suiteSetup(async () => {
			controller = await vscode.extensions.all.find(e => e.packageJSON.name === 'debug-menu-extension')!.activate();
			controller.clusters.kubectl = async args => {
				const line = args.join(' ');
				calls.push(line);
				if (line.includes('--context=broken')) {
					return { stdout: '', stderr: 'error: You must be logged in to the server (Unauthorized)', failed: true };
				}
				const scale = /scale deployment\/(\w+) --replicas=(\d+)/.exec(line);
				if (scale) {
					replicas[scale[1]] = Number(scale[2]);
				}
				const stdout = line.includes('get events') ? list({ type: 'Warning', reason: 'BackOff', message: 'restarting' })
					: line.includes(' get ') ? list(
						deployment('orders', replicas.orders, healthy(replicas.orders)), pod('orders', 'a', running),
						deployment('billing', replicas.billing, { replicas: 1, updatedReplicas: 1 }), pod('billing', 'a', crashing))
					: '';
				return { stdout, stderr: '', failed: false };
			};
			await vscode.workspace.getConfiguration('debugMenu').update('clusters', [
				{ name: 'Dev', context: 'dev', namespace: 'dev' }, { name: 'Broken', context: 'broken' },
			], vscode.ConfigurationTarget.Global);
			await until('the clusters', () => controller.state.clusters.length === 2);
		});
		suiteTeardown(async () => {
			Object.assign(vscode.window, { showWarningMessage: original });
			await vscode.workspace.getConfiguration('debugMenu').update('clusters', undefined, vscode.ConfigurationTarget.Global);
		});

		test('Loads several servers, and one failing does not affect the others', async () => {
			await controller.handle({ type: 'loadCluster', id: cluster('Dev').id });
			await controller.handle({ type: 'loadCluster', id: cluster('Broken').id });
			assert.deepStrictEqual(cluster('Dev').workloads.map(w => [w.name, w.status]), [['billing', 'down'], ['orders', 'up']]);
			assert.strictEqual(cluster('Broken').status, 'error');
			assert.match(cluster('Broken').problem ?? '', /login has expired/);
			assert.ok(calls.some(c => c.includes('--context=broken') && c.includes('--all-namespaces')));
			await controller.handle({ type: 'loadEvents', cluster: cluster('Dev').id, key: service('billing').key });
			assert.deepStrictEqual(cluster('Dev').events['billing-a'], ['BackOff: restarting']);
		});

		test('Redeploys, stops after confirming, and starts with the same number of pods', async () => {
			const act = (action: 'restart' | 'start' | 'stop') => controller.handle({ type: 'workload', cluster: cluster('Dev').id, key: service('orders').key, action });
			await act('restart');
			assert.ok(calls.includes('--context=dev --namespace=dev rollout restart deployment/orders'));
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
			assert.deepStrictEqual(cluster('Dev').busy, {});
		});
	});
});

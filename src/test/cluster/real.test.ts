import * as assert from 'assert';
import * as vscode from 'vscode';
import type { Controller } from '../../controller';

// Runs against the throwaway cluster that .github/workflows/test.yml sets up. DEBUG_MENU_CLUSTER is its context.
suite('Real cluster', () => {
	let controller: Controller;
	const cluster = () => controller.state.clusters[0];
	const viewer = () => controller.state.clusters[1];
	const service = (name: string) => cluster().workloads.find(w => w.name === name);
	const until = async (what: string, check: () => unknown) => {
		for (let i = 0; i < 60; i++) {
			await controller.clusters.load();
			if (check()) {
				return;
			}
			await new Promise(resolve => setTimeout(resolve, 2000));
		}
		assert.fail(`Timed out waiting for ${what}: ${JSON.stringify(controller.state.clusters)}`);
	};
	const act = (name: string, action: 'restart' | 'start' | 'stop') => controller.handle({ type: 'workload', cluster: cluster().id, key: service(name)!.key, action });

	suiteSetup(async () => {
		controller = await vscode.extensions.all.find(e => e.packageJSON.name === 'debug-menu-extension')!.activate();
		await vscode.workspace.getConfiguration('debugMenu').update('clusters',
			[{ name: 'Test', context: process.env.DEBUG_MENU_CLUSTER, namespace: 'demo' },
				{ name: 'Viewer', context: 'viewer', namespace: 'demo', kubeconfig: process.env.DEBUG_MENU_VIEWER }], vscode.ConfigurationTarget.Global);
		// The change reloads the settings by itself, shortly after
		await until('the cluster', () => viewer());
	});

	test('Tells healthy, crashing, missing-image and stopped services apart', async () => {
		await until('the services', () => service('good')?.status === 'up' && service('crash')?.status === 'down'
			&& service('no-image')?.status === 'down' && service('off')?.status === 'stopped');
		await until('a crash loop', () => service('crash')?.pods[0].details.includes('It keeps crashing after it starts.'));
		assert.ok(service('crash')!.pods[0].details.some(d => d.includes('code 3')), JSON.stringify(service('crash')));
		assert.match(service('no-image')!.pods[0].reason, /Image/);
		await controller.handle({ type: 'loadEvents', cluster: cluster().id, key: service('crash')!.key });
		assert.ok(cluster().events[service('crash')!.pods[0].name].some(e => e.startsWith('BackOff')));
	});

	test('Redeploys, stops and starts', async () => {
		const before = service('good')!.pods.map(p => p.name);
		await act('good', 'restart');
		await until('new pods', () => service('good')?.status === 'up' && service('good')!.pods.every(p => !before.includes(p.name)));
		const original = vscode.window.showWarningMessage;
		Object.assign(vscode.window, { showWarningMessage: async () => 'Stop' });
		await act('good', 'stop');
		Object.assign(vscode.window, { showWarningMessage: original });
		await until('the stop', () => service('good')?.status === 'stopped' && !service('good')!.pods.length);
		await act('good', 'start');
		await until('the start', () => service('good')?.status === 'up' && service('good')!.ready === 2);
	});

	test('Works with only a token, and knows when it may not change anything', async () => {
		await until('the services', () => viewer().status === 'ok' && viewer().workloads.length >= 4);
		assert.strictEqual(viewer().readOnly, true);
		assert.ok(viewer().workloads.every(w => !w.actions.length));
		assert.ok(!cluster().readOnly);
	});

	test('Shows logs from before a crash', async () => {
		await until('a crash', () => service('crash')?.pods[0].crashed);
		const pod = service('crash')!.pods[0].name;
		const id = `logs:${cluster().id}:${pod}:previous`;
		await controller.handle({ type: 'podLogs', cluster: cluster().id, key: service('crash')!.key, pod, previous: true });
		await until('the logs', () => controller.state.runs[id]?.state === 'ok');
	});
});

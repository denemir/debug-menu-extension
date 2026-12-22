import { execFile } from 'child_process';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { addNamed, pathContext } from './config';
import { explainError, parseEvents, parseWorkloads } from './kube';
import { resolvePath, toPortable } from './paths';
import { onPath, Runner } from './runner';
import { ClusterDef, ClusterView, OptionsView, PodView, WorkloadAction, WorkloadView } from './shared';

type Target = Pick<ClusterDef, 'context' | 'kubeconfig'>;
type Result = { stdout: string; stderr: string; failed: boolean };

const RESOURCES = 'deployments.apps,statefulsets.apps,daemonsets.apps,pods';
/** How often to look again shortly after an action, while pods are being replaced. */
const FAST = 3000;
const FAST_FOR = 90_000;

/** kubectl, or OpenShift's oc, which takes the same commands. */
function findKubectl(): string {
	const configured = vscode.workspace.getConfiguration('debugMenu').get<string>('kubectlPath')?.trim();
	if (configured) {
		return resolvePath(configured, pathContext()) ?? configured;
	}
	const found = ['kubectl', 'oc'].find(name => onPath(process.platform === 'win32' ? `${name}.exe` : name));
	if (!found) {
		throw new Error('kubectl was not found. Install it, or set "debugMenu.kubectlPath".');
	}
	return found;
}

/** Shows the services and pods of Kubernetes clusters through kubectl, which brings the user's own login. */
export class Clusters implements vscode.Disposable {
	private views: ClusterView[] = [];
	private interval = 0;
	private visible = false;
	private timer?: NodeJS.Timeout;
	private fastUntil = 0;
	private readonly loading = new Map<string, Promise<void>>();

	/** Replaced by tests, which have no cluster. */
	kubectl = (args: string[]): Promise<Result> => new Promise((resolve, reject) => {
		const child = execFile(findKubectl(), args, { cwd: os.homedir(), timeout: 20_000, maxBuffer: 128 * 1024 * 1024, windowsHide: true },
			(error, stdout, stderr) => {
				if (error && 'code' in error && error.code === 'ENOENT') {
					reject(new Error('kubectl could not be started. Check "debugMenu.kubectlPath".'));
				} else {
					resolve({ stdout, stderr: stderr || (error?.killed ? 'Timed out' : error?.message ?? ''), failed: error !== null });
				}
			});
		child.stdin?.end(); // Never wait for a password
	});

	constructor(private readonly runner: Runner, private readonly memento: vscode.Memento, private readonly publish: (clusters: ClusterView[]) => void) {}

	configure(options: OptionsView) {
		this.interval = options.scalars.podCheckInterval;
		this.views = options.clusters.map(def => {
			const id = [def.name, def.context, def.namespace, def.kubeconfig].join('|');
			const known = this.views.find(v => v.id === id);
			return { workloads: [], events: {}, busy: {}, status: 'unknown', ...known, ...def, id };
		});
		this.publish(this.views);
		if (this.visible) {
			this.views.filter(v => v.status === 'unknown').forEach(v => void this.load(v.id));
			this.schedule();
		}
	}

	/** Clusters are only read while their tab is on screen. */
	setVisible(visible: boolean) {
		if (visible && !this.visible) {
			void this.load();
		}
		this.visible = visible;
		this.schedule();
	}

	private schedule() {
		clearTimeout(this.timer);
		const isFast = Date.now() < this.fastUntil;
		if (this.visible && this.views.length && (isFast || this.interval > 0)) {
			this.timer = setTimeout(() => void this.load().finally(() => this.schedule()), isFast ? FAST : Math.max(3, this.interval) * 1000);
		}
	}

	async load(id?: string): Promise<void> {
		await Promise.all(this.views.filter(v => !id || v.id === id).map(view => {
			const running = this.loading.get(view.id) ?? this.read(view).finally(() => this.loading.delete(view.id));
			this.loading.set(view.id, running);
			return running;
		}));
	}

	private async read(view: ClusterView) {
		if (view.status !== 'ok') {
			this.patch(view.id, { status: 'loading' });
		}
		try {
			const scope = view.namespace ? `--namespace=${view.namespace}` : '--all-namespaces';
			const { stdout, stderr, failed } = await this.kubectl([...this.target(view), 'get', RESOURCES, scope, '-o', 'json', '--request-timeout=10s']);
			if (failed && !stdout.trim()) {
				throw new Error(explainError(stderr));
			}
			const workloads = parseWorkloads(stdout);
			if (failed && !workloads.length) {
				throw new Error(explainError(stderr));
			}
			// kubectl still lists the rest when some kinds are off limits
			this.patch(view.id, { status: 'ok', workloads, problem: failed ? `Some items are missing. ${explainError(stderr)}` : undefined });
		} catch (e) {
			this.patch(view.id, { status: 'error', problem: (e as Error).message });
		}
	}

	private target({ context, kubeconfig }: Target): string[] {
		if (!kubeconfig) {
			return [`--context=${context}`];
		}
		const file = resolvePath(kubeconfig, pathContext());
		if (!file) {
			throw new Error(`The kubeconfig file "${kubeconfig}" was not found.`);
		}
		return [`--kubeconfig=${file}`, `--context=${context}`];
	}

	private patch(id: string, change: Partial<ClusterView>) {
		this.views = this.views.map(v => v.id === id ? { ...v, ...change } : v);
		this.publish(this.views);
	}

	private find(clusterId: string, key: string): { cluster: ClusterView; workload: WorkloadView } {
		const cluster = this.views.find(v => v.id === clusterId);
		const workload = cluster?.workloads.find(w => w.key === key);
		if (!cluster || !workload) {
			throw new Error('That service is no longer there.');
		}
		return { cluster, workload };
	}

	async act(clusterId: string, key: string, action: WorkloadAction, confirmAll: boolean): Promise<void> {
		const { cluster, workload } = this.find(clusterId, key);
		if (!workload.actions.includes(action) || cluster.busy[key]) {
			return;
		}
		const labels = { restart: ['Redeploy', 'Redeploying…'], start: ['Start', 'Starting…'], stop: ['Stop', 'Stopping…'] }[action];
		if (action === 'stop' || confirmAll) {
			const detail = action === 'stop' ? `All ${workload.desired} of its pods on "${cluster.name}" will be shut down, for everyone who uses that server.` : `On "${cluster.name}".`;
			if (await vscode.window.showWarningMessage(`${labels[0]} ${workload.name}?`, { modal: true, detail }, labels[0]) !== labels[0]) {
				return;
			}
		}
		const resource = `${workload.kind.toLowerCase()}/${workload.name}`;
		const remembered = `replicas:${cluster.context}|${key}`;
		if (action === 'stop') {
			await this.memento.update(remembered, workload.desired);
		}
		const command = action === 'restart' ? ['rollout', 'restart', resource]
			: ['scale', resource, `--replicas=${action === 'stop' ? 0 : this.memento.get<number>(remembered, 1)}`];
		this.setBusy(clusterId, key, labels[1]);
		try {
			const { stderr, failed } = await this.kubectl([...this.target(cluster), `--namespace=${workload.namespace}`, ...command]);
			if (failed) {
				throw new Error(explainError(stderr));
			}
			await this.loading.get(clusterId); // A read that started before the change is out of date
			await this.load(clusterId);
		} finally {
			this.setBusy(clusterId, key, undefined);
			this.fastUntil = Date.now() + FAST_FOR;
			this.schedule();
		}
	}

	private setBusy(clusterId: string, key: string, label: string | undefined) {
		const busy = { ...this.views.find(v => v.id === clusterId)?.busy };
		if (label) {
			busy[key] = label;
		} else {
			delete busy[key];
		}
		this.patch(clusterId, { busy });
	}

	/** Loads the recent warnings of a service's unhealthy pods. */
	async loadEvents(clusterId: string, key: string): Promise<void> {
		const { cluster, workload } = this.find(clusterId, key);
		await Promise.all(workload.pods.filter(p => p.health !== 'ok').map(async pod => {
			let lines: string[];
			try {
				const { stdout, stderr, failed } = await this.kubectl([...this.target(cluster), `--namespace=${pod.namespace}`, 'get', 'events',
					`--field-selector=involvedObject.name=${pod.name}`, '-o', 'json', '--request-timeout=10s']);
				lines = failed ? [explainError(stderr)] : parseEvents(stdout);
			} catch (e) {
				lines = [(e as Error).message];
			}
			this.patch(clusterId, { events: { ...this.views.find(v => v.id === clusterId)?.events, [pod.name]: lines } });
		}));
	}

	/** Follows a pod's logs in a terminal, or shows what it wrote before its last crash. */
	async logs(clusterId: string, key: string, podName: string, previous: boolean): Promise<void> {
		const { cluster, workload } = this.find(clusterId, key);
		const pod = workload.pods.find(p => p.name === podName);
		if (!pod) {
			throw new Error('That pod is no longer there.');
		}
		const id = logsId(clusterId, pod, previous);
		if (this.runner.isRunning(id)) {
			return this.runner.stop(id);
		}
		const which = previous && pod.crashed ? [`--container=${pod.crashed}`, '--previous'] : ['--all-containers', '--follow'];
		const args = [...this.target(cluster), `--namespace=${pod.namespace}`, 'logs', pod.name, ...which, '--tail=500'];
		await this.runner.run({ id, name: `${workload.name} logs`, execution: () => new vscode.ProcessExecution(findKubectl(), args) }, '', 'always');
	}

	/** Walks the user through adding a cluster: which context, which namespace, and what to call it. */
	async add(): Promise<void> {
		const target = await this.pickContext();
		const namespace = target && await this.pickNamespace(target);
		if (!target || namespace === undefined) {
			return;
		}
		const name = await vscode.window.showInputBox({
			title: 'Add a server with pods', prompt: 'Name shown in the Servers tab',
			value: namespace ? `${target.context} / ${namespace}` : target.context,
			validateInput: text => !text.trim() ? 'Enter a name.' : this.views.some(v => v.name === text.trim()) ? 'You already have one with this name.' : undefined,
		});
		if (name) {
			await addNamed('clusters', { name: name.trim(), ...target, namespace: namespace || undefined }, vscode.ConfigurationTarget.Global);
		}
	}

	private async pickContext(): Promise<Target | undefined> {
		let kubeconfig: string | undefined;
		for (;;) {
			const file = kubeconfig && resolvePath(kubeconfig, pathContext());
			const { stdout, stderr, failed } = await this.kubectl([...file ? [`--kubeconfig=${file}`] : [], 'config', 'get-contexts', '-o', 'name']);
			if (failed) {
				throw new Error(explainError(stderr));
			}
			const browse = { label: '$(folder-opened) Use another kubeconfig file…', description: 'Such as one downloaded from Rancher' };
			const picked = await vscode.window.showQuickPick(
				[...stdout.split(/\r?\n/).filter(Boolean).map(label => ({ label })), browse],
				{ title: 'Add a server with pods', placeHolder: 'Choose a server (kubectl context)' });
			if (picked !== browse) {
				return picked && { context: picked.label, kubeconfig };
			}
			const files = await vscode.window.showOpenDialog({ title: 'Choose a kubeconfig file', openLabel: 'Use file' });
			if (!files?.[0]) {
				return undefined;
			}
			kubeconfig = toPortable(path.normalize(files[0].fsPath), pathContext());
		}
	}

	/** Returns an empty string for all namespaces, and undefined when cancelled. */
	private async pickNamespace(target: Target): Promise<string | undefined> {
		const { stdout, failed } = await this.kubectl([...this.target(target), 'get', 'namespaces', '-o', 'name', '--request-timeout=10s']);
		const names = failed ? [] : stdout.split(/\r?\n/).filter(Boolean).map(line => line.replace(/^.*\//, ''));
		const all = { label: '$(layers) All namespaces' };
		const type = { label: '$(edit) Type a name…' };
		if (names.length) {
			const picked = await vscode.window.showQuickPick([...names.map(label => ({ label })), all, type], { title: 'Add a server with pods', placeHolder: 'Choose the namespace your services run in' });
			if (picked !== type) {
				return picked === all ? '' : picked?.label;
			}
		}
		const typed = await vscode.window.showInputBox({
			title: 'Add a server with pods',
			prompt: names.length ? 'Namespace' : 'Namespace (the list could not be loaded, which is normal if your account can only see its own)',
			validateInput: text => /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(text.trim()) ? undefined : 'Use lowercase letters, numbers and dashes.',
		});
		return typed?.trim();
	}

	dispose() {
		clearTimeout(this.timer);
	}
}

export const logsId = (clusterId: string, pod: Pick<PodView, 'name'>, previous: boolean) => `logs:${clusterId}:${pod.name}${previous ? ':previous' : ''}`;

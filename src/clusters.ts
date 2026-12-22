import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { addNamed, pathContext } from './config';
import { Event, parseEvents, parseWorkloads, Resource } from './kube';
import { call, explainError, isLoginProblem } from './kubeApi';
import { connect, Connection, defaultKubeconfigs, Kubeconfig, LoginError, readKubeconfig } from './kubeconfig';
import { resolvePath, toPortable } from './paths';
import { LogTerminal } from './podLogs';
import { Runner } from './runner';
import { ClusterDef, ClusterView, OptionsView, PodView, WorkloadAction, WorkloadView } from './shared';

type Target = Pick<ClusterDef, 'context' | 'kubeconfig'>;

const PLURAL: Record<string, string> = { Deployment: 'deployments', StatefulSet: 'statefulsets', DaemonSet: 'daemonsets' };
const TITLE = 'Connect to pods';
/** How often to look again shortly after an action, while pods are being replaced. */
const FAST = 3000;
const FAST_FOR = 90_000;

/** Shows the services and pods of Kubernetes clusters, using the login in the user's kubeconfig files. */
export class Clusters implements vscode.Disposable {
	private views: ClusterView[] = [];
	private interval = 0;
	private visible = false;
	private timer?: NodeJS.Timeout;
	private fastUntil = 0;
	private readonly loading = new Map<string, Promise<void>>();

	private readonly logTerminals = new Map<string, vscode.Terminal>();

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
			const connection = await this.connect(view);
			const scope = view.namespace ? `/namespaces/${encodeURIComponent(view.namespace)}` : '';
			const sources = [...Object.entries(PLURAL).map(([kind, plural]) => ({ kind, path: `/apis/apps/v1${scope}/${plural}` })), { kind: 'Pod', path: `/api/v1${scope}/pods` }];
			const [results, readOnly] = await Promise.all([
				Promise.allSettled(sources.map(async ({ kind, path: from }) =>
					((await call<{ items?: Resource[] | null }>(connection, from)).items ?? []).map(item => ({ ...item, kind })))),
				this.isReadOnly(connection, view.namespace),
			]);
			const failure = results.find(r => r.status === 'rejected')?.reason;
			if (failure && results.every(r => r.status === 'rejected')) {
				throw failure;
			}
			const workloads = parseWorkloads(results.flatMap(r => r.status === 'fulfilled' ? r.value : []));
			this.patch(view.id, {
				status: 'ok', needsLogin: false, readOnly,
				workloads: readOnly ? workloads.map(w => ({ ...w, actions: [] })) : workloads,
				problem: failure ? `Some items are missing. ${explainError(failure)}` : undefined,
			});
		} catch (e) {
			this.patch(view.id, { status: 'error', problem: explainError(e), needsLogin: isLoginProblem(e) });
		}
	}

	/** Asks the cluster whether this account may change services. Unclear answers count as yes, since the action itself reports problems. */
	private async isReadOnly(connection: Connection, namespace?: string): Promise<boolean> {
		if (!namespace) {
			return false; // It can differ for each namespace
		}
		try {
			const review = await call<{ status?: { allowed?: boolean } }>(connection, '/apis/authorization.k8s.io/v1/selfsubjectaccessreviews', {
				method: 'POST',
				body: { apiVersion: 'authorization.k8s.io/v1', kind: 'SelfSubjectAccessReview', spec: { resourceAttributes: { namespace, verb: 'patch', group: 'apps', resource: 'deployments' } } },
			});
			return review.status?.allowed === false;
		} catch {
			return false;
		}
	}

	private config(kubeconfig?: string): Kubeconfig {
		if (!kubeconfig) {
			return readKubeconfig(defaultKubeconfigs());
		}
		const file = resolvePath(kubeconfig, pathContext());
		if (!file) {
			throw new LoginError(`The kubeconfig file "${kubeconfig}" was not found.`);
		}
		return readKubeconfig([file]);
	}

	/** Reads the file every time, so that a replaced kubeconfig works right away. */
	private async connect({ context, kubeconfig }: Target): Promise<Connection> {
		return connect(this.config(kubeconfig), context);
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
		const remembered = `replicas:${cluster.name}|${key}`;
		if (action === 'stop') {
			await this.memento.update(remembered, workload.desired);
		}
		const spec = action === 'restart'
			? { template: { metadata: { annotations: { 'kubectl.kubernetes.io/restartedAt': new Date().toISOString() } } } }
			: { replicas: action === 'stop' ? 0 : this.memento.get<number>(remembered, 1) };
		this.setBusy(clusterId, key, labels[1]);
		try {
			await call(await this.connect(cluster), `/apis/apps/v1/namespaces/${workload.namespace}/${PLURAL[workload.kind]}/${workload.name}`, {
				method: 'PATCH', contentType: 'application/merge-patch+json', body: { spec },
			}).catch(e => {
				throw new Error(explainError(e));
			});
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
				const { items } = await call<{ items?: Event[] }>(await this.connect(cluster),
					`/api/v1/namespaces/${pod.namespace}/events?fieldSelector=${encodeURIComponent(`involvedObject.name=${pod.name}`)}`);
				lines = parseEvents(items ?? []);
			} catch (e) {
				lines = [explainError(e)];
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
		const names = previous && pod.crashed ? [pod.crashed] : pod.containers;
		const paths = names.map(container => ({
			container,
			path: `/api/v1/namespaces/${pod.namespace}/pods/${pod.name}/log?container=${encodeURIComponent(container)}&tailLines=500&${previous ? 'previous=true' : 'follow=true'}`,
		}));
		const pty = new LogTerminal(() => this.connect(cluster), paths, exitCode => this.runner.end(id, exitCode));
		this.logTerminals.get(id)?.dispose();
		this.runner.begin(id, () => pty.close());
		const terminal = vscode.window.createTerminal({ name: `${workload.name} logs`, iconPath: new vscode.ThemeIcon('output'), pty });
		this.logTerminals.set(id, terminal);
		terminal.show(true);
	}

	/** Walks the user through adding a cluster: which kubeconfig and context, which namespace, and what to call it. */
	async add(): Promise<void> {
		const target = await this.pickTarget();
		const namespace = target && await this.pickNamespace(target);
		if (!target || namespace === undefined) {
			return;
		}
		const name = await vscode.window.showInputBox({
			title: TITLE, prompt: 'Name shown in the Servers tab',
			value: namespace ? `${target.context} / ${namespace}` : target.context,
			validateInput: text => !text.trim() ? 'Enter a name.' : this.views.some(v => v.name === text.trim()) ? 'You already have one with this name.' : undefined,
		});
		if (name) {
			await addNamed('clusters', { name: name.trim(), ...target, namespace: namespace || undefined }, vscode.ConfigurationTarget.Global);
		}
	}

	/** Replaces the kubeconfig of a cluster whose login has expired. */
	async renew(id: string): Promise<void> {
		const view = this.views.find(v => v.id === id);
		const target = view && await this.importFile(view.context);
		if (view && target) {
			// The same file may have been replaced on disk, which changes no setting
			await addNamed('clusters', { name: view.name, ...target, namespace: view.namespace }, vscode.ConfigurationTarget.Global);
			await this.load(id);
		}
	}

	private async pickTarget(): Promise<Target | undefined> {
		let known: Kubeconfig | undefined;
		try {
			known = this.config();
		} catch {
			// A broken default file shouldn't get in the way of importing another one
		}
		if (!known?.contexts.size) {
			return this.importFile();
		}
		const browse = { label: '$(folder-opened) Import a kubeconfig file…', description: 'Such as one downloaded from Rancher' };
		const picked = await vscode.window.showQuickPick([browse, ...contextItems(known)], { title: TITLE, placeHolder: 'Import a kubeconfig, or choose a server you already have' });
		return picked === browse ? this.importFile() : picked && { context: picked.label };
	}

	/** Lets the user choose a kubeconfig file and, if it has several contexts, one of those. */
	private async importFile(preferred?: string): Promise<Target | undefined> {
		const downloads = path.join(os.homedir(), 'Downloads');
		const picked = (await vscode.window.showOpenDialog({
			title: 'Import a kubeconfig file', openLabel: 'Import', defaultUri: vscode.Uri.file(fs.existsSync(downloads) ? downloads : os.homedir()),
		}))?.[0];
		if (!picked) {
			return undefined;
		}
		if (picked.scheme !== 'file') {
			throw new Error('Copy the kubeconfig to the machine this window is connected to, then choose it there.');
		}
		const config = readKubeconfig([picked.fsPath]);
		const kubeconfig = toPortable(picked.fsPath, pathContext());
		const names = [...config.contexts.keys()];
		if (!names.length) {
			throw new Error('This kubeconfig has no servers in it.');
		}
		// When renewing, a file without the expected server is never accepted silently: it could be for another cluster
		const context = preferred ? names.find(n => n === preferred) : names.length === 1 ? names[0] : undefined;
		if (context) {
			return { context, kubeconfig };
		}
		const chosen = await vscode.window.showQuickPick(contextItems(config), {
			title: TITLE, placeHolder: preferred ? `This file has no server called "${preferred}". Choose the one to use instead` : 'Choose a server',
		});
		return chosen && { context: chosen.label, kubeconfig };
	}

	/** Returns an empty string for all namespaces, and undefined when cancelled. */
	private async pickNamespace(target: Target): Promise<string | undefined> {
		const connection = await this.connect(target).catch(e => {
			throw new Error(explainError(e));
		});
		const names = await this.listNamespaces(connection);
		const all = { label: '$(layers) All namespaces' };
		const type = { label: '$(edit) Type a name…' };
		if (names.length) {
			const picked = await vscode.window.showQuickPick([...names.map(label => ({ label })), all, type], { title: TITLE, placeHolder: 'Choose the namespace your services run in' });
			if (picked !== type) {
				return picked === all ? '' : picked?.label;
			}
		}
		const typed = await vscode.window.showInputBox({
			title: TITLE,
			value: this.config(target.kubeconfig).contexts.get(target.context)?.namespace,
			prompt: names.length ? 'Namespace' : 'Namespace (your account can\'t list them, which is common; Rancher shows the name next to each service)',
			validateInput: text => /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(text.trim()) ? undefined : 'Use lowercase letters, numbers and dashes.',
		});
		return typed?.trim();
	}

	private async listNamespaces(connection: Connection): Promise<string[]> {
		try {
			const { items } = await call<{ items?: Resource[] }>(connection, '/api/v1/namespaces');
			return (items ?? []).map(n => n.metadata.name);
		} catch (e) {
			// Anything but "not allowed" means the server can't be used at all, so say so now
			if ((e as { status?: number }).status !== 403) {
				throw new Error(explainError(e));
			}
		}
		try {
			// Rancher's own API lists just the namespaces this account can see
			const { data } = await call<{ data?: { id?: string }[] }>(connection, '/v1/namespaces');
			return (data ?? []).flatMap(n => n.id ?? []);
		} catch {
			return [];
		}
	}

	dispose() {
		clearTimeout(this.timer);
		this.logTerminals.forEach(terminal => terminal.dispose());
	}
}

/** The contexts of a kubeconfig, with its current one first. */
function contextItems(config: Kubeconfig) {
	return [...config.contexts.keys()].sort((a, b) => Number(b === config.current) - Number(a === config.current))
		.map(label => ({ label, description: config.clusters.get(config.contexts.get(label)?.cluster ?? '')?.server }));
}

const logsId = (clusterId: string, pod: Pick<PodView, 'name'>, previous: boolean) => `logs:${clusterId}:${pod.name}${previous ? ':previous' : ''}`;

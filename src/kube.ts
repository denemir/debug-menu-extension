// Turns kubectl's JSON output into what the Servers tab shows. No VS Code or process code here.
import { PodView, WorkloadAction, WorkloadView } from './shared';

interface ContainerState {
	waiting?: { reason?: string; message?: string };
	running?: { startedAt?: string };
	terminated?: { reason?: string; message?: string; exitCode?: number; signal?: number };
}
interface ContainerStatus { name: string; ready?: boolean; restartCount?: number; state?: ContainerState; lastState?: ContainerState }
interface Condition { type: string; status: string; reason?: string; message?: string }
interface Resource {
	kind: string;
	metadata: {
		name: string; namespace?: string; generation?: number; creationTimestamp?: string; deletionTimestamp?: string;
		labels?: Record<string, string>; ownerReferences?: { kind: string; name: string; controller?: boolean }[];
	};
	spec?: {
		replicas?: number; updateStrategy?: { type?: string }; containers?: { name: string; image?: string }[];
		template?: { spec?: { containers?: { image?: string }[] } };
	};
	status?: {
		phase?: string; reason?: string; message?: string; conditions?: Condition[]; containerStatuses?: ContainerStatus[]; initContainerStatuses?: ContainerStatus[];
		observedGeneration?: number; replicas?: number; readyReplicas?: number; updatedReplicas?: number; currentRevision?: string; updateRevision?: string;
		desiredNumberScheduled?: number; numberReady?: number; updatedNumberScheduled?: number;
	};
}

const FAILING = /BackOff|Err|Error|Invalid|Failed|OOMKilled|Evicted|ContainerCannotRun|DeadlineExceeded|Unschedulable|NodeLost/;

/** What common reasons mean, for people who don't work with Kubernetes every day. */
const MEANING: Record<string, string> = {
	CrashLoopBackOff: 'It keeps crashing after it starts.',
	ImagePullBackOff: 'Its image can\'t be downloaded.',
	ErrImagePull: 'Its image can\'t be downloaded.',
	InvalidImageName: 'Its image name is not valid.',
	CreateContainerConfigError: 'A config map or secret it needs is missing.',
	OOMKilled: 'It ran out of memory.',
	Unschedulable: 'No machine in the cluster has room for it.',
	Evicted: 'The machine it was on ran short of resources.',
};

/** Reads the output of `kubectl get deployments,statefulsets,daemonsets,pods -o json`. Problems come first. */
export function parseWorkloads(json: string): WorkloadView[] {
	const items: Resource[] = JSON.parse(json).items ?? [];
	const id = (kind: string, namespace: string | undefined, name: string) => `${kind}/${namespace ?? ''}/${name}`;
	const workloads = items.filter(i => i.kind !== 'Pod');
	const known = new Set(workloads.map(w => id(w.kind, w.metadata.namespace, w.metadata.name)));

	const pods = new Map<string, Resource[]>();
	const others = new Map<string, { kind: string; name: string; pods: Resource[] }>();
	for (const pod of items.filter(i => i.kind === 'Pod')) {
		const { namespace } = pod.metadata;
		const owner = ownerOf(pod);
		const key = id(owner.kind, namespace, owner.name);
		if (known.has(key)) {
			pods.set(key, [...pods.get(key) ?? [], pod]);
		} else if (pod.status?.phase !== 'Succeeded') {
			const other = others.get(key) ?? { ...owner, pods: [] };
			other.pods.push(pod);
			others.set(key, other);
		}
	}

	const rank: Record<WorkloadView['status'], number> = { down: 0, degraded: 1, starting: 2, up: 3, stopped: 4 };
	return [
		...workloads.map(w => readWorkload(w, pods.get(id(w.kind, w.metadata.namespace, w.metadata.name)) ?? [])),
		...[...others].map(([key, other]) => readOther(key, other)),
	].sort((a, b) => rank[a.status] - rank[b.status] || a.name.localeCompare(b.name));
}

function ownerOf(pod: Resource): { kind: string; name: string } {
	const owners = pod.metadata.ownerReferences ?? [];
	const owner = owners.find(o => o.controller) ?? owners[0];
	if (owner?.kind === 'ReplicaSet') {
		// A deployment's replica set is called "<deployment>-<hash>"
		const hash = pod.metadata.labels?.['pod-template-hash'];
		return { kind: 'Deployment', name: hash && owner.name.endsWith(`-${hash}`) ? owner.name.slice(0, -hash.length - 1) : owner.name.replace(/-[^-]+$/, '') };
	}
	return owner ?? { kind: 'Pod', name: pod.metadata.name };
}

function readWorkload(w: Resource, podResources: Resource[]): WorkloadView {
	const { spec = {}, status = {}, metadata } = w;
	const isDaemon = w.kind === 'DaemonSet';
	const desired = isDaemon ? status.desiredNumberScheduled ?? 0 : spec.replicas ?? 1;
	const ready = (isDaemon ? status.numberReady : status.readyReplicas) ?? 0;
	const pods = podResources.map(readPod);

	const isBehind = (status.observedGeneration ?? 0) < (metadata.generation ?? 0);
	const manual = spec.updateStrategy?.type === 'OnDelete';
	const isUpdating = isBehind || (w.kind === 'Deployment' ? (status.updatedReplicas ?? 0) < desired || (status.replicas ?? 0) > desired
		: manual ? false
		: isDaemon ? (status.updatedNumberScheduled ?? 0) < desired
		: status.currentRevision !== status.updateRevision);
	// Reported when pods can't even be created, for example because of a quota
	const blocked = status.conditions?.find(c => c.type === 'ReplicaFailure' && c.status === 'True')?.message;
	const isFailing = blocked !== undefined || pods.some(p => p.health === 'bad');

	const state: WorkloadView['status'] = desired === 0 && !isDaemon ? 'stopped'
		: isFailing ? (ready === 0 ? 'down' : 'degraded')
		: ready < desired || isUpdating ? 'starting'
		: 'up';
	const actions: WorkloadAction[] = isDaemon ? ['restart'] : desired === 0 ? ['start'] : ['restart', 'stop'];
	return {
		key: `${w.kind}/${metadata.namespace ?? ''}/${metadata.name}`,
		kind: w.kind, name: metadata.name, namespace: metadata.namespace ?? '', status: state, ready, desired,
		images: (spec.template?.spec?.containers ?? []).flatMap(c => c.image ?? []),
		note: blocked, pods, actions,
	};
}

/** Pods without a deployment, such as those of a job. They can be inspected but not restarted. */
function readOther(key: string, other: { kind: string; name: string; pods: Resource[] }): WorkloadView {
	const pods = other.pods.map(readPod);
	const ready = pods.filter(p => p.health === 'ok').length;
	return {
		key, kind: other.kind, name: other.name, namespace: other.pods[0].metadata.namespace ?? '',
		status: ready === pods.length ? 'up' : pods.some(p => p.health === 'bad') ? (ready ? 'degraded' : 'down') : 'starting',
		ready, desired: pods.length, images: (other.pods[0].spec?.containers ?? []).flatMap(c => c.image ?? []), pods, actions: [],
	};
}

function readPod(pod: Resource): PodView {
	const { metadata, status = {} } = pod;
	const containers = status.containerStatuses ?? [];
	const init = (status.initContainerStatuses ?? []).filter(c => !c.ready && (c.state?.waiting || c.state?.terminated?.exitCode));
	const ready = containers.filter(c => c.ready).length;
	const total = pod.spec?.containers?.length ?? containers.length;
	const restarts = [...containers, ...status.initContainerStatuses ?? []].reduce((sum, c) => sum + (c.restartCount ?? 0), 0);

	const stuck = [...init, ...containers].find(c => c.state?.waiting?.reason && !/^(ContainerCreating|PodInitializing)$/.test(c.state.waiting.reason))
		?? [...init, ...containers].find(c => c.state?.terminated && c.state.terminated.exitCode !== 0);
	const now = stuck?.state?.waiting ?? stuck?.state?.terminated;
	const unscheduled = status.conditions?.find(c => c.type === 'PodScheduled' && c.status === 'False');
	const reason = metadata.deletionTimestamp ? 'Terminating' : now?.reason ?? status.reason ?? unscheduled?.reason
		?? containers.find(c => c.state?.waiting)?.state?.waiting?.reason ?? status.phase ?? 'Unknown';

	const last = [...containers, ...status.initContainerStatuses ?? []].find(c => c.lastState?.terminated);
	const ended = stuck?.state?.terminated ?? stuck?.lastState?.terminated ?? (ready < total ? last?.lastState?.terminated : undefined);
	const isBad = !metadata.deletionTimestamp && (FAILING.test(reason) || status.phase === 'Failed');
	const isOk = status.phase === 'Succeeded' || (status.phase === 'Running' && ready === total);
	const details = [
		// Between restarts a pod can show its last exit, such as "Error", instead of CrashLoopBackOff
		isBad && restarts > 0 && stuck?.state?.terminated ? MEANING.CrashLoopBackOff
			: MEANING[reason] ?? (reason === 'Running' && !isOk ? 'It is running but not ready yet.' : undefined),
		ended && `Last exit: ${ended.reason && ended.reason !== 'Error' ? `${ended.reason}, ` : ''}code ${ended.exitCode ?? '?'}.${MEANING[ended.reason ?? ''] ? ` ${MEANING[ended.reason ?? '']}` : ''}`,
		ended?.message?.trim(),
		reason !== 'CrashLoopBackOff' ? (now?.message ?? status.message ?? unscheduled?.message)?.trim() : undefined,
	];
	return {
		name: metadata.name, namespace: metadata.namespace ?? '', reason,
		health: isBad ? 'bad' : isOk && !metadata.deletionTimestamp ? 'ok' : 'waiting',
		ready: `${ready}/${total}`, restarts, created: metadata.creationTimestamp,
		details: isOk ? [] : [...new Set(details.filter(d => d !== undefined && d !== ''))] as string[],
		crashed: last?.name,
	};
}

/** Reads the warnings from `kubectl get events -o json`, newest first. */
export function parseEvents(json: string): string[] {
	interface Event { type?: string; reason?: string; message?: string; lastTimestamp?: string; eventTime?: string; count?: number }
	const events: Event[] = JSON.parse(json).items ?? [];
	const time = (e: Event) => Date.parse(e.lastTimestamp ?? e.eventTime ?? '') || 0;
	return [...new Set(events.filter(e => e.type === 'Warning').sort((a, b) => time(b) - time(a))
		.map(e => `${e.reason}: ${e.message?.trim()}${(e.count ?? 1) > 1 ? ` (${e.count} times)` : ''}`))].slice(0, 5);
}

/** Says what to do about a kubectl error, followed by what kubectl said. */
export function explainError(stderr: string): string {
	const text = stderr.trim().split(/\r?\n/).filter(line => !/^[EWI]\d{4} /.test(line)).pop()?.replace(/^(error|Error from server[^:]*): /, '') || stderr.trim().slice(-300);
	const hint = /unauthorized|must be logged in|provide credentials|token.*expired/i.test(stderr) ? 'Your login has expired or is missing. Log in again, or download a new kubeconfig from Rancher.'
		: /forbidden/i.test(stderr) ? 'Your account isn\'t allowed to do this.'
		: /no such host|connection refused|i\/o timeout|timed out|deadline exceeded|no route to host|unable to connect/i.test(stderr) ? 'The server can\'t be reached. Check your network or VPN.'
		: /context .*(does not exist|not found)|no context/i.test(stderr) ? 'This context is no longer in your kubeconfig.'
		: /x509|certificate/i.test(stderr) ? 'The server\'s certificate isn\'t trusted.'
		: undefined;
	return hint ? `${hint} (${text})` : text;
}

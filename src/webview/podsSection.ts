import { ClusterView, PodView, RunStatus, State, WorkloadAction, WorkloadView } from '../shared';
import { h, icon, iconButton, region } from './dom';
import { post, refresh, saveUi, ui, View } from './main';

const STATUS: Record<WorkloadView['status'], { label: string; dot: string }> = {
	up: { label: 'Up', dot: 'up' }, starting: { label: 'Starting', dot: 'checking' }, degraded: { label: 'Partly down', dot: 'error' },
	down: { label: 'Down', dot: 'down' }, stopped: { label: 'Stopped', dot: 'unknown' },
};
const ACTIONS: Record<WorkloadAction, { label: string; icon: string; hint: string }> = {
	restart: { label: 'Redeploy', icon: 'debug-restart', hint: 'Replace its pods with new ones, like Redeploy in Rancher' },
	start: { label: 'Start', icon: 'play', hint: 'Start its pods again' },
	stop: { label: 'Stop', icon: 'debug-stop', hint: 'Shut down all of its pods' },
};

/** The part of the Servers tab that shows Kubernetes services and their pods. */
export function podsSection(): View {
	const toolbar = h('div', {});
	const list = h('div', {});
	const open = new Set<string>();
	const search = h('input', {
		type: 'search', placeholder: 'Find a service', 'aria-label': 'Find a service', value: ui.podSearch,
		oninput: () => {
			saveUi({ podSearch: search.value });
			refresh();
		},
	});
	const searchBox = h('div', { class: 'search' }, search);

	function drawCluster(cluster: ClusterView, runs: State['runs']) {
		const key = `cluster:${cluster.id}`;
		const isOpen = !ui.collapsed.includes(key);
		const counted = cluster.workloads.filter(w => w.status !== 'stopped');
		const up = counted.filter(w => w.status === 'up').length;
		const words = ui.podSearch.toLowerCase().split(/\s+/).filter(Boolean);
		const shown = cluster.workloads.filter(w => (!ui.onlyProblems || !['up', 'stopped'].includes(w.status))
			&& words.every(word => `${w.namespace} ${w.name}`.toLowerCase().includes(word)));
		const where = [cluster.context, cluster.namespace ?? 'all namespaces'].join(' / ');
		return h('section', { class: 'group' },
			h('div', { class: 'divider' },
				h('button', {
					class: 'group-name', 'aria-expanded': String(isOpen), 'data-key': key, title: where, onclick: () => {
						saveUi({ collapsed: isOpen ? [...ui.collapsed, key] : ui.collapsed.filter(k => k !== key) });
						refresh();
					},
				}, icon(isOpen ? 'chevron-down' : 'chevron-right'), h('span', { class: 'name' }, cluster.name),
				cluster.status === 'ok' && h('span', { class: `count ${up < counted.length ? 'bad' : ''}` }, `${up} of ${counted.length} up`),
				cluster.status === 'loading' && icon('loading', 'codicon-modifier-spin')),
				iconButton('refresh', `Refresh ${cluster.name}`, () => post({ type: 'loadCluster', id: cluster.id }), `${key}|refresh`),
				cluster.origin !== 'preset' && iconButton('trash', `Remove ${cluster.name} from this list`,
					() => post({ type: 'removeEntry', list: 'clusters', key: cluster.name, origin: cluster.origin }), `${key}|remove`)),
			cluster.problem && h('p', { class: 'problem' }, icon('warning'), h('span', {}, cluster.problem)),
			cluster.needsLogin && h('div', { class: 'renew' }, h('button', { class: 'primary', 'data-key': `${key}|renew`, onclick: () => post({ type: 'renewCluster', id: cluster.id }) }, 'Import new kubeconfig…')),
			cluster.readOnly && isOpen && h('p', { class: 'full-path' }, 'View only. Your account can\'t redeploy or stop services here.'),
			isOpen && (shown.length
				? h('ul', { class: cluster.status === 'error' ? 'stale' : '' }, shown.map(w => drawWorkload(cluster, w, runs)))
				: cluster.status === 'ok' && h('p', { class: 'full-path' },
					!cluster.workloads.length ? 'No services here.' : ui.onlyProblems && !words.length ? 'Everything is up.' : 'Nothing matches.')));
	}

	function drawWorkload(cluster: ClusterView, workload: WorkloadView, runs: State['runs']) {
		const key = `${cluster.id}|${workload.key}`;
		const isOpen = open.has(key);
		const busy = cluster.busy[workload.key];
		const status = STATUS[workload.status];
		const act = (action: WorkloadAction) => post({ type: 'workload', cluster: cluster.id, key: workload.key, action });
		const quick = workload.actions.find(a => a !== 'stop');
		const reason = workload.pods.find(p => p.health === 'bad')?.reason;
		return h('li', { class: `item ${isOpen ? 'open' : ''}` },
			h('div', { class: 'row' },
				h('button', {
					class: 'item-name', 'aria-expanded': String(isOpen), 'data-key': key, title: `${workload.kind} ${workload.name}`, onclick: () => {
						if (!open.delete(key)) {
							open.add(key);
							post({ type: 'loadEvents', cluster: cluster.id, key: workload.key });
						}
						refresh();
					},
				},
				h('span', { class: `dot inline ${status.dot}`, 'aria-hidden': 'true' }),
				h('span', { class: 'name' }, workload.name),
				h('span', { class: `detail ${['down', 'degraded'].includes(workload.status) ? 'bad' : ''}` },
					busy ?? [workload.status === 'stopped' ? '' : `${workload.ready}/${workload.desired}`, status.label, reason].filter(Boolean).join(' · '))),
				busy ? h('span', { class: 'status' }, icon('loading', 'codicon-modifier-spin'))
					: quick && iconButton(ACTIONS[quick].icon, `${ACTIONS[quick].label} ${workload.name}`, () => act(quick), `${key}|${quick}`, 'run')),
			isOpen && h('div', { class: 'item-body' },
				h('div', { class: 'muted' }, [workload.kind, !cluster.namespace && workload.namespace, workload.images.map(i => i.replace(/^.*\//, '')).join(', ')].filter(Boolean).join(' · ')),
				workload.note && h('p', { class: 'problem' }, icon('warning'), h('span', {}, workload.note)),
				workload.actions.length > 0 && h('div', { class: 'buttons' }, workload.actions.map(a =>
					h('button', { class: a === 'stop' ? 'secondary' : 'primary', disabled: busy !== undefined, title: ACTIONS[a].hint, 'data-key': `${key}|go-${a}`, onclick: () => act(a) }, ACTIONS[a].label))),
				workload.pods.map(pod => drawPod(cluster, workload, pod, runs))));
	}

	function drawPod(cluster: ClusterView, workload: WorkloadView, pod: PodView, runs: State['runs']) {
		const key = `${cluster.id}|${pod.name}`;
		const events = pod.health === 'ok' ? [] : cluster.events[pod.name] ?? [];
		const logs = (previous: boolean) => {
			const run: RunStatus | undefined = runs[`logs:${cluster.id}:${pod.name}${previous ? ':previous' : ''}`];
			const label = run?.state === 'running' ? 'Stop logs' : previous ? 'Logs before crash' : 'Logs';
			return h('button', { class: 'link', 'data-key': `${key}|logs${previous}`, onclick: () => post({ type: 'podLogs', cluster: cluster.id, key: workload.key, pod: pod.name, previous }) }, label);
		};
		return h('div', { class: 'pod' },
			h('div', { class: 'ellipsis', title: pod.name }, pod.name),
			h('div', { class: pod.health === 'bad' ? 'bad' : 'muted' },
				[pod.reason, `${pod.ready} ready`, pod.restarts > 0 && `${pod.restarts} restart${pod.restarts > 1 ? 's' : ''}`, age(pod.created)].filter(Boolean).join(' · ')),
			pod.details.map(detail => h('p', { class: 'reason' }, detail)),
			events.length > 0 && h('ul', { class: 'events', 'aria-label': 'Recent warnings' }, events.map(e => h('li', {}, e))),
			h('div', { class: 'links' }, logs(false), pod.crashed && logs(true)));
	}

	return {
		el: h('div', {}, toolbar, searchBox, list),
		update({ clusters, runs }) {
			const total = clusters.reduce((sum, c) => sum + c.workloads.length, 0);
			searchBox.hidden = total < 8 && !ui.podSearch;
			region(toolbar, [clusters.length > 0, ui.onlyProblems], () => [h('div', { class: 'toolbar pods-title' },
				h('h2', {}, 'Pods'),
				h('div', { class: 'row' },
					clusters.length > 0 && h('button', {
						class: 'chip', 'aria-pressed': String(ui.onlyProblems), 'data-key': 'problems', onclick: () => {
							saveUi({ onlyProblems: !ui.onlyProblems });
							refresh();
						},
					}, 'Only problems'),
					clusters.length > 0 && iconButton('add', 'Add a server with pods', () => post({ type: 'addCluster' }), 'add-cluster')))]);
			const logRuns = Object.fromEntries(Object.entries(runs).filter(([id]) => id.startsWith('logs:')));
			region(list, [clusters, logRuns, ui, [...open]], () => clusters.length
				? clusters.map(c => drawCluster(c, runs))
				: [h('div', { class: 'empty' },
					h('p', {}, 'See which of your services are up, and redeploy or start them. Import the kubeconfig file you downloaded from Rancher to get started.'),
					h('div', { class: 'buttons' }, h('button', { class: 'primary', onclick: () => post({ type: 'addCluster' }) }, 'Connect to pods')))]);
		},
	};
}

function age(created?: string): string {
	const minutes = created ? Math.max(0, Math.floor((Date.now() - Date.parse(created)) / 60_000)) : NaN;
	if (Number.isNaN(minutes)) {
		return '';
	}
	return minutes < 1 ? 'new' : minutes < 60 ? `${minutes} min old` : minutes < 2880 ? `${Math.floor(minutes / 60)} h old` : `${Math.floor(minutes / 1440)} days old`;
}

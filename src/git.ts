import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { BranchView } from './shared';

/** Runs git without taking locks, so background refreshes never get in the way of the user's own commands. */
function git(cwd: string, ...args: string[]): Promise<string | undefined> {
	return new Promise(resolve => {
		execFile('git', ['--no-optional-locks', ...args], { cwd, timeout: 10_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
			(error, stdout) => resolve(error ? undefined : stdout.trimEnd()));
	});
}

/** Parses `git status --porcelain=v2 --branch`. */
export function parseStatus(text: string): BranchView {
	const branch: BranchView = { name: '', detached: false, ahead: 0, behind: 0, staged: 0, changed: 0, untracked: 0, conflicts: 0 };
	let commit = '';
	for (const line of text.split('\n')) {
		const header = /^# branch\.(\w+) (.*)$/.exec(line);
		if (header) {
			const [, key, value] = header;
			if (key === 'oid') { commit = value.slice(0, 7); }
			if (key === 'head') { branch.name = value; }
			if (key === 'upstream') { branch.upstream = value; }
			if (key === 'ab') {
				const counts = /^\+(\d+) -(\d+)$/.exec(value);
				branch.ahead = Number(counts?.[1] ?? 0);
				branch.behind = Number(counts?.[2] ?? 0);
			}
		} else if (/^[12] /.test(line)) {
			if (line[2] !== '.') { branch.staged++; }
			if (line[3] !== '.') { branch.changed++; }
		} else if (line.startsWith('u ')) {
			branch.conflicts++;
		} else if (line.startsWith('? ')) {
			branch.untracked++;
		}
	}
	if (branch.name === '(detached)') {
		branch.detached = true;
		branch.name = commit;
	}
	return branch;
}

export async function readBranch(dir: string): Promise<BranchView | undefined> {
	const [status, log, gitDir] = await Promise.all([
		git(dir, 'status', '--porcelain=v2', '--branch'),
		git(dir, 'log', '-1', '--format=%s (%cr)'),
		git(dir, 'rev-parse', '--absolute-git-dir'),
	]);
	if (status === undefined) {
		return undefined;
	}
	const branch = parseStatus(status);
	branch.lastCommit = log || undefined;
	const has = (name: string) => gitDir !== undefined && fs.existsSync(path.join(gitDir, name));
	branch.operation = has('rebase-merge') || has('rebase-apply') ? 'Rebasing'
		: has('MERGE_HEAD') ? 'Merging'
		: has('CHERRY_PICK_HEAD') ? 'Cherry-picking'
		: undefined;
	return branch;
}

export async function readFileHistory(file: string): Promise<{ changes?: string; lastCommit?: string }> {
	const dir = path.dirname(file);
	const name = path.basename(file);
	const [numstat, log, untracked] = await Promise.all([
		git(dir, 'diff', '--numstat', 'HEAD', '--', name),
		git(dir, 'log', '-1', '--format=%an, %cr', '--', name),
		git(dir, 'ls-files', '--others', '--exclude-standard', '--', name),
	]);
	const counts = /^(\d+)\t(\d+)\t/.exec(numstat ?? '');
	return {
		changes: untracked ? 'Untracked' : counts ? `+${counts[1]} −${counts[2]}` : undefined,
		lastCommit: log || undefined,
	};
}

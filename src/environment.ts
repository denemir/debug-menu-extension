import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { EnvironmentChoice, EnvironmentId, EnvironmentView } from './shared';

interface Profile {
	/** File types listed from script folders unless the user picks their own. */
	scriptExtensions: string[];
	/** Where aliases usually live, relative to the home folder. A trailing slash means every file in that folder. */
	aliasFiles: string[];
}

const COMMON = ['js', 'mjs', 'cjs', 'ts', 'py'];
const UNIX: Profile = {
	scriptExtensions: ['sh', 'bash', 'zsh', 'ksh', 'ps1', ...COMMON],
	aliasFiles: ['.bash_aliases', '.aliases', '.bashrc', '.bash_profile', '.zsh_aliases', '.zshrc'],
};

export const PROFILES: Record<EnvironmentId, Profile> = {
	windows: {
		scriptExtensions: ['ps1', 'cmd', 'bat', 'sh', 'bash', 'zsh', 'ksh', ...COMMON],
		aliasFiles: [
			'Documents/PowerShell/Microsoft.PowerShell_profile.ps1', 'Documents/WindowsPowerShell/Microsoft.PowerShell_profile.ps1',
			'.bash_aliases', '.aliases', '.bashrc', '.bash_profile',
		],
	},
	// Red Hat's default .bashrc loads every file in .bashrc.d
	redhat: { ...UNIX, aliasFiles: ['.bashrc.d/', ...UNIX.aliasFiles] },
	linux: UNIX,
	macos: { ...UNIX, aliasFiles: ['.zshrc', '.zsh_aliases', '.aliases', '.bash_profile', '.bashrc'] },
};

export const isEnvironment = (value: unknown): value is EnvironmentChoice => value === 'auto' || (typeof value === 'string' && Object.hasOwn(PROFILES, value));

/** Reads /etc/os-release, which every current Linux distribution has. */
export function parseOsRelease(text: string): { id: 'redhat' | 'linux'; name: string } {
	const field = (key: string) => new RegExp(`^${key}=["']?(.*?)["']?\\s*$`, 'm').exec(text)?.[1] ?? '';
	const family = `${field('ID')} ${field('ID_LIKE')}`.split(/\s+/);
	return {
		id: family.some(id => ['rhel', 'fedora', 'centos'].includes(id)) ? 'redhat' : 'linux',
		// Short enough for the sidebar: "Red Hat Enterprise Linux 9.4 (Plow)" becomes "RHEL 9.4"
		name: (field('PRETTY_NAME') || field('NAME') || 'Linux').replace(/\s*\([^)]*\)$/, '').replace('Red Hat Enterprise Linux', 'RHEL'),
	};
}

function detect(): { id: EnvironmentId; name: string } {
	if (process.platform === 'win32') {
		return { id: 'windows', name: /^Windows (Server )?\S+/.exec(os.version())?.[0] ?? 'Windows' };
	}
	if (process.platform === 'darwin') {
		return { id: 'macos', name: 'macOS' };
	}
	let release = '';
	try {
		release = fs.readFileSync('/etc/os-release', 'utf8');
	} catch {
		// Falls back to plain "Linux"
	}
	const found = parseOsRelease(release);
	const remote = vscode.env.remoteName;
	const where = remote === 'ssh-remote' ? ' over SSH' : remote === 'wsl' ? ' in WSL' : '';
	return { ...found, name: found.name + where };
}

let detected: ReturnType<typeof detect> | undefined;

export function readEnvironment(): EnvironmentView {
	detected ??= detect();
	const setting = vscode.workspace.getConfiguration('debugMenu').get('environment');
	const choice = isEnvironment(setting) ? setting : 'auto';
	return { choice, detected: detected.id, detectedName: detected.name, active: choice === 'auto' ? detected.id : choice };
}

export async function setEnvironment(choice: EnvironmentChoice): Promise<void> {
	await vscode.workspace.getConfiguration('debugMenu').update('environment', choice === 'auto' ? undefined : choice, vscode.ConfigurationTarget.Global);
}

/** The usual alias files that exist on this machine. */
export function commonAliasFiles(environment: EnvironmentId, home: string): string[] {
	return PROFILES[environment].aliasFiles.flatMap(name => {
		const full = path.join(home, name);
		try {
			return name.endsWith('/') ? fs.readdirSync(full).map(file => path.join(full, file)) : [full];
		} catch {
			return [];
		}
	}).filter(file => fs.statSync(file, { throwIfNoEntry: false })?.isFile());
}

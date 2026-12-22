import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { relativeInside } from './paths';
import { Area, ProjectView } from './shared';

export interface Project extends ProjectView {
	dir: string;
	file: string;
	/** package.json dependencies, or empty for .NET projects. */
	deps: Record<string, string>;
	scripts: Record<string, string>;
	/** Whether a .NET project can be started with `dotnet run`. */
	runnable: boolean;
}

const EXCLUDE = '**/{node_modules,bin,obj,dist,out,build,.next,.vscode-test}/**';
const FRONTEND_FILES = new Set(['.tsx', '.jsx', '.css', '.scss', '.sass', '.less', '.html', '.vue', '.svelte']);
const BACKEND_FILES = new Set(['.cs', '.csproj', '.sln', '.slnx', '.razor', '.cshtml', '.fs', '.vb', '.sql', '.props', '.targets']);

export async function findSolutions(): Promise<string[]> {
	const files = await vscode.workspace.findFiles('**/*.{sln,slnx}', EXCLUDE, 10);
	return files.map(f => f.fsPath).sort(byDepth);
}

export async function findProjects(): Promise<Project[]> {
	const files = await vscode.workspace.findFiles('**/{package.json,*.csproj}', EXCLUDE, 60);
	const projects = await Promise.all(files.map(f => f.fsPath).sort(byDepth).map(async file => {
		try {
			const text = (await fs.promises.readFile(file, 'utf8')).replace(/^\uFEFF/, '');
			return file.endsWith('.csproj') ? readCsproj(file, text) : readPackage(file, text);
		} catch {
			return undefined; // Unreadable or half-saved file
		}
	}));
	return projects.filter(p => p !== undefined);
}

const byDepth = (a: string, b: string) => a.split(path.sep).length - b.split(path.sep).length || a.localeCompare(b);

function readPackage(file: string, text: string): Project {
	const data = JSON.parse(text);
	const deps: Record<string, string> = { ...data.dependencies, ...data.devDependencies };
	const version = (name: string) => /\d+/.exec(deps[name] ?? '')?.[0];
	const label = (title: string, name: string) => deps[name] ? [[title, version(name)].filter(Boolean).join(' ')] : [];
	const isUi = ['react', 'vue', 'svelte', '@angular/core', 'vite'].some(d => deps[d]);
	const isServer = ['express', '@nestjs/core', 'fastify', 'koa'].some(d => deps[d]);
	const tech = [
		...label('Next.js', 'next'), ...label('React', 'react'), ...label('Vue', 'vue'), ...label('Angular', '@angular/core'),
		...label('Express', 'express'), ...label('NestJS', '@nestjs/core'), ...label('TypeScript', 'typescript'),
	];
	const dir = path.dirname(file);
	return {
		name: data.name || path.basename(dir), tech: tech.join(' · ') || 'Node.js', area: isServer && !isUi ? 'backend' : 'frontend',
		path: vscode.workspace.asRelativePath(file), dir, file, deps, scripts: data.scripts ?? {}, runnable: false,
	};
}

function readCsproj(file: string, text: string): Project {
	const target = /<TargetFrameworks?>([^<]+)</.exec(text)?.[1].split(';')[0];
	const web = /Sdk="Microsoft\.NET\.Sdk\.Web"/.test(text);
	const dotnet = target && /^net\d+\.\d+/.test(target) ? `.NET ${/\d+(\.[1-9]\d*)?/.exec(target)?.[0]}` : target ?? '.NET';
	return {
		name: path.basename(file, '.csproj'), tech: web ? `${dotnet} · ASP.NET Core` : dotnet, area: 'backend',
		path: vscode.workspace.asRelativePath(file), dir: path.dirname(file), file, deps: {}, scripts: {},
		runnable: web || /<OutputType>\s*(Win)?Exe\s*</i.test(text),
	};
}

/** The innermost project that contains a file. */
export function projectOf(file: string, projects: Project[]): Project | undefined {
	return projects
		.filter(p => relativeInside(p.dir, file) !== undefined)
		.sort((a, b) => b.dir.length - a.dir.length)[0];
}

export function areaOfFile(file: string, projects: Project[]): Area | undefined {
	const ext = path.extname(file).toLowerCase();
	if (FRONTEND_FILES.has(ext)) {
		return 'frontend';
	}
	if (BACKEND_FILES.has(ext)) {
		return 'backend';
	}
	return projectOf(file, projects)?.area ?? (/^\.[cm]?[jt]s$/.test(ext) ? 'frontend' : undefined);
}

/** Guesses the area from folder names, then from the tools a command uses. Undefined when unclear. */
export function guessArea(command: string, relativePath = ''): Area | undefined {
	const pick = (frontend: boolean, backend: boolean): Area | undefined =>
		frontend === backend ? undefined : frontend ? 'frontend' : 'backend';
	return pick(/(^|\/)(frontend|client|web|ui)\//i.test(relativePath), /(^|\/)(backend|server|api)\//i.test(relativePath))
		?? pick(
			/\b(npm|npx|yarn|pnpm|vite|webpack|next|eslint|tsc|jest|vitest|storybook|playwright|cypress)\b/.test(command),
			/\b(dotnet|nuget|msbuild|sqlcmd)\b/i.test(command),
		);
}

/** The package manager in use, judged by the closest lockfile. */
export function packageManager(dir: string, root: string): 'npm' | 'yarn' | 'pnpm' | 'bun' {
	for (let current = dir; ; current = path.dirname(current)) {
		const has = (name: string) => fs.existsSync(path.join(current, name));
		if (has('pnpm-lock.yaml')) { return 'pnpm'; }
		if (has('yarn.lock')) { return 'yarn'; }
		if (has('bun.lock') || has('bun.lockb')) { return 'bun'; }
		if (has('package-lock.json') || current === root || current === path.dirname(current)) { return 'npm'; }
	}
}

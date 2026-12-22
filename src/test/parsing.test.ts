import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { logStatement } from '../actions';
import { parseAliases, splitArgs, writeAlias } from '../aliases';
import { commonAliasFiles, parseOsRelease } from '../environment';
import { parseStatus } from '../git';
import { PathContext, resolvePath, shortLabel, toPortable } from '../paths';
import { normalizeAddress, parsePresets } from '../presets';
import { guessArea } from '../project';
import { isScript, shebang } from '../runner';
import { aliasLine, AliasSource, shellFamily } from '../terminals';

suite('Aliases', () => {
	const names = (text: string, shell: Parameters<typeof parseAliases>[1]) => parseAliases(text, shell).map(a => [a.name, a.detail]);

	test('Bash aliases and functions', () => {
		assert.deepStrictEqual(names([
			'# alias old=nope', 'alias gs="git status"', "alias say='echo it'\\''s fine' # note", 'alias ll=ls', 'alias ll=\'ls -la\'',
			'deploy() {', '  inner() { :; }', 'function build-all {', '_private() {',
		].join('\n'), 'bash'), [['gs', 'git status'], ['say', "echo it's fine"], ['ll', 'ls -la'], ['deploy', 'function'], ['build-all', 'function']]);
	});

	test('PowerShell aliases and functions', () => {
		assert.deepStrictEqual(names('Set-Alias k kubectl\r\nNew-Alias -Value docker -Name d\r\nfunction Reset-Db {\r\n}', 'powershell'),
			[['k', 'kubectl'], ['d', 'docker'], ['Reset-Db', 'function']]);
	});

	test('JSON aliases', () => {
		assert.deepStrictEqual(names('{"aliases": {"up": "docker compose up", "bad": 1}}', 'json'), [['up', 'docker compose up']]);
	});

	test('Adding and changing aliases keeps the rest of the file', () => {
		const bash = 'if true; then\r\n  alias gs="git status" # short\r\nfi\r\nalias multi=\'a\r\nb\'\r\n';
		const edited = writeAlias(bash, 'bash', 'st', "echo 'hi' $USER", 'gs');
		assert.strictEqual(edited.text, bash.replace('gs="git status"', "st='echo '\\''hi'\\'' $USER'"));
		assert.strictEqual(parseAliases(edited.text, 'bash')[0].detail, "echo 'hi' $USER");
		assert.strictEqual(writeAlias('alias a=b', 'bash', 'c', 'd').text, "alias a=b\nalias c='d'\n");
		assert.throws(() => writeAlias(bash, 'bash', 'multi', 'x', 'multi'), /can't be edited/);
		assert.throws(() => writeAlias(bash, 'bash', 'gs', 'x'), /already exists/);
		assert.throws(() => writeAlias(bash, 'bash', 'a b', 'x'), /name/);
		assert.throws(() => writeAlias(bash, 'bash', 'x;rm', 'x'), /name/);

		const ps = writeAlias('Set-Alias k kubectl\n', 'powershell', 'k', 'kubectl get pods', 'k').text;
		assert.strictEqual(ps, 'function k { kubectl get pods @args }\n');
		assert.strictEqual(writeAlias(ps, 'powershell', 'k', 'kubectl', 'k').text, 'Set-Alias -Name k -Value kubectl\n');
		assert.strictEqual(writeAlias('{\n  "a": "1",\n  "b": "2"\n}\n', 'json', 'c', '3', 'a').text, '{\n  "c": "3",\n  "b": "2"\n}\n');
	});

	test('Recognizes Linux distributions', () => {
		assert.deepStrictEqual(parseOsRelease('NAME="Red Hat Enterprise Linux"\nID="rhel"\nID_LIKE="fedora"\nPRETTY_NAME="Red Hat Enterprise Linux 9.4 (Plow)"\n'), { id: 'redhat', name: 'RHEL 9.4' });
		assert.strictEqual(parseOsRelease('ID="almalinux"\nID_LIKE="rhel centos fedora"\n').id, 'redhat');
		assert.deepStrictEqual(parseOsRelease('PRETTY_NAME="Ubuntu 24.04.1 LTS"\nID=ubuntu\nID_LIKE=debian\n'), { id: 'linux', name: 'Ubuntu 24.04.1 LTS' });
		assert.deepStrictEqual(parseOsRelease(''), { id: 'linux', name: 'Linux' });
	});

	test('Suggests the alias files of each environment', () => {
		const home = fs.mkdtempSync(path.join(os.tmpdir(), 'debug-menu-home-'));
		fs.mkdirSync(path.join(home, '.bashrc.d'));
		for (const file of ['.bashrc', '.zshrc', '.bashrc.d/work']) {
			fs.writeFileSync(path.join(home, file), '');
		}
		const names = (id: Parameters<typeof commonAliasFiles>[0]) => commonAliasFiles(id, home).map(f => path.relative(home, f).replace(/\\/g, '/'));
		assert.deepStrictEqual(names('redhat'), ['.bashrc.d/work', '.bashrc', '.zshrc']);
		assert.deepStrictEqual(names('macos'), ['.zshrc', '.bashrc']);
		assert.deepStrictEqual(names('windows'), ['.bashrc']);
		fs.rmSync(home, { recursive: true });
	});

	test('Scripts on Linux and Windows', () => {
		const extensions = new Set(['.sh', '.cmd']);
		assert.deepStrictEqual(shebang('#!/bin/bash -e -u\necho'), { program: '/bin/bash', args: ['-e -u'] });
		assert.deepStrictEqual(shebang('#! /usr/bin/env python3\r\n'), { program: '/usr/bin/env', args: ['python3'] });
		assert.strictEqual(shebang('echo #!/bin/sh'), undefined);
		assert.ok(isScript('deploy', '#!/usr/bin/env python3\n', extensions, false));
		assert.ok(!isScript('deploy', '#!/usr/bin/env python3\n', extensions, true));
		assert.ok(isScript('deploy', '#!/usr/bin/ksh\n', extensions, true));
		assert.ok(!isScript('README', 'Read me', extensions, false));
		assert.ok(!isScript('seed.cmd', '', extensions, false));
		assert.ok(isScript('seed.cmd', '', extensions, true));
	});

	test('Lines typed into the current terminal', () => {
		const alias: AliasSource = { file: 'C:\\my files\\a.sh', shell: 'bash', name: 'gs', detail: 'git status' };
		const line = (family: Parameters<typeof aliasLine>[2], loaded = false, args = '') => aliasLine(alias, args, family, loaded, 'L.sh', () => 'B.exe');
		assert.strictEqual(line('posix', false, "it's"), ". 'C:/my files/a.sh'; eval 'gs it'\\''s'");
		assert.strictEqual(line('posix', true, '-s'), 'gs -s');
		assert.strictEqual(line('powershell', true, '"a b"'), "& 'B.exe' -i 'L.sh' 'C:/my files/a.sh' 'gs' 'a b'");
		assert.strictEqual(line('cmd'), '"B.exe" -i "L.sh" "C:/my files/a.sh" "gs"');
		assert.strictEqual(shellFamily('C:\\Windows\\powershell.exe'), 'powershell');
		assert.strictEqual(shellFamily('python'), undefined);
	});

	test('Arguments keep quoted text together', () => {
		assert.deepStrictEqual(splitArgs(`a "b c" --x='d e' C:\\dir`), ['a', 'b c', '--x=d e', 'C:\\dir']);
	});
});

suite('Paths', () => {
	let root: string;
	let ctx: PathContext;
	const at = (...parts: string[]) => path.join(root, ...parts);

	suiteSetup(() => {
		root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'debug-menu-')));
		ctx = { home: at('home'), folders: [at('work', 'repo')] };
		for (const dir of ['home/bin', 'work/repo/tools/deploy', 'work/shared', 'work/repo/node_modules/pkg/only-here']) {
			fs.mkdirSync(at(dir), { recursive: true });
		}
		fs.writeFileSync(at('work/repo/tools/deploy/x.sh'), '');
	});
	suiteTeardown(() => fs.rmSync(root, { recursive: true }));

	test('Relative, home and workspace paths', () => {
		assert.strictEqual(resolvePath('tools', ctx), at('work/repo/tools'));
		assert.strictEqual(resolvePath('${workspaceFolder}/tools', ctx), at('work/repo/tools'));
		assert.strictEqual(resolvePath('~/bin', ctx), at('home/bin'));
		assert.strictEqual(resolvePath('missing', ctx), undefined);
	});

	test('"..." finds the same file wherever the repository lives', () => {
		const script = at('work/repo/tools/deploy/x.sh');
		for (const raw of ['~/.../.../x.sh', '~/.../repo/tools/deploy/x.sh', '.../deploy/x.sh', 'tools/.../x.sh']) {
			assert.strictEqual(resolvePath(raw, ctx), script, raw);
		}
		assert.strictEqual(resolvePath('~/.../shared', ctx), at('work/shared'));
		assert.strictEqual(resolvePath('~/.../other/.../x.sh', ctx), undefined);
		assert.strictEqual(resolvePath('~/.../only-here', ctx), undefined);
	});

	test('Paths from another machine match the same layout here', () => {
		assert.strictEqual(resolvePath('/Users/sam/code/repo/tools/deploy', ctx), at('work/repo/tools/deploy'));
		assert.strictEqual(resolvePath('Q:\\src\\renamed\\tools\\deploy\\x.sh', ctx), at('work/repo/tools/deploy/x.sh'));
		// One matching folder name is not enough evidence
		assert.strictEqual(resolvePath('/opt/elsewhere/tools', ctx), undefined);
	});

	test('Portable and short forms', () => {
		assert.strictEqual(toPortable(at('work/repo/tools'), ctx), '${workspaceFolder}/tools');
		assert.strictEqual(toPortable(at('home/bin'), ctx), '~/bin');
		assert.strictEqual(shortLabel(at('work/repo/tools'), ctx), './tools');
		assert.strictEqual(shortLabel(at('work/repo/tools/deploy/x.sh'), ctx), '…/deploy/x.sh');
	});
});

suite('Presets, git and guesses', () => {
	test('Invalid preset entries are reported and the rest is kept', () => {
		const { presets, problems } = parsePresets(JSON.stringify({
			aliasFiles: ['a.sh', 5], servers: [{ name: 'API', url: 5000 }, { name: 'Bad', url: 'tcp://nope' }], confirmBeforeRun: 'yes', scriptCwd: 'script',
		}));
		assert.deepStrictEqual(presets.aliasFiles, ['a.sh']);
		assert.deepStrictEqual(presets.servers.map(s => s.url), ['http://localhost:5000']);
		assert.deepStrictEqual(presets.scalars, { scriptCwd: 'script' });
		assert.strictEqual(problems.length, 3);
		assert.strictEqual(parsePresets('{').problems.length, 1);
	});

	test('Server addresses', () => {
		assert.strictEqual(normalizeAddress('localhost:3000/health'), 'http://localhost:3000/health');
		assert.strictEqual(normalizeAddress('tcp://localhost:5432'), 'tcp://localhost:5432');
		assert.strictEqual(normalizeAddress('file:///etc/passwd'), undefined);
	});

	test('Git status', () => {
		const branch = parseStatus([
			'# branch.oid 0123456789', '# branch.head main', '# branch.upstream origin/main', '# branch.ab +2 -1',
			'1 M. N... 1 1 1 a b f1', '1 MM N... 1 1 1 a b f2', '2 R. N... 1 1 1 a b R100 f3\tf4', 'u UU N... 1 1 1 1 a b c f5', '? f6',
		].join('\n'));
		assert.deepStrictEqual(branch, { name: 'main', detached: false, upstream: 'origin/main', ahead: 2, behind: 1, staged: 3, changed: 1, untracked: 1, conflicts: 1 });
		assert.strictEqual(parseStatus('# branch.oid 0123456789\n# branch.head (detached)').name, '0123456');
	});

	test('Area guesses and log statements', () => {
		assert.strictEqual(guessArea('dotnet test'), 'backend');
		assert.strictEqual(guessArea('npm run dev'), 'frontend');
		assert.strictEqual(guessArea('npm run dev && dotnet run'), undefined);
		assert.strictEqual(guessArea('npm run dev', 'api/start.sh'), 'backend');
		assert.strictEqual(logStatement('a.tsx', 'x["y"]'), 'console.log("x[\\"y\\"]:", x["y"]);');
		assert.strictEqual(logStatement('a.cs', 'x'), 'Console.WriteLine("x: " + (x));');
	});
});

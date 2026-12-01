import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, mkdirSync, existsSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { run } from '../../scripts/installer/system.mjs';
import { migrateLegacyEngine } from '../../scripts/installer/legacy.mjs';

const canonical = 'https://github.com/danutmitrut/cortextos.git';
const upstream = 'https://github.com/grandamenium/cortextos.git';
const personal = 'https://github.com/cursant/cortextos.git';
// The npm cmd-shim that `npm link` writes on Windows (checked byte for byte by engine.mjs).
const WINDOWS_SHIM = ['@ECHO off', 'GOTO start', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b', ':start', 'SETLOCAL', 'CALL :find_dp0', '', 'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ') ELSE (', '  SET "_prog=node"', '  SET PATHEXT=%PATHEXT:;.JS;=;%', ')', '', 'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\cortextos\\dist\\cli.js" %*', ''].join('\r\n');

/**
 * An edition 1 engine as reported: cloned from grandamenium, a personal fork remote,
 * HEAD on fix/agent-liveness-watchdog with an unpublished commit, and the config left
 * by the old pre-push hook (core.bare=true, fsmonitor and filter.evil fixtures).
 */
function editionOne(t, { ownCommit = true, failBuild = false, platform = 'darwin', daemon = true, failResume = false } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'nova-editia1-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const source = join(directory, 'source'), root = join(directory, 'home', 'cortextos'), state = join(directory, 'home', '.cortextos', 'default');
  const o = { cwd: directory, env: process.env, timeoutMs: 10000 };
  const sg = args => run('git', ['-C', source, ...args], o);
  run('git', ['init', '-b', 'main', source], o);
  sg(['config', 'user.name', 'Fixture']); sg(['config', 'user.email', 'fixture@example.invalid']);
  for (const [name, data] of Object.entries({ 'package.json': JSON.stringify({ name: 'cortextos' }), 'package-lock.json': '{}', '.gitignore': 'dist/\nnode_modules/\norgs/\n', 'src.txt': 'old\n', 'ecosystem.config.js': '// tracked portable config\n' })) writeFileSync(join(source, name), data);
  sg(['add', '.']); sg(['commit', '-m', 'upstream base']);
  const base = sg(['rev-parse', 'HEAD']).stdout.trim();
  writeFileSync(join(source, 'src.txt'), 'release\n');
  sg(['commit', '-am', 'release']);
  const releaseSha = sg(['rev-parse', 'HEAD']).stdout.trim();
  run('git', ['clone', '-q', source, root], o);
  const g = args => run('git', ['-C', root, ...args], o);
  g(['remote', 'rename', 'origin', 'upstream']);
  g(['remote', 'set-url', 'upstream', upstream]);
  g(['remote', 'add', 'origin', personal]);
  g(['checkout', '-q', '-b', 'fix/agent-liveness-watchdog', base]);
  g(['config', 'user.name', 'Lifecycle Test']); g(['config', 'user.email', 'test@example.invalid']);
  if (ownCommit) {
    writeFileSync(join(root, 'watchdog.txt'), 'liveness\n');
    g(['add', 'watchdog.txt']); g(['commit', '-q', '-m', 'fix(daemon): per-agent liveness watchdog']);
  }
  const oldHead = g(['rev-parse', 'HEAD']).stdout.trim();
  // Agents and state the migration must not touch.
  mkdirSync(join(root, 'orgs', 'firma', 'agents', 'boss', 'memory'), { recursive: true });
  writeFileSync(join(root, 'orgs', 'firma', 'agents', 'boss', '.env'), 'BOT_TOKEN=fixture\n');
  writeFileSync(join(root, 'orgs', 'firma', 'agents', 'boss', 'memory', 'MEMORY.md'), 'amintire\n');
  mkdirSync(join(state, 'config'), { recursive: true });
  writeFileSync(join(state, '.env'), 'CTX_INSTANCE_ID=default\n');
  writeFileSync(join(state, 'config', 'enabled-agents.json'), '{"boss":{}}\n');
  g(['config', 'core.fsmonitor', '.git/malicious-fsmonitor']);
  g(['config', 'filter.evil.clean', '/tmp/fixture-filter']);
  g(['config', 'core.bare', 'true']);
  const calls = [];
  let linked = null;
  // Windows: npm link leaves a cmd-shim in the global prefix and a link to the engine.
  const prefix = join(directory, 'npm-prefix');
  const shim = join(prefix, 'cortextos.cmd');
  const pauses = [];
  const adapters = {
    platform,
    findTool: () => linked,
    resolveNodeTool: () => ({ node: process.execPath, script: 'controlled-npm' }),
    inspectRuntime: async () => { calls.push('inspect'); return { selected: daemon ? { id: 0, name: 'cortextos-daemon' } : null }; },
    restartDaemon: async () => { calls.push('restart'); return { pid: 1 }; },
    // Stand-in for pm2.pauseForBuild: records the consent it got and the restart.
    pauseForBuild: async options => {
      pauses.push(options.allowBuildPause);
      if (platform !== 'win32' || !daemon) return null;
      calls.push('pause');
      return async () => { calls.push('resume'); if (failResume) throw new Error('pm2 restart failed'); return { pid: 2 }; };
    },
    now: () => Date.parse('2026-12-01T10:00:00Z'),
    run(command, args, options) {
      if (command === 'git') return run(command, ['-c', `url.${source}.insteadOf=${canonical}`, ...args], options);
      assert.equal(args[0], 'controlled-npm');
      calls.push('npm ' + args[1]);
      if (failBuild && args[1] === 'ci') throw new Error('npm ci failed');
      if (args[1] === 'run') {
        mkdirSync(join(root, 'dist'), { recursive: true });
        writeFileSync(join(root, 'dist', 'daemon.js'), '// daemon\n');
        writeFileSync(join(root, 'dist', 'cli.js'), '// cli\n');
      } else if (args[1] === 'link') {
        if (platform === 'win32') {
          mkdirSync(join(prefix, 'node_modules'), { recursive: true });
          symlinkSync(root, join(prefix, 'node_modules', 'cortextos'));
          writeFileSync(shim, WINDOWS_SHIM);
          linked = shim;
        } else linked = join(root, 'dist', 'cli.js');
      }
      return { stdout: '', stderr: '' };
    },
  };
  const release = { schema: 1, repo: canonical, ref: 'refs/heads/main', sha: releaseSha };
  const migrate = (extra = {}, override = {}) => migrateLegacyEngine({ root, stateRoot: state, release, env: { ...process.env, CTX_ROOT: '', CTX_INSTANCE_ID: '' }, backupRoot: join(directory, 'backup'), ...extra }, { ...adapters, ...override });
  const config = () => readFileSync(join(root, '.git', 'config'), 'utf8');
  const head = () => run('git', ['--git-dir=' + join(root, '.git'), 'rev-parse', 'HEAD'], o).stdout.trim();
  return { directory, root, state, source, releaseSha, oldHead, calls, pauses, migrate, config, head, g, backup: join(directory, 'backup') };
}

test('edition 1: inspection without --da changes nothing', async t => {
  const f = editionOne(t);
  const before = f.config();
  const result = await f.migrate();
  assert.equal(result.migrated, false);
  assert.equal(result.branch, 'fix/agent-liveness-watchdog');
  assert.deepEqual(result.repairs.map(r => r.kind), ['bare', 'fsmonitor', 'filter']);
  assert.deepEqual(result.remoteToAdd, { name: 'nova', url: canonical });
  assert.equal(result.localCommits.length, 1);
  assert.equal(f.config(), before);
  assert.equal(f.head(), f.oldHead);
  assert.equal(existsSync(f.backup), false);
  assert.ok(!f.calls.some(c => c.startsWith('npm') || c === 'restart'));
});

test('edition 1: own commits stop the migration before any change', async t => {
  const f = editionOne(t);
  const before = f.config();
  await assert.rejects(f.migrate({ approved: true }), e => e.code === 'LOCAL_COMMITS' && /liveness watchdog/.test(e.details[0]));
  assert.equal(f.config(), before);
  assert.equal(f.head(), f.oldHead);
  assert.equal(existsSync(f.backup), false);
  assert.ok(!f.calls.some(c => c.startsWith('npm') || c === 'restart'));
});

test('edition 1: --pastreaza-commituri migrates, builds, restarts and keeps everything of the student', async t => {
  const f = editionOne(t);
  const result = await f.migrate({ approved: true, keepCommits: true });
  assert.equal(result.migrated, true);
  assert.equal(result.newHead, f.releaseSha);
  assert.equal(result.receipt.sha, f.releaseSha);
  assert.equal(result.daemonRestarted, true);
  assert.deepEqual(f.calls.filter(c => c !== 'inspect'), ['npm ci', 'npm run', 'npm link', 'restart']);
  // macOS/Linux: the build never stops the daemon; it is restarted once, afterwards.
  assert.deepEqual(f.pauses, []);
  const config = f.config();
  assert.match(config, /bare = false/);
  assert.doesNotMatch(config, /fsmonitor|filter "evil"/);
  assert.match(config, /\[remote "nova"\]\s+url = https:\/\/github.com\/danutmitrut\/cortextos.git/);
  assert.match(config, /\[remote "upstream"\]\s+url = https:\/\/github.com\/grandamenium/);
  assert.match(config, /\[remote "origin"\]\s+url = https:\/\/github.com\/cursant/);
  // The student's branch and commit are intact, and the bundle holds them too.
  assert.equal(f.g(['rev-parse', 'fix/agent-liveness-watchdog']).stdout.trim(), f.oldHead);
  f.g(['bundle', 'verify', join(f.backup, 'cortextos.bundle')]);
  assert.match(f.g(['bundle', 'list-heads', join(f.backup, 'cortextos.bundle')]).stdout, new RegExp(f.oldHead + ' refs/heads/fix/agent-liveness-watchdog'));
  assert.match(readFileSync(join(f.backup, 'STARE-INAINTE.txt'), 'utf8'), /fix\/agent-liveness-watchdog/);
  assert.match(readFileSync(join(f.backup, 'git-config'), 'utf8'), /bare = true/);
  // Agents, memory and state untouched.
  assert.equal(readFileSync(join(f.root, 'orgs/firma/agents/boss/.env'), 'utf8'), 'BOT_TOKEN=fixture\n');
  assert.equal(readFileSync(join(f.root, 'orgs/firma/agents/boss/memory/MEMORY.md'), 'utf8'), 'amintire\n');
  assert.equal(readFileSync(join(f.state, '.env'), 'utf8'), 'CTX_INSTANCE_ID=default\n');
  assert.equal(readFileSync(join(f.state, 'config/enabled-agents.json'), 'utf8'), '{"boss":{}}\n');
  assert.equal(readFileSync(join(f.root, 'src.txt'), 'utf8'), 'release\n');
});

test('edition 1 without own commits migrates with --da alone', async t => {
  const f = editionOne(t, { ownCommit: false });
  const result = await f.migrate({ approved: true });
  assert.equal(result.newHead, f.releaseSha);
  assert.deepEqual(result.ownCommits, []);
});

test('edition 1: uncommitted or untracked work stops before any change', async t => {
  for (const change of ['modified', 'untracked']) {
    const f = editionOne(t, { ownCommit: false });
    if (change === 'modified') writeFileSync(join(f.root, 'src.txt'), 'local edit\n');
    else writeFileSync(join(f.root, 'notite.txt'), 'local\n');
    const before = f.config();
    await assert.rejects(f.migrate({ approved: true, keepCommits: true }), e => e.code === 'DIRTY_WORKTREE' && e.details.length === 1);
    assert.equal(f.config(), before);
    assert.equal(f.head(), f.oldHead);
    assert.equal(existsSync(f.backup), false);
  }
});

test('edition 1: an unknown fsmonitor command is never removed silently', async t => {
  const f = editionOne(t, { ownCommit: false });
  f.g(['--git-dir=' + join(f.root, '.git'), 'config', 'core.fsmonitor', '/usr/local/bin/watchman-hook']);
  await assert.rejects(f.migrate({ approved: true }), e => e.code === 'UNKNOWN_GIT_CONFIG');
  assert.equal(f.head(), f.oldHead);
});

test('edition 1: a remote named nova with another address stops the migration', async t => {
  const f = editionOne(t, { ownCommit: false });
  f.g(['--git-dir=' + join(f.root, '.git'), 'remote', 'add', 'nova', 'https://github.com/altcineva/cortextos.git']);
  await assert.rejects(f.migrate({ approved: true }), e => e.code === 'REMOTE_NAME_TAKEN');
  assert.equal(f.head(), f.oldHead);
});

test('edition 1: a failed build is reported without restarting the daemon', async t => {
  const f = editionOne(t, { ownCommit: false, failBuild: true });
  await assert.rejects(f.migrate({ approved: true }), e => e.code === 'BUILD_FAILED' && e.stage === 'build' && e.backup === f.backup);
  assert.ok(existsSync(join(f.backup, 'cortextos.bundle')));
  assert.equal(f.calls.includes('restart'), false);
});

test('edition 1: ecosystem.config.js rewritten by cortextos ecosystem is backed up and restored', async t => {
  const f = editionOne(t, { ownCommit: false });
  const generated = '// AUTO-GENERATED by `cortextos ecosystem`. Do NOT edit by hand.\nmodule.exports = {};\n';
  writeFileSync(join(f.root, 'ecosystem.config.js'), generated);
  const dry = await f.migrate();
  assert.equal(dry.generatedEcosystem, true);
  assert.equal(readFileSync(join(f.root, 'ecosystem.config.js'), 'utf8'), generated);
  const result = await f.migrate({ approved: true });
  assert.equal(result.newHead, f.releaseSha);
  assert.equal(readFileSync(join(f.backup, 'ecosystem.config.js'), 'utf8'), generated);
  assert.equal(readFileSync(join(f.root, 'ecosystem.config.js'), 'utf8'), '// tracked portable config\n');
});

test('edition 1: a hand edit of ecosystem.config.js still stops the migration', async t => {
  const f = editionOne(t, { ownCommit: false });
  writeFileSync(join(f.root, 'ecosystem.config.js'), '// my own settings\n');
  await assert.rejects(f.migrate({ approved: true }), e => e.code === 'DIRTY_WORKTREE' && e.details[0] === 'ecosystem.config.js');
  assert.equal(readFileSync(join(f.root, 'ecosystem.config.js'), 'utf8'), '// my own settings\n');
  assert.equal(existsSync(f.backup), false);
});

test('migration refuses platforms other than macOS, Linux and Windows', async t => {
  await assert.rejects(migrateLegacyEngine({ release: { schema: 1, repo: canonical, ref: 'refs/heads/main', sha: 'a'.repeat(40) } }, { platform: 'freebsd' }), e => e.code === 'MIGRATION_UNSUPPORTED_PLATFORM');
});

test('Windows edition 1: inspection without --da changes nothing and never stops the daemon', async t => {
  const f = editionOne(t, { platform: 'win32' });
  const before = f.config();
  const result = await f.migrate();
  assert.equal(result.migrated, false);
  assert.deepEqual(result.daemon, { id: 0, name: 'cortextos-daemon' });
  assert.equal(f.config(), before);
  assert.equal(f.head(), f.oldHead);
  assert.equal(existsSync(f.backup), false);
  assert.deepEqual(f.calls.filter(c => c !== 'inspect'), []);
});

test('Windows edition 1: own commits stop before the daemon is touched', async t => {
  const f = editionOne(t, { platform: 'win32' });
  await assert.rejects(f.migrate({ approved: true }), e => e.code === 'LOCAL_COMMITS');
  assert.equal(f.head(), f.oldHead);
  assert.equal(existsSync(f.backup), false);
  assert.deepEqual(f.calls.filter(c => c !== 'inspect'), []);
});

test('Windows edition 1: --da stops the daemon only for the build and restarts it once', async t => {
  const f = editionOne(t, { platform: 'win32' });
  const generated = '// AUTO-GENERATED by `cortextos ecosystem`. Do NOT edit by hand.\r\nmodule.exports = {};\r\n';
  writeFileSync(join(f.root, 'ecosystem.config.js'), generated);
  const result = await f.migrate({ approved: true, keepCommits: true });
  assert.equal(result.migrated, true);
  assert.equal(result.newHead, f.releaseSha);
  assert.equal(result.receipt.sha, f.releaseSha);
  assert.equal(result.daemonRestarted, true);
  // --da is the consent for the pause; prepareEngine restarts it, restartDaemon is not used.
  assert.deepEqual(f.pauses, [true]);
  assert.deepEqual(f.calls.filter(c => c !== 'inspect'), ['pause', 'npm ci', 'npm run', 'npm link', 'resume']);
  assert.equal(readFileSync(join(f.backup, 'ecosystem.config.js'), 'utf8'), generated);
  assert.equal(readFileSync(join(f.root, 'ecosystem.config.js'), 'utf8'), '// tracked portable config\n');
  assert.equal(f.g(['rev-parse', 'fix/agent-liveness-watchdog']).stdout.trim(), f.oldHead);
  assert.match(f.config(), /\[remote "nova"\]/);
  assert.equal(readFileSync(join(f.root, 'orgs/firma/agents/boss/.env'), 'utf8'), 'BOT_TOKEN=fixture\n');
  assert.equal(readFileSync(join(f.state, '.env'), 'utf8'), 'CTX_INSTANCE_ID=default\n');
});

test('Windows edition 1: a failed build still brings the stopped daemon back', async t => {
  const f = editionOne(t, { platform: 'win32', ownCommit: false, failBuild: true });
  await assert.rejects(f.migrate({ approved: true }), e => e.code === 'BUILD_FAILED' && e.stage === 'build' && e.daemonPaused === true && e.daemonResumed === true && e.backup === f.backup);
  assert.deepEqual(f.calls.filter(c => c !== 'inspect'), ['pause', 'npm ci', 'resume']);
  assert.ok(existsSync(join(f.backup, 'cortextos.bundle')));
});

test('Windows edition 1: a daemon that does not come back is reported, not hidden', async t => {
  const f = editionOne(t, { platform: 'win32', ownCommit: false, failResume: true });
  await assert.rejects(f.migrate({ approved: true }), e => e.code === 'DAEMON_RESTART_FAILED' && e.stage === 'build' && e.daemonPaused === true && e.daemonResumed === false);
  assert.equal(f.head(), f.releaseSha);
  assert.equal(f.calls.includes('restart'), false);
});

test('Windows edition 1: without a running daemon nothing is stopped or restarted', async t => {
  const f = editionOne(t, { platform: 'win32', ownCommit: false, daemon: false });
  const result = await f.migrate({ approved: true });
  assert.equal(result.newHead, f.releaseSha);
  assert.equal(result.daemonRestarted, false);
  assert.deepEqual(f.calls.filter(c => c !== 'inspect'), ['npm ci', 'npm run', 'npm link']);
});

test('Windows edition 1: --da refuses to build when the pause step is missing', async t => {
  const f = editionOne(t, { platform: 'win32', ownCommit: false });
  const before = f.config();
  await assert.rejects(f.migrate({ approved: true }, { pauseForBuild: undefined }), e => e.code === 'RUNTIME_RESTART_REQUIRED');
  assert.equal(f.config(), before);
  assert.equal(f.head(), f.oldHead);
  assert.equal(existsSync(f.backup), false);
});

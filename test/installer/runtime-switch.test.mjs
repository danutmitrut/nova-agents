import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const switchScript = join(repo, 'scripts', 'nova-runtime-switch.sh');
const doctorScript = join(repo, 'scripts', 'nova-doctor.sh');

// .env exactly as the orchestrator onboarding (Step 26, Telegram) wrote it before the fix.
const LEGACY_TELEGRAM_ENV = 'BOT_TOKEN=123456:fixture\nCHAT_ID=42\nALLOWED_USER=42\n';

function fixture(t, envText) {
  const dir = mkdtempSync(join(tmpdir(), 'nova-switch-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = join(dir, 'home');
  const engine = join(dir, 'cortextos');
  const agentDir = join(engine, 'orgs', 'o', 'agents', 'analyst');
  const bin = join(dir, 'bin');
  for (const p of [join(home, '.codex'), agentDir, bin]) mkdirSync(p, { recursive: true });
  writeFileSync(join(home, '.codex', 'auth.json'), '{}');
  writeFileSync(join(agentDir, 'config.json'), JSON.stringify({ agent_name: 'analyst', runtime: 'claude-code' }));
  writeFileSync(join(agentDir, '.env'), envText);
  const calls = join(dir, 'calls');
  for (const tool of ['codex', 'claude', 'cortextos']) {
    writeFileSync(join(bin, tool), `#!/bin/sh\necho "${tool} $*" >> "${calls}"\n`);
    chmodSync(join(bin, tool), 0o755);
  }
  const env = {
    PATH: [bin, dirname(process.execPath), '/usr/bin', '/bin'].join(':'),
    HOME: home, CORTEXTOS_HOME: engine, CTX_ROOT: join(dir, 'state'), TMPDIR: dir,
  };
  const run = (script, args) => spawnSync('bash', [script, ...args], { env, encoding: 'utf8' });
  return { agentDir, envFile: join(agentDir, '.env'), run };
}

describe('runtime switch and doctor on agents without NOVA_CONTROL_CHANNEL', { skip: process.platform === 'win32' ? 'Bash scripts; run through Git Bash on the Windows laptop.' : false }, () => {
  test('dry-run to Codex infers telegram from BOT_TOKEN and changes nothing', t => {
    const f = fixture(t, LEGACY_TELEGRAM_ENV);
    const r = f.run(switchScript, ['--org', 'o', '--agent', 'analyst', '--to', 'codex', '--dry-run']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.doesNotMatch(r.stderr, /Missing or unknown NOVA_CONTROL_CHANNEL/);
    assert.match(r.stderr, /inferred 'telegram'/);
    assert.match(r.stdout, /Dry run complete\./);
    assert.equal(readFileSync(f.envFile, 'utf8'), LEGACY_TELEGRAM_ENV);
  });

  test('real switch writes the inferred channel and runtime on their own lines, keeping credentials', t => {
    const noNewline = LEGACY_TELEGRAM_ENV.trimEnd();
    const f = fixture(t, noNewline);
    const r = f.run(switchScript, ['--org', 'o', '--agent', 'analyst', '--to', 'codex', '--yes']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const lines = readFileSync(f.envFile, 'utf8').trimEnd().split('\n');
    assert.deepEqual(lines, ['BOT_TOKEN=123456:fixture', 'CHAT_ID=42', 'ALLOWED_USER=42', 'NOVA_AGENT_RUNTIME=codex', 'NOVA_CONTROL_CHANNEL=telegram']);
    // Back to Claude: the now explicit channel is kept, the runtime label is replaced in place.
    const back = f.run(switchScript, ['--org', 'o', '--agent', 'analyst', '--to', 'claude', '--yes']);
    assert.equal(back.status, 0, back.stdout + back.stderr);
    assert.doesNotMatch(back.stderr, /inferred/);
    assert.deepEqual(readFileSync(f.envFile, 'utf8').trimEnd().split('\n'), ['BOT_TOKEN=123456:fixture', 'CHAT_ID=42', 'ALLOWED_USER=42', 'NOVA_AGENT_RUNTIME=claude', 'NOVA_CONTROL_CHANNEL=telegram']);
  });

  test('inferred telegram still requires the Telegram credentials', t => {
    const f = fixture(t, 'BOT_TOKEN=\nCHAT_ID=42\nALLOWED_USER=42\n');
    const r = f.run(switchScript, ['--org', 'o', '--agent', 'analyst', '--to', 'codex', '--dry-run']);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /Missing required BOT_TOKEN/);
  });

  for (const [name, envText] of [
    ['neither credential', 'CHAT_ID=42\n'],
    ['both Telegram and Slack credentials', 'BOT_TOKEN=1:x\nSLACK_BOT_TOKEN=xoxb-x\n'],
  ]) {
    test(`${name}: channel stays unknown and the switch refuses`, t => {
      const f = fixture(t, envText);
      const r = f.run(switchScript, ['--org', 'o', '--agent', 'analyst', '--to', 'codex', '--dry-run']);
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, /Missing or unknown NOVA_CONTROL_CHANNEL/);
    });
  }

  test('an explicit NOVA_CONTROL_CHANNEL wins over the inference', t => {
    const f = fixture(t, 'NOVA_CONTROL_CHANNEL=slack\nBOT_TOKEN=1:x\n');
    const r = f.run(switchScript, ['--org', 'o', '--agent', 'analyst', '--to', 'codex', '--dry-run']);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /Missing required SLACK_BOT_TOKEN/);
  });

  test('doctor reports the inferred channel instead of a missing one', t => {
    const f = fixture(t, LEGACY_TELEGRAM_ENV);
    const r = f.run(doctorScript, ['--org', 'o', '--agent', 'analyst']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /channel: telegram \(inferred; NOVA_CONTROL_CHANNEL not set in \.env\)/);
    assert.match(r.stdout, /telegram BOT_TOKEN: /);
    assert.doesNotMatch(r.stdout, /NOVA_CONTROL_CHANNEL is missing or unknown/);
  });

  test('orchestrator onboarding writes channel and runtime into the Analyst .env', () => {
    const onboarding = readFileSync(join(repo, 'templates', 'nova-cortex-orchestrator', 'ONBOARDING.md'), 'utf8');
    const telegram = onboarding.slice(onboarding.indexOf('### Step 26:'), onboarding.indexOf('### Step 26b:'));
    assert.match(telegram, /^NOVA_CONTROL_CHANNEL=telegram$/m);
    assert.match(telegram, /^NOVA_AGENT_RUNTIME=claude$/m);
    const slack = onboarding.slice(onboarding.indexOf('### Slack mode shortcut'), onboarding.indexOf('### Step 24:'));
    assert.match(slack, /NOVA_CONTROL_CHANNEL=slack/);
    assert.match(slack, /NOVA_AGENT_RUNTIME=claude/);
  });
});

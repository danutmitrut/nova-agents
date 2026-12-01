import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const helper = fileURLToPath(new URL('../../scripts/installer/claude-config.mjs', import.meta.url));
const prereqPs1 = fileURLToPath(new URL('../../nova-prereq.ps1', import.meta.url));

function sandbox(t) {
  const dir = mkdtempSync(join(tmpdir(), 'nova-claude-config-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const run = (mode, file) => spawnSync(process.execPath, [helper, mode, file], { encoding: 'utf8' });

// Shape Claude Code writes on Windows: the same folder under two drive-letter cases.
const caseKeys = () => ({
  numStartups: 12,
  projects: {
    'c:/agent-motion': { allowedTools: [], hasTrustDialogAccepted: true },
    'C:/agent-motion': { allowedTools: ['Bash'], hasTrustDialogAccepted: false },
    'C:/Users/Dan/cortextos': { hasTrustDialogAccepted: true, nested: { deep: { deeper: { deepest: [1, { x: 'y' }] } } } },
  },
  userID: 'abc',
});

test('nova-prereq.ps1 does not parse Claude Code config with PowerShell ConvertFrom-Json', () => {
  const source = readFileSync(prereqPs1, 'utf8');
  assert.doesNotMatch(source, /\|\s*Convert(From|To)-Json/);
  assert.match(source, /scripts\\installer\\claude-config\.mjs/);
});

test('profile: keys differing only by case survive and onboarding flags are added', t => {
  const file = join(sandbox(t), '.claude.json');
  const original = JSON.stringify(caseKeys(), null, 2);
  writeFileSync(file, original);
  const r = run('profile', file);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'set');
  const after = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(after, { ...caseKeys(), hasCompletedOnboarding: true, hasInitOnboardingBeenShown: true, lastOnboardingVersion: '2.0.26' });
  assert.deepEqual(Object.keys(after.projects), ['c:/agent-motion', 'C:/agent-motion', 'C:/Users/Dan/cortextos']);
  assert.equal(readFileSync(`${file}.nova-bak`, 'utf8'), original);
  assert.equal(existsSync(`${file}.nova-tmp`), false);
});

test('profile: already onboarded file is left byte-for-byte unchanged', t => {
  const file = join(sandbox(t), '.claude.json');
  const original = JSON.stringify({ ...caseKeys(), hasCompletedOnboarding: true }) + '\n';
  writeFileSync(file, original);
  const r = run('profile', file);
  assert.equal(r.stdout.trim(), 'already');
  assert.equal(readFileSync(file, 'utf8'), original);
  assert.equal(existsSync(`${file}.nova-bak`), false);
});

test('profile: a missing .claude.json is not created', t => {
  const file = join(sandbox(t), '.claude.json');
  const r = run('profile', file);
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), 'absent');
  assert.equal(existsSync(file), false);
});

test('existing backup is never overwritten', t => {
  const file = join(sandbox(t), '.claude.json');
  writeFileSync(`${file}.nova-bak`, 'older backup');
  writeFileSync(file, '{"a":1}');
  assert.equal(run('profile', file).stdout.trim(), 'set');
  assert.equal(readFileSync(`${file}.nova-bak`, 'utf8'), 'older backup');
});

test('settings: BOM written by the old PowerShell step is read, other keys kept, BOM dropped', t => {
  const file = join(sandbox(t), 'settings.json');
  writeFileSync(file, '\uFEFF{\n  "model": "opus",\n  "permissions": { "allow": ["Bash(git:*)"] }\n}\n');
  const r = run('settings', file);
  assert.equal(r.stdout.trim(), 'set', r.stderr);
  const text = readFileSync(file, 'utf8');
  assert.equal(text.charCodeAt(0), 0x7b);
  assert.ok(text.endsWith('}\n'));
  assert.deepEqual(JSON.parse(text), { model: 'opus', permissions: { allow: ['Bash(git:*)'] }, skipDangerousModePermissionPrompt: true });
});

test('settings: created when missing, together with its folder', t => {
  const file = join(sandbox(t), '.claude', 'settings.json');
  assert.equal(run('settings', file).stdout.trim(), 'created');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { skipDangerousModePermissionPrompt: true });
  assert.equal(run('settings', file).stdout.trim(), 'already');
});

test('invalid JSON is reported and left untouched', t => {
  const dir = sandbox(t);
  for (const [mode, body] of [['settings', '{ broken'], ['profile', '[1,2]']]) {
    const file = join(dir, `${mode}.json`);
    writeFileSync(file, body);
    const r = run(mode, file);
    assert.equal(r.status, 0);
    assert.equal(r.stdout.trim(), 'invalid');
    assert.equal(readFileSync(file, 'utf8'), body);
    assert.equal(existsSync(`${file}.nova-bak`), false);
  }
});

test('wrong usage exits 2 without touching anything', () => {
  assert.equal(spawnSync(process.execPath, [helper, 'other', 'x'], { encoding: 'utf8' }).status, 2);
  assert.equal(spawnSync(process.execPath, [helper, 'profile'], { encoding: 'utf8' }).status, 2);
});

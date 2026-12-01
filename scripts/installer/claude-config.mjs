// Claude Code config flags for nova-prereq.ps1, edited in Node, not in PowerShell.
// Windows PowerShell 5.1 ConvertFrom-Json rejects keys that differ only by case
// (Claude Code writes ~/.claude.json projects as both "c:/x" and "C:/x"), and a
// PowerShell round trip would drop one of them. JSON.parse keeps every key.
//
//   node claude-config.mjs settings <~/.claude/settings.json>
//   node claude-config.mjs profile  <~/.claude.json>
//
// Prints one word: created | set | already | absent | invalid. Exit 0 for all of
// them; exit 2 only for wrong usage or a failed write.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, copyFileSync } from 'node:fs';
import { dirname } from 'node:path';

const SETTINGS_FLAGS = { skipDangerousModePermissionPrompt: true };
const PROFILE_FLAGS = { hasCompletedOnboarding: true, hasInitOnboardingBeenShown: true, lastOnboardingVersion: '2.0.26' };

function readJsonObject(file) {
  const text = readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const value = JSON.parse(text);
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('not a JSON object');
  return { value, trailingNewline: text.endsWith('\n') };
}

function writeJsonAtomic(file, value, trailingNewline) {
  const tmp = `${file}.nova-tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + (trailingNewline ? '\n' : ''), 'utf8');
  renameSync(tmp, file);
}

// mode: 'settings' creates the file when missing; 'profile' leaves a missing file alone.
function ensureClaudeFlags(mode, file) {
  const flags = mode === 'settings' ? SETTINGS_FLAGS : PROFILE_FLAGS;
  const marker = mode === 'settings' ? 'skipDangerousModePermissionPrompt' : 'hasCompletedOnboarding';
  if (!existsSync(file)) {
    if (mode !== 'settings') return 'absent';
    mkdirSync(dirname(file), { recursive: true });
    writeJsonAtomic(file, { ...flags }, true);
    return 'created';
  }
  let parsed;
  try { parsed = readJsonObject(file); } catch { return 'invalid'; }
  if (parsed.value[marker]) return 'already';
  const backup = `${file}.nova-bak`;
  if (!existsSync(backup)) copyFileSync(file, backup);
  Object.assign(parsed.value, flags);
  writeJsonAtomic(file, parsed.value, parsed.trailingNewline);
  return 'set';
}

const [mode, file] = process.argv.slice(2);
if (!['settings', 'profile'].includes(mode) || !file) {
  process.stderr.write('Folosire: claude-config.mjs settings|profile <fișier>\n');
  process.exit(2);
}
try {
  process.stdout.write(ensureClaudeFlags(mode, file) + '\n');
} catch (error) {
  process.stderr.write(`Nu am putut scrie ${file}: ${error.message}\n`);
  process.exit(2);
}

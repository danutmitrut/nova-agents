import test from 'node:test';
import assert from 'node:assert/strict';
import { main } from '../../scripts/nova-engine.mjs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
test('CLI prints allowlisted phase evidence without leaking adapter/environment fields', async () => {
    const output = [];
    const original = process.stdout.write;
    process.stdout.write = text => { output.push(text); return true; };
    try {
        assert.equal(await main(['save'], {
            inspectRuntime: async () => ({ selected: { id: 0 }, processes: [{}] }),
            guardedSave: async () => ({ saved: true, outcome: {
                root: '/selected engine', requestedSha: 'a'.repeat(40), sourceSha: 'b'.repeat(40),
                build: 'verified', ca: 'validated-propagated', daemon: 'verified-online', boss: 'verified-running',
                saved: true, saveReason: null, rawEnv: { TOKEN: 'secret-sentinel' },
            } }),
        }), 0);
    } finally { process.stdout.write = original; }
    const text = output.join('');
    for (const value of ['/selected engine', 'a'.repeat(40), 'b'.repeat(40), 'verified', 'validated-propagated', 'verified-online', 'verified-running']) assert.ok(text.includes(value), text);
    assert.doesNotMatch(text, /secret-sentinel|TOKEN|rawEnv/);
    assert.match(text, /Telegram.*neverificat/);
});
test('fresh start asks global consent when one unrelated app already exists', async () => {
    let prompted = false;
    const result = await main(['start', '--org', 'test', '--channel', 'telegram'], {
        inspectRuntime: async () => ({ selected: null, processes: [{ id: 4 }] }),
        confirm: async () => { prompted = true; return true; },
        ensureRuntime: async options => assert.equal(options.allowGlobalSave, true),
    });
    assert.equal(result, 0);
    assert.equal(prompted, true);
});
test('CLI start requests explicit restart/global save consent and supplies bundled release', async () => {
    const calls = [];
    const result = await main(['start', '--org', 'test', '--channel', 'telegram'], { inspectRuntime: async () => ({ selected: { id: 0 }, processes: [{}, {}] }), confirm: async (prompt) => { calls.push(prompt); return true; }, ensureRuntime: async (options) => { assert.equal(options.allowRestart, true); assert.equal(options.allowGlobalSave, true); assert.equal(options.channel, 'telegram'); assert.match(options.release.sha, /^[0-9a-f]{40}$/); calls.push('start'); } });
    assert.equal(result, 0);
    assert.equal(calls.length, 3);
});
test('CLI refuses restart when interactive consent is absent', async () => {
    let started = false;
    assert.equal(await main(['start', '--org', 'test', '--channel', 'slack'], { inspectRuntime: async () => ({ selected: { id: 0 }, processes: [{}] }), confirm: async () => false, ensureRuntime: async () => { started = true; } }), 1);
    assert.equal(started, false);
});
test('CLI save passes approved snapshot boundary and does not dispatch invalid args', async () => {
    let saved = false;
    const adapters = { inspectRuntime: async () => ({ selected: { id: 0 }, processes: [{}] }), guardedSave: async () => { saved = true; } };
    assert.equal(await main(['save'], adapters), 0);
    assert.equal(saved, true);
    assert.equal(await main(['start', '--org', 'x'], adapters), 1);
});
test('Windows prepare asks consent before any mutation when a daemon runs', async () => {
    let prepared = false;
    const adapters = { platform: 'win32', inspectRuntime: async () => ({ selected: { id: 0 }, processes: [{}] }), confirm: async () => false, pauseForBuild: async () => { prepared = true; } };
    const original = process.stderr.write;
    process.stderr.write = () => true;
    try {
        assert.equal(await main(['prepare'], adapters), 1);
    } finally { process.stderr.write = original; }
    assert.equal(prepared, false);
});
async function quietMain(args, adapters) {
    const out = [], err = [];
    const originalOut = process.stdout.write, originalErr = process.stderr.write;
    const originalDir = process.env.CORTEXTOS_DIR;
    // Never reach a real engine: point at an empty temporary folder.
    process.env.CORTEXTOS_DIR = join(mkdtempSync(join(tmpdir(), 'nova-cli-')), 'missing-cortextos');
    process.stdout.write = text => { out.push(text); return true; };
    process.stderr.write = text => { err.push(text); return true; };
    try {
        // Any git/npm call fails at once: these tests stop at the consent boundary.
        const run = () => { throw new Error('no external commands in CLI tests'); };
        return { code: await main(args, { run, ...adapters }), out: out.join(''), err: err.join('') };
    } finally {
        process.stdout.write = originalOut; process.stderr.write = originalErr;
        if (originalDir === undefined) delete process.env.CORTEXTOS_DIR; else process.env.CORTEXTOS_DIR = originalDir;
    }
}
async function withoutTTY(fn) {
    const stdinTTY = process.stdin.isTTY, stdoutTTY = process.stdout.isTTY;
    process.stdin.isTTY = false; process.stdout.isTTY = false;
    try { return await fn(); } finally { process.stdin.isTTY = stdinTTY; process.stdout.isTTY = stdoutTTY; }
}
test('Windows prepare without TTY and without --da still refuses before any mutation', async () => {
    let paused = false;
    // No confirm adapter: the real confirm() runs and must refuse without a terminal.
    const r = await withoutTTY(() => quietMain(['prepare'], { platform: 'win32', inspectRuntime: async () => ({ selected: { id: 0 }, processes: [{}] }), pauseForBuild: async () => { paused = true; } }));
    assert.equal(r.code, 1);
    assert.match(r.err, /Consimțământul pentru oprirea temporară a daemonului lipsește/);
    assert.match(r.err, /-Da/);
    assert.doesNotMatch(r.out, /Acord dat dinainte/);
    assert.equal(paused, false);
});
test('Windows prepare --da without TTY passes build-pause consent only and says what it accepted', async () => {
    let seen = null, asked = false;
    const r = await withoutTTY(() => quietMain(['prepare', '--da'], {
        platform: 'win32',
        inspectRuntime: async options => { seen ??= options; return { selected: { id: 0 }, processes: [{}, {}] }; },
        confirm: async () => { asked = true; return false; },
        pauseForBuild: async () => null,
    }));
    assert.equal(asked, false);
    assert.equal(seen.allowBuildPause, true);
    assert.equal(seen.allowGlobalSave, undefined);
    assert.match(r.out, /Acord dat dinainte prin --da: .*oprirea temporară a daemonului .*repornirea lui/);
    assert.match(r.out, /pm2 save nu rulează/);
    assert.doesNotMatch(r.err, /RESTART_CONSENT_REQUIRED|Consimțământul|ARGUMENTE_INVALIDE/);
});
test('prepare --da without a running daemon says the option was not needed', async () => {
    const r = await withoutTTY(() => quietMain(['prepare', '--da'], { platform: 'win32', inspectRuntime: async () => ({ selected: null, processes: [] }) }));
    assert.match(r.out, /Opțiunea --da nu a fost folosită/);
    assert.doesNotMatch(r.err, /Consimțământul|ARGUMENTE_INVALIDE/);
});
test('--da is accepted only for prepare', async () => {
    for (const args of [['check', '--da'], ['save', '--da'], ['prepare', '--yes'], ['prepare', '--da', '--da'], ['start', '--org', 'x', '--channel', 'slack', '--da']]) {
        const r = await quietMain(args, { inspectRuntime: async () => ({ selected: null, processes: [] }) });
        assert.equal(r.code, 1, args.join(' '));
        assert.match(r.err, /ARGUMENTE_INVALIDE/);
    }
});

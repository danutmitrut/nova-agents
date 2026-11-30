#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { prepareEngine, verifyEngine } from './installer/engine.mjs';
import { InstallError } from './installer/system.mjs';
import { inspectRuntime, ensureRuntime, guardedSave, pauseForBuild } from './installer/pm2.mjs';
import { createInterface } from 'node:readline/promises';
import { resolve, join } from 'node:path';
import { homedir } from 'node:os';
import { phaseOutcome, printOutcome } from './installer/outcome.mjs';
async function confirm(prompt) {
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
        return false;
    }
    const input = createInterface({ input: process.stdin, output: process.stdout });
    try {
        return (await input.question(`${prompt} [da/NU] `)).trim().toLowerCase() === 'da';
    }
    catch {
        return false;
    }
    finally {
        input.close();
    }
}
/** Uses only the bundled release; runtime inspection is wired by Task 3 integration. */
export async function main(args = process.argv.slice(2), adapters = {}) {
    const pending = phaseOutcome({ root: resolve(process.env.CORTEXTOS_DIR ?? join(homedir(), 'cortextos')), env: process.env }, null, { build: 'not-verified' });
    try {
        const command = args[0];
        const validStart = command === 'start' && args.length === 5 && args[1] === '--org' && /^[a-zA-Z0-9_-]+$/.test(args[2]) && args[3] === '--channel' && ['telegram', 'slack'].includes(args[4]);
        // `prepare --da`: consent given in advance, for runs without a terminal (e.g. Claude Code).
        // It covers only the temporary daemon stop for the build and its restart, never pm2 save.
        const preApproved = command === 'prepare' && args.length === 2 && args[1] === '--da';
        if (!validStart && !preApproved && !(args.length === 1 && ['prepare', 'check', 'save'].includes(command))) {
            throw new InstallError('ARGUMENTE_INVALIDE', 'ARGUMENTE_INVALIDE');
        }
        const release = JSON.parse(readFileSync(new URL('./installer/engine-release.json', import.meta.url), 'utf8'));
        pending.requestedSha = release.sha;
        const runtimeAdapters = { inspectRuntime, ...adapters };
        if (command === 'start' || command === 'save') {
            const options = { release, env: process.env, org: args[2], channel: args[4] };
            const snapshot = await runtimeAdapters.inspectRuntime(options, runtimeAdapters);
            if (command === 'start' && snapshot.selected) {
                options.allowRestart = await (adapters.confirm ?? confirm)('Repornirea daemonului întrerupe agenții existenți. Aprobați?');
                if (!options.allowRestart) {
                    throw new InstallError('RESTART_CONSENT_REQUIRED', 'Consimțământul pentru repornire lipsește.');
                }
            }
            if (snapshot.processes.length > (snapshot.selected ? 1 : 0)) {
                options.allowGlobalSave = await (adapters.confirm ?? confirm)('PM2 save salvează și celelalte aplicații. Aprobați snapshotul global?');
                if (!options.allowGlobalSave) {
                    throw new InstallError('GLOBAL_SAVE_CONSENT_REQUIRED', 'Consimțământul pentru salvarea globală lipsește.');
                }
            }
            options.confirmedSnapshot = snapshot;
            const result = await (command === 'start' ? (adapters.ensureRuntime ?? ensureRuntime) : (adapters.guardedSave ?? guardedSave))(options, runtimeAdapters);
            printOutcome(result?.outcome ?? pending);
            return 0;
        }
        const options = { release, env: process.env };
        let buildPause = false;
        if (command === 'prepare' && (adapters.platform ?? process.platform) === 'win32') {
            // Ask before any mutation: the build must stop the running daemon on Windows.
            const snapshot = await runtimeAdapters.inspectRuntime(options, runtimeAdapters);
            if (snapshot.selected) {
                buildPause = true;
                if (preApproved) {
                    process.stdout.write('Acord dat dinainte prin --da: installerul a acceptat oprirea temporară a daemonului cortextOS (și a agenților) pe durata build-ului și repornirea lui la final. Nu a acceptat nimic altceva: pm2 save nu rulează în acest pas.\n');
                }
                options.allowBuildPause = preApproved || await (adapters.confirm ?? confirm)('Pe Windows, build-ul nu poate înlocui fișierele folosite de daemonul cortextOS. Opresc daemonul (și agenții) doar pe durata build-ului și îl repornesc la final. Aprobați?');
                if (!options.allowBuildPause) {
                    if (!process.stdin.isTTY || !process.stdout.isTTY) {
                        process.stderr.write('Fără terminal interactiv nu pot întreba. Dacă accepți oprirea temporară a daemonului, rulează din nou cu -Da (nova-prereq.ps1) sau --da (nova-prereq.sh, nova-engine.mjs prepare).\n');
                    }
                    throw new InstallError('RESTART_CONSENT_REQUIRED', 'Consimțământul pentru oprirea temporară a daemonului lipsește.');
                }
                runtimeAdapters.pauseForBuild = adapters.pauseForBuild ?? pauseForBuild;
            }
        }
        if (preApproved && !buildPause) {
            process.stdout.write('Opțiunea --da nu a fost folosită: nu era nevoie de oprirea daemonului pentru build.\n');
        }
        const receipt = await (command === 'prepare' ? prepareEngine : verifyEngine)(options, runtimeAdapters);
        printOutcome(receipt.outcome);
        if (command === 'prepare') {
            process.stdout.write(receipt.daemonResumed ? 'Daemonul a fost oprit pe durata build-ului și repornit (online, cu codul nou). BOSS și canalul nu au fost verificate. KB, voce și dashboard: configurare opțională separată.\n' : 'Procesele existente nu au fost repornite. KB, voce și dashboard: configurare opțională separată.\n');
        }
        return 0;
    }
    catch (error) {
        process.stderr.write(`Oprit: ${error instanceof InstallError ? error.message : 'EROARE_INSTALARE'}\n`);
        printOutcome(error.outcome ?? { ...pending, saveReason: 'operation-refused-or-incomplete' }, text => process.stderr.write(text));
        if (error.sourceSha) {
            process.stderr.write(`Sursă: ${error.sourceSha}; ultima compilare reușită: ${error.lastSuccessfulSha ?? 'lipsește'}\n`);
        }
        if (error.daemonResumed === true) {
            process.stderr.write('Daemonul oprit pentru build a fost repornit.\n');
        }
        else if (error.daemonResumed === false) {
            process.stderr.write('Daemonul oprit pentru build NU a pornit înapoi; verifică cu: pm2 status\n');
        }
        return 1;
    }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    process.exitCode = await main();
}

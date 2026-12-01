#!/usr/bin/env node
// Migrare pentru motoarele instalate în ediția 1 a cursului (macOS, Linux și Windows nativ).
//   node scripts/nova-migrare-editia1.mjs                          doar verifică, nu schimbă nimic
//   node scripts/nova-migrare-editia1.mjs --da                     migrează (oprește-se la commituri proprii)
//   node scripts/nova-migrare-editia1.mjs --da --pastreaza-commituri
//                                                                  migrează și lasă commiturile proprii pe ramura lor
// Detalii: docs/migrare-editia1.md
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { migrateLegacyEngine } from './installer/legacy.mjs';
import { InstallError } from './installer/system.mjs';
import { inspectRuntime, restartDaemon, pauseForBuild } from './installer/pm2.mjs';

const WINDOWS = process.platform === 'win32';
const ENGINE = WINDOWS ? '$HOME\\cortextos' : '~/cortextos';
const STATE = WINDOWS ? '$HOME\\.cortextos' : '~/.cortextos';
const PREREQ = WINDOWS ? 'powershell -NoProfile -ExecutionPolicy Bypass -File .\\nova-prereq.ps1 -Da' : 'bash nova-prereq.sh --da';

const EXPLAIN = {
  MIGRATION_UNSUPPORTED_PLATFORM: 'Migrarea e doar pentru macOS, Linux și Windows.',
  ENGINE_MISSING: `Nu există folderul motorului (${ENGINE}). Nu e o instalare din ediția 1: rulează direct ${PREREQ}`,
  NOT_ENGINE_REPOSITORY: 'Folderul motorului nu are un depozit git obișnuit (.git lipsește, e link sau e alt tip de clonă). Nu am schimbat nimic. Trimite mesajul ăsta lui Dănuț.',
  UNKNOWN_GIT_CONFIG: 'În .git/config e o setare pe care n-o recunosc ca urmă a testelor cortextOS. Nu am schimbat nimic. Trimite mesajul ăsta lui Dănuț.',
  DIRTY_WORKTREE: 'Ai fișiere modificate sau noi în motor (lista de mai sus). Nu am schimbat nimic, ca să nu pierzi nimic. Trimite lista lui Dănuț înainte să faci altceva.',
  REMOTE_NAME_TAKEN: 'Există deja un remote numit "nova" cu altă adresă. Nu am schimbat nimic. Trimite mesajul ăsta lui Dănuț.',
  GLOBAL_LINK_MISMATCH: `Comanda globală cortextos arată spre alt folder decât ${ENGINE}. Nu am schimbat nimic. Trimite mesajul ăsta lui Dănuț.`,
  RELEASE_NOT_REACHABLE: 'Nu am putut descărca versiunea fixată de pe GitHub (danutmitrut/cortextos). Verifică internetul și rulează din nou. Nu am schimbat nimic în fișiere.',
  LOCAL_COMMITS: 'Ai commituri proprii în motor (lista de mai sus) care nu sunt pe niciun remote. Nu am schimbat nimic. Dacă vrei să le păstrezi deoparte (rămân pe ramura lor și în copie), rulează din nou cu: --da --pastreaza-commituri',
  BACKUP_EXISTS: 'Folderul de copie există deja. Așteaptă un minut și rulează din nou.',
  BACKUP_FAILED: 'Copia de siguranță a eșuat. Nu am schimbat nimic în motor.',
  CHECKOUT_FAILED: 'Trecerea motorului pe versiunea nouă a eșuat. Config-ul git a fost reparat, ramurile tale sunt neatinse, copia e în folderul de backup. Trimite mesajul lui Dănuț.',
  PM2_AMBIGUOUS: 'În PM2 sunt mai multe procese cortextos (de exemplu cortextos-dashboard lângă cortextos-daemon). Nu am schimbat nimic. Trimite rezultatul comenzii pm2 status lui Dănuț.',
  PM2_IDENTITY_MISMATCH: `Daemonul din PM2 nu pornește din ${ENGINE} sau are alte setări decât cele așteptate. Nu am schimbat nimic. Trimite rezultatul comenzii pm2 status lui Dănuț.`,
  PM2_HOME_MISMATCH: 'Rulează un PM2 pornit din alt folder (alt PM2_HOME sau alt utilizator). Nu am schimbat nimic. Trimite rezultatul comenzii pm2 status lui Dănuț.',
  PM2_USER_MISMATCH: 'Daemonul din PM2 a fost pornit de alt utilizator Windows/macOS. Nu am schimbat nimic. Trimite mesajul ăsta lui Dănuț.',
  TOOL_NOT_FOUND: 'Nu găsesc npm sau pm2 în PATH. Nu am schimbat nimic. Trimite mesajul ăsta lui Dănuț.',
  TOOL_PROVENANCE_UNCLEAR: 'npm sau pm2 nu sunt instalate în forma obișnuită (npm install -g). Nu am schimbat nimic. Trimite mesajul ăsta lui Dănuț.',
  PM2_UNHEALTHY: 'Daemonul din PM2 nu e online. Nu am schimbat nimic. Verifică pm2 status și pm2 logs cortextos-daemon --lines 50, apoi trimite-le lui Dănuț.',
  PM2_RECOVERY_REQUIRED: 'PM2 are o listă salvată cu daemonul, dar daemonul nu rulează. Nu am schimbat nimic. Trimite rezultatul comenzii pm2 status lui Dănuț.',
  UNMANAGED_DAEMON: 'Daemonul cortextos rulează în afara PM2. Nu am schimbat nimic. Trimite mesajul ăsta lui Dănuț.',
  DAEMON_RESTART_FAILED: 'Motorul e construit, dar daemonul nu a pornit înapoi. Verifică cu: pm2 status, apoi pm2 logs cortextos-daemon --lines 50.',
  DAEMON_STOP_TIMEOUT: 'Daemonul nu s-a oprit la timp pentru build. Verifică cu pm2 status; dacă cortextos-daemon e stopped, rulează pm2 restart cortextos-daemon. Trimite mesajul ăsta lui Dănuț.',
};

export async function main(args = process.argv.slice(2), adapters = {}) {
  const known = new Set(['--da', '--pastreaza-commituri']);
  if (args.some(a => !known.has(a)) || (args.includes('--pastreaza-commituri') && !args.includes('--da'))) {
    process.stderr.write('Opțiuni acceptate: --da, --da --pastreaza-commituri\n');
    return 1;
  }
  const approved = args.includes('--da');
  const keepCommits = args.includes('--pastreaza-commituri');
  const release = JSON.parse(readFileSync(new URL('./installer/engine-release.json', import.meta.url), 'utf8'));
  const out = text => process.stdout.write(text + '\n');
  try {
    const result = await migrateLegacyEngine({ release, env: process.env, approved, keepCommits }, { inspectRuntime, restartDaemon, pauseForBuild, ...adapters });
    out(`Motor: ${result.root}`);
    out(`Înainte: ${result.head.slice(0, 7)}${result.branch ? ` pe ramura ${result.branch}` : ' (detașat)'}`);
    out(`Remote-uri: ${result.remotes.map(r => `${r.name} ${r.urls.join(',')}`).join('; ') || 'niciunul'}`);
    for (const repair of result.repairs) out(`Config: ${repair.text}`);
    if (result.remoteToAdd) out(`Remote nou: ${result.remoteToAdd.name} ${result.remoteToAdd.url}`);
    if (result.generatedEcosystem) out('ecosystem.config.js: e varianta generată de cortextos ecosystem; se salvează în copie și se readuce la versiunea din git (regenerare oricând: cortextos ecosystem).');
    if (result.stashes) out(`Stash-uri păstrate: ${result.stashes}`);
    out(`Daemon PM2: ${result.daemon ? `${result.daemon.name} (id ${result.daemon.id})` : 'nu rulează'}`);
    if (!result.migrated) {
      if (result.localCommits.length) {
        out('Commituri care nu sunt pe niciun remote (unele pot fi deja în versiunea nouă; se verifică la migrare):');
        for (const line of result.localCommits.slice(0, 30)) out('  ' + line);
      }
      if (WINDOWS && result.daemon) out('La migrare (--da), daemonul și agenții se opresc pe durata build-ului (câteva minute) și pornesc înapoi la final.');
      out(`Ținta: ${result.releaseSha.slice(0, 7)}. Nu am schimbat nimic. Pentru migrare rulează: node scripts/nova-migrare-editia1.mjs --da`);
      return 0;
    }
    if (result.ownCommits.length) {
      out(`Commituri proprii păstrate pe ramura ${result.branch ?? result.keptBranch} și în copie:`);
      for (const line of result.ownCommits) out('  ' + line);
    }
    out(`Copie de siguranță: ${result.backup}`);
    out(`Acum: ${result.newHead.slice(0, 7)} (construit și verificat)`);
    out(result.daemonRestarted ? (WINDOWS ? 'Daemonul a fost oprit pe durata build-ului și repornit cu codul nou.' : 'Daemonul a fost repornit cu codul nou.') : 'Daemonul nu rula, deci nu l-am pornit.');
    out(`Agenții (orgs${WINDOWS ? '\\' : '/'}), ${STATE} și fișierele .env au rămas neatinse.`);
    out(`Următorul pas: ${PREREQ}`);
    return 0;
  } catch (error) {
    const code = error instanceof InstallError ? error.code : 'EROARE_MIGRARE';
    process.stderr.write(`Oprit: ${code}\n`);
    for (const line of error.details ?? []) process.stderr.write(`  ${line}\n`);
    if (error.backup) process.stderr.write(`Copie de siguranță: ${error.backup}\n`);
    if (error.stage === 'build' && error.daemonPaused) {
      // Windows: the daemon was stopped for the build; prepareEngine tried to bring it back.
      if (code === 'DAEMON_RESTART_FAILED' || error.daemonResumed === false) {
        process.stderr.write(code === 'DAEMON_RESTART_FAILED' ? 'Motorul e construit pe versiunea nouă, dar daemonul oprit pentru build NU a pornit înapoi. ' : 'Motorul a trecut pe versiunea nouă, dar build-ul a eșuat, iar daemonul oprit pentru build NU a pornit înapoi. ');
        process.stderr.write('Verifică cu pm2 status și pm2 logs cortextos-daemon --lines 50. Ramurile tale și copia sunt păstrate. Trimite tot mesajul ăsta lui Dănuț.\n');
      } else {
        process.stderr.write('Motorul a trecut pe versiunea nouă, dar build-ul sau verificarea lui a eșuat. Daemonul oprit pentru build a fost repornit. Nu rula din nou migrarea; ramurile tale și copia sunt păstrate. Trimite tot mesajul ăsta lui Dănuț.\n');
      }
      return 1;
    }
    if (error.stage === 'build') {
      process.stderr.write('Motorul a trecut pe versiunea nouă, dar build-ul sau verificarea lui a eșuat. Daemonul NU a fost repornit (rulează în continuare codul vechi din memorie); nu-l reporni. Ramurile tale și copia sunt păstrate. Trimite tot mesajul ăsta lui Dănuț.\n');
      return 1;
    }
    process.stderr.write((EXPLAIN[code] ?? 'Nu am dus migrarea la capăt. Trimite tot mesajul ăsta lui Dănuț.') + '\n');
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}

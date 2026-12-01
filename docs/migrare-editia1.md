# Migrarea instalărilor din ediția 1 (macOS, Linux și Windows)

Instalările din ediția 1 a cursului au fost făcute cu `install.mjs` din cortextOS (clonă din `grandamenium/cortextos`), înainte de `nova-init` și de versiunea fixată în `scripts/installer/engine-release.json`. Installerul de acum le refuză, ca să nu strice nimic:

- `NOT_ENGINE_REPOSITORY`: în `~/cortextos/.git/config` e `core.bare = true`. Cauza: hook-ul `pre-push` din cortextOS de atunci rula testele cu `GIT_DIR` moștenit, iar testele au scris în depozitul real (`core.bare=true`, un `core.fsmonitor` spre `.git/malicious-fsmonitor`, o secțiune `filter.evil`, uneori `user.name = Lifecycle Test`). Reparat în cortextOS în `f581b45` (2026-08-25), dar config-ul deja stricat rămâne.
- `REMOTE_MISMATCH`: niciun remote nu e `danutmitrut/cortextos`.
- `NON_FAST_FORWARD` sau `DIRTY_WORKTREE`: motorul e pe o ramură proprie sau are `ecosystem.config.js` rescris de `cortextos ecosystem`.

## Ce face scriptul

```bash
node scripts/nova-migrare-editia1.mjs                               # doar verifică și spune ce ar face
node scripts/nova-migrare-editia1.mjs --da                          # migrează
node scripts/nova-migrare-editia1.mjs --da --pastreaza-commituri    # migrează și păstrează deoparte commiturile proprii
```

1. Verifică fără să schimbe nimic: depozitul, config-ul, fișierele modificate, remote-urile, legătura globală `cortextos` și daemonul din PM2 (aceleași verificări ca installerul normal). Toate comenzile git rulează cu `core.fsmonitor=false`, fără hook-uri și fără `GIT_DIR` moștenit.
2. Se oprește fără să schimbe nimic dacă găsește fișiere modificate sau noi (în afară de `ecosystem.config.js` generat), o setare de config necunoscută, un remote `nova` cu altă adresă sau commituri care nu sunt pe niciun remote (acestea doar dacă lipsește `--pastreaza-commituri`).
3. Cu `--da`: face o copie lângă motor, `~/cortextos-backup-editia1-<data>/` (config-ul git, un bundle cu toate ramurile și HEAD-ul, `ecosystem.config.js` generat, `STARE-INAINTE.txt`).
4. Repară doar urmele cunoscute ale testelor (`core.bare`, `core.fsmonitor` de test, `filter.evil`), adaugă remote-ul `nova` = `https://github.com/danutmitrut/cortextos.git`, readuce `ecosystem.config.js` la versiunea din git și trece motorul (HEAD detașat) pe SHA-ul fixat.
5. Construiește și verifică motorul cu același `prepare` ca installerul normal, apoi repornește daemonul din PM2 (`pm2 restart <id>`, verificat online și stabil). Dacă build-ul pică, daemonul nu e repornit (macOS/Linux).

Rămân neatinse: ramurile și commiturile cursantului (ramura lui rămâne unde era), stash-urile, `orgs/` (agenții, memoriile, `.env`-urile lor), `~/.cortextos/default`, celelalte procese PM2, `pm2 save`.

După migrare: `bash nova-prereq.sh --da`.

## Windows nativ

Același script, aceleași opțiuni și aceleași opriri, rulat din PowerShell în `$HOME\nova-agents`. Motorul e `$HOME\cortextos`, starea `$HOME\.cortextos\default`, copia `$HOME\cortextos-backup-editia1-<data>\`.

Diferența: pe Windows, daemonul care rulează ține încărcat `node-pty` (`conpty.node`), iar `npm ci` nu-l poate înlocui (EPERM). Ca în installerul normal (`nova-prereq.ps1 -Da`), migrarea oprește doar daemonul identificat în PM2 pe durata `npm ci`/build și îl repornește la final, verificat online și stabil, inclusiv când build-ul pică. `--da` este acordul pentru această oprire temporară; fără `--da` nu se oprește nimic. Dacă daemonul nu pornește înapoi, mesajul spune asta explicit (`pm2 status`, `pm2 logs cortextos-daemon --lines 50`). Nici aici nu rulează `pm2 save`.

În instalările Windows din ediția 1, `cortextos start` pornea daemonul cu `pm2 start ecosystem.config.js` (fișierul urmărit de git). Dacă cursantul a rulat și `cortextos ecosystem`, fișierul e rescris și tratat ca mai sus (copie, apoi versiunea din git).

După migrare: `powershell -NoProfile -ExecutionPolicy Bypass -File .\nova-prereq.ps1 -Da`. În PowerShell 5.1 folosește `$HOME\cortextos`, nu `~\cortextos` (`git -C ~\cortextos` nu merge).

Recuperare: `git clone ~/cortextos-backup-editia1-<data>/cortextos.bundle <folder-nou>` (pe Windows `$HOME\cortextos-backup-editia1-<data>\cortextos.bundle`) aduce înapoi toate ramurile de dinainte.

# PROJECT STATUS

## AKTIV STATUS - bølge 2 (2026-12-01)

- **Bølge 1 er MERGET:** stabelen PR #19-#25 kom inn som PR #25 (`a5ef98b3`) og docs bølge 1 som PR #26 (`c1fc1523`); PR #28 (`4d828c1c`) fjernet ekte infrastruktur-identifikatorer fra HEAD. Bølge 1-seksjonen under er historikk.
- **Ti pakker MERGET til `main` (`main` = `56823bc2`; lead, to-forelder-merge, eksakt HEAD-/base-guard, stående fullmakt D-497):** WP-V2 voice-robusthet (D-488, PR #27 -> `a6bc6559`), WP-PGA programindeks, porter og feilkoder (D-498, PR #29 -> `be09335b`; chore #30 `eb113b27`, #31 `3247e8bc` og #40 `98a5901c`), WP-OPS2a vakthund, heartbeat og UA-0-port (D-490, PR #32 -> `5bba018b`), WP-S1 kanalbinding for step-up (D-499, PR #33 -> `9494ac88`), WP-MC8a skjemaklassifisering og isolasjonslint (D-500, PR #34 -> `257b06c0` og fiks-runde 2 PR #37 -> `14431039`), WP-AUTH2a klasse C-pipeline (D-501, PR #35 -> `66bdc08a`), WP-EV0 authority-herding av konstitusjonen (D-502, PR #36 -> `b004ce86`), WP-SEC2 hemmelighetsskanner (D-487, PR #38 -> `033f8778`), WP-T1 forespørsels-digest og ledger-avstemming (D-489, PR #39 -> `856075fa`) og WP-MCE0 Empire-kjernen (D-491, PR #41 -> `56823bc2`). Hver pakke har uavhengig gjennomgang (dobbel A+B for SEC2, OPS2a, S1, AUTH2a, EV0, T1 og MCE0; én gjennomgang for PGA og MC8a; V2: gjennomgang og delta-gjennomgang), fiks-runder og delta-gjennomgang der verdiktet krevde det; fire fiks-runder er IKKE re-reviewet av en agent etter siste MERGE-verdikt (lead leste diffen og kjørte tester, prober eller mutanter): V2 fiks-runde 2, MCE0 fiks-runde 2, AUTH2a fiks-runde 2 (inkl. lead-valget `0715635f`, «B-L3 kun i `enforce`») og EV0 fiks-runde 3 (sondelisten «endelig for versjon 1»).
- **Sist verifiserte tall (lead på pakkens eget hode, fra PR-tekstene og lead-loggen (V2 har ingen PR-tekst); omfanget varierer):** V2 51 filer/645 tester (voice-gateway etter fiks 2: 38 filer/536, `voice-e2e` 6/6) · PGA 42 filer/1 078 (PGA-testene 18 filer/589) · OPS2a mutanter 86/86, alt grønt unntatt PGA-krysseffekten (rettet i #31) · S1 419 filer/7 074 · MC8a `check:schema-classes` 0 brudd (183 tabeller, 29 kjente unntak), fiks 2 109 filer/2 435 · AUTH2a 653 filer/11 878 · EV0 648 filer/12 706 · SEC2 950 filer/17 671 (flettet hode) · T1 697 filer/13 386 (delta; full 983 filer/18 156) · MCE0 `modules/empire` 18 filer/652 og vaktsett 85 filer/2 252. De røde som gjensto var de kjente sandkassefeilene (`wpc3-review1-hardening` F10a/b/c og `break-glass-guard`, grønne som root) og dokumenterte lastflak (`wpsec2-fix2-scaling`, 7/7 grønn alene; transiente `initdb`-feil under høy last, grønne alene); statiske kontroller (typecheck, lint, `check:containment` og gitleaks) var exit 0 per pakke (detaljer i PR-tekstene). **Ingenting er `VERIFIED`:** ingen NAS-kjøring, ingen ekte leverandør, ingen ekte enhet; alle nye flagg er AV (S1 står i `observe`). Ingen CI på GitHub (Actions er av).
- **Atferd å kjenne til:** S1 `observe` er standard og `enforce` er `DORMANT` (høyrisiko-flaggene har ingen effekt uten `enforce`; JARVIS-111 er `CODE_FIXED (DORMANT)`, ikke lukket før eieren har satt `enforce`); AUTH2a og T1 er AV (flaggene), men SEC2, V2, OPS2a, S1 `observe` og T1 K6 er alltid på, og T1 har to avvik fra `main` også med flagg AV (`sendTelegram` skriver en `tool_executions`-rad per del; en ferdigstilling som treffer 0 rader gir `ledger_finalize_failed`; D-489 punkt 8); programindeksen gir 21 funn i `report`-modus på `main` (kontraktfingeravtrykk og uklaimede filer; lead fører dem før `guard.mode` kan bli `enforce`); ingen port er `PASS`; EV0 er ikke signert og ingen eier- eller produksjonsnøkkel er laget; MCE0 har ingen importør.
- **Under arbeid (ikke merget; føres i docs-bølge 3 når de er merget):** EX0ac (i review og fiks), MC2, MC1a, MC5a og DX1 (under bygging) og HARD1 (herdingspakke: T1b, gatewayens feilgren og SEC2b/N12; PR-tekst skrevet). **«EV0 E3-fullføring» er planlagt som egen PR og MÅ merges før eieren signerer konstitusjon versjon 1.**
- **Eierens ordrer er uendret:** **D-496** (bygg ALT i HF1-HF6, riktig og komplett) og **D-497** (stående fullmakt: lead merger rutinemessige PR-er; `HARD_EXTERNAL_BLOCKER` og ufravikelige regler 1-12 er ikke omfattet). Seks EIER-punkter krever eierens ord (`docs/OWNER_ACTIONS_HF1_HF2.md` §9.3): E1 ikke signer konstitusjon versjon 1 før EV0 og E3-fullføringen er merget; E2 repoet er offentlig og to grener med interne arbeidsnotater og dokumentutkast hører ikke hjemme der (gjør repoet privat, anbefalt, eller godkjenn sletting av grenene); E3 to historiske commits som ikke kan omskrives uten eierens ord; E4 forretnings-e-postadressen er hardkodet som standardverdi i koden; E5 identitetsleverandør (foreløpig leverandørnøytral OIDC); E6 tailnet-navnet bør endres.
- **Beslutninger, spørsmål og funn:** D-487…D-491 og D-498…D-502 i `docs/DECISIONS_AND_ASSUMPTIONS.md` (D-492…D-494 og D-503 og senere er reservert til neste docs-bølge); Q-87…Q-97 i `docs/OPEN_QUESTIONS.md` (hvert punkt er merket «lead-avgjort (D-497)» eller «eier»); JARVIS-122…131 og oppdaterte rader i `docs/remediation/FINDINGS_LEDGER.md`; lukkingsmatrise §10 (`docs/CLOSURE_MATRIX_HF1_HF2.md`) og eierhandlinger §9 (`docs/OWNER_ACTIONS_HF1_HF2.md`, N22 til N32).
- **Neste:** (1) lead fører docs-bølge 3 og merger de gjenstående pakkene (EX0ac, MC2, MC1a, MC5a, DX1, HARD1) etter uavhengig review og grønn verifisering på eksakt HEAD; (2) «EV0 E3-fullføring», så eierens signering (N22); (3) lead fører programindeksen (21 funn) og lager T1b/HARD1-pakken før `JARVIS_TOOL_REQUEST_DIGEST=enforce`; (4) eierens handlinger i `docs/OWNER_ACTIONS_HF1_HF2.md` §9 (S1: re-innrulling og `enforce`; AUTH2a og T1: `observe` i en uke; OPS2a: produsentene og monitoren; NAS-trinn for V2, SEC2 og MC8a; de seks EIER-punktene) og Q-79…Q-97. Historikken under er uendret (krymping er egen pakke, WP-DOC1).

## AKTIV STATUS - bølge 1 (2026-11-26)

- **Stabelen PR #19-#25 (åpne, ikke merget; `main` = `71a31d8b`; oppdatert 2026-12-01: MERGET som PR #25, `a5ef98b3`):** én stablet kjede der hver PR inneholder alle foregående: #19 WP-N1b (D-482) -> #20 WP-G2c (D-483) -> #21 WP-G1c (D-481) -> #22 WP-FIN2 (D-486) -> #23 WP-G4b (D-484) -> #24 WP-G3b (D-485) -> #25 WP-P3 (D-495); **kjedetopp `f47d0883`**. Hver pakke har uavhengig gjennomgang (to, eller én samlet), fiks-runder og delta-re-review der verdiktet krevde det (siste verdikt MERGE for alle; fiks-rundene etter siste review er lead-verifisert, ikke re-reviewet). Nye migrasjoner 141-144 og 148; nye env-navn `JARVIS_COMMS_CONTENT_PEPPER`, `JARVIS_DB_CONNECT_TIMEOUT_MS`, `JARVIS_LOCAL_MODEL_URL_GUARD` og `JARVIS_LOCAL_MODEL_ALLOW_TAILSCALE`. Alt er `DORMANT`/AV (eller flagg-uavhengig og strengere, se D-rader) og `NOT VERIFIED`; **ingenting er `VERIFIED`**.
- **Sist verifisert (lokalt, 2026-11-26):** på kjedetoppen `f47d0883`: hele `apps/api/test` + growth + support + vakter **294 filer/4934 tester grønne**; typecheck (35 pakker), lint, `check:containment` og gitleaks exit 0. Kjedeledd (utvalget varierer): #19-#20 51 filer/1100, #21 125/2105, #22 295/5566, #23 375/6340, #24 407/6961, #25 294/4934; de fem kjente sandkassefeilene (`wpc3-review1-hardening` F10a/b/c, `break-glass-guard`, `nas-ua0-gate` «friskt system») er de eneste tillatte røde. **Full suite på kjedetoppen er startet 2026-11-26 16:06Z (`/tmp/lead/logs/fullsuite-p3-stack-f47d0883.log`) og var ikke ferdig ved skriving**; ingen full suite er dermed kjørt på kjedetoppen, og merge venter på den (D-497). Ingen CI på GitHub (Actions er av; Q-77 pkt 3).
- **Eierens ordrer 2026-11-26 (direkte i chat):** **D-496** (bygg ALT i HF1-HF6, riktig og komplett, parallelt der filene er disjunkte; lead-tolkning, veto mulig; en byggeordre, ikke en adopsjon) og **D-497** (stående fullmakt, D-192-veien, for `FFrollerskis/jarvis-build`: lead merger rutinemessige PR-er selv under uendrede vilkår; `HARD_EXTERNAL_BLOCKER` og ufravikelige regler 1-12 er ikke omfattet). CLAUDE.md er oppdatert (kontobytte-avsnittet og dokumenthierarkiet); Q-77 pkt 1 er besvart.
- **Alle seks masterplanene er mottatt** (HF1-HF6; eieren 2026-11-26) og oppbevares UTENFOR repoet (repoet er offentlig lesbart og planene er merket «Privat»; v2.1 og v4.0 ligger som tekst i `docs/input/` fra før). Ingen er formelt adoptert: HF6 §24 (programkonstitusjon) krever eierens navngitte D-beslutning (Q-86); inntil da gjelder ADR-001 §2.1. **Repoet er offentlig lesbart og planene er merket «Privat»: Q-86 pkt 4 (gjør repoet privat?) haster.**
- **Beslutninger, spørsmål og funn:** D-481…D-486, D-495, D-496 og D-497 i `docs/DECISIONS_AND_ASSUMPTIONS.md`; Q-79…Q-86 i `docs/OPEN_QUESTIONS.md` (Q-84 pkt 1 MÅ besluttes før Vipps aktiveres); JARVIS-118…121 og oppdaterte rader i `docs/remediation/FINDINGS_LEDGER.md`; lukkingsmatrise §9 og eierhandlinger §8 (`docs/OWNER_ACTIONS_HF1_HF2.md`, N11 først).
- **Neste:** (1) lead merger stabelen (#25 tar #19-#24) etter grønn full suite på eksakt HEAD med HEAD-/base-guard; docs-PR-en merges etter; (2) bølge 2 (egen docs-pakke, D-487…D-490): V2 (voice-gateway-robusthet; fiks-runde 2 pågår), SEC2 og OPS2a (vakthund) er under bygging; (3) gap-analysene HF3-HF6 er ferdige (lead, ikke ført inn i repoet) og byggeprogram 2 er startet (første bølge: MC8a, S1 (step-up-kanalbinding, JARVIS-111), T1 (`request_digest`) og programfundamentet PG1/PG3/DX0); (4) eierens handlinger i `docs/OWNER_ACTIONS_HF1_HF2.md` §8 (pepper, NAS-trinn per runbook, jus og beslutningene Q-79…Q-86). Historikken under er uendret (krymping er egen pakke, WP-DOC1).

## AKTIV STATUS – byggeprogrammet etter D-470 (oppdatert 2026-11-25)

- **WP-A1 og WP-G1b MERGET til `main` 2026-11-25 (eierens direkte ordre i chat: «Bare merge»; D-192-vei, scope kun PR #16, #17 og #18):** PR #16 (WP-A1, D-479) som to-forelder-merge `83708d7d` og PR #17 (WP-G1b, D-480) som to-forelder-merge `0aa07ff9`, begge vaktet mot de gjennomgåtte spissene (`cccd1d7c`, `df0f4602`); denne docs-PR-en (#18) merges sist. Ingen CI er kjørt på GitHub (Actions er av): testbeviset er lokalt (integrasjonsverifikasjonen under: 78 berørte filer / 1363 tester grønne; typecheck, eslint, containment og gitleaks rene). Ordren gjelder bare disse tre PR-ene; en stående fullmakt for senere PR-er i det nye repoet er ikke gitt (Q-77 pkt 1 er fortsatt åpent). Alt er fortsatt `DORMANT`/`NOT VERIFIED` på NAS; trinnene for eieren (credential, `JARVIS_GITHUB_REPO`, `origin` på NAS) står i `docs/runbooks/GITHUB_ACCOUNT_MOVE.md`.
- **Mandat og rekkefølge:** byggepausen er opphevet av eieren (D-470, 2026-11-14), og alle ni deler er bygget i rekkefølgen K + H1/H2, I + B3, D3 + G1, G2 + G3, G4, pluss WP-B4 (månedlig Claude-kreditt, D-476, eierens ordre 2026-11-16). Alt er `DORMANT`/AV og `NOT VERIFIED`; **ingenting er `VERIFIED`** (det krever kjøringer på NAS).
- **Ferdig bygget og uavhengig reviewet lokalt** (hver del har to uavhengige gjennomganger, fiks-runder og delta-re-reviewer; siste verdikt MERGE for alle): WP-K (D-471), WP-H1/H2 (D-473/D-474), WP-I (D-472), WP-B3 (D-475), WP-D3 (D-459), WP-B4 (D-476), WP-G1 (D-463), WP-G2 (D-464), WP-G3 (D-465) og WP-G4 (D-466). Beslutninger: `docs/DECISIONS_AND_ASSUMPTIONS.md`; funn JARVIS-101..117: `docs/remediation/FINDINGS_LEDGER.md`; eierspørsmål Q-63..Q-77 (alle har anbefaling): `docs/OPEN_QUESTIONS.md`; lukkingsmatrise: `docs/CLOSURE_MATRIX_HF1_HF2.md`; eier-handlinger: `docs/OWNER_ACTIONS_HF1_HF2.md` §7.
- **WP-N1 (D-477, 2026-11-22; PR #13, merget til `main` 2026-11-22):** begrenset-merking av samtalehistorikken (`messages.restricted`, migrasjon 140), utførelseslås for `finance`/`finance_*` mot skymodeller og tilbakeholdte jobbresultater, alt bak `JARVIS_RESTRICTED_CONTEXT_GUARD` (AV; AV = identisk med main). To uavhengige gjennomganger, tre fiks-runder og delta-re-reviewer (siste verdikt «merge» fra begge); N1-settet 226 tester i 17 filer, 122 mutanter (121 drept, 1 ekvivalent), full suite `b60bceb6` 16 861 av 16 866 og endelig HEAD `f1aa33e8` 16 876 av 16 881 (992 filer) (kun de fem kjente sandkasse-feilene). `NOT VERIFIED` (ingen NAS-kjøring); ble PR #13, siste kode-PR i kjeden (grenen ble kjedet med en merge-commit, ikke cherry-pick), og er merget. Rest: JARVIS-116 og eierspørsmål Q-76. Runbook: `docs/runbooks/WPN1_RESTRICTED_HISTORY.md`.
- **Integrasjonsbevis (lokal gren `integration/post-merge-test-2` med alle ni deler og docs, 2026-11-20; kun lokal verifiseringsgren, PR-kjeden i forken ender i tilsvarende, lokalt testede trær):** typecheck, lint, `check:containment` og gitleaks (330 commits) exit 0; dokumentvakter (lukkingsmatrisen, D-420, connector-sdk m.fl.) 18 filer/292 tester grønne; **én samlet full suite: 16 649 av 16 654 tester grønne (975 filer)**, og de fem røde er de kjente sandkasse-feilene `wpc3-review1-hardening` F10a/b/c, `break-glass-guard` og `nas-ua0-gate` «friskt system» (`git check-ignore` feiler med «dubious ownership» når testene kjøres som OS-brukeren postgres). Dette er sandkassebevis mot embedded Postgres og falske kilder, ikke `VERIFIED` mot NAS eller ekte leverandører.
- **WP-A1 (D-479, 2026-11-23; eierens «Fortsett»):** kanonisk repo-slug i kode etter kontobyttet (JARVIS-117 a-c): én definisjon (`@jarvis/contracts`) brukt av repolåsen, repo-oppløsningen, connector-testen, mesh, daglig oppsummering (var hardkodet; sier nå «GitHub-issues utilgjengelige» ved feil) og selvmodifikasjon; kodejobber og App-modus har bevisst ingen standard; produksjonsvern i `acceptance.sh`, `github-app-live.ts` og `ua5-github-live.ts` (alias-sikre, uten overstyring); kontrollsenteret gir WARN hvis `JARVIS_GITHUB_REPO` fortsatt er det gamle repoet. To uavhengige gjennomganger, ni fiks-runder, delta-re-review: A (korrekthet og regresjon): MERGE; B (sikkerhet og drift): MERGE med lave funn (N1, N3, N5, drift-vakt og kodekommentar) rettet i fiks-runde 4; B sin sluttverifikasjon av runde 4 avdekket fail-open i `.env`-tolkingen (ugyldig UTF-8 på linjen i en UTF-8-locale, flerlinjede og escapede verdier, Unicode-blanke), rettet i fiks-runde 5 og 6 (streng hvitliste, differensialfuzz mot `docker compose`: FAIL-OPEN 10 -> 0) og runde 7 (en ny tilordning etter en verdi i anførselstegn på samme linje, funnet av en tilfeldig differensialfuzz: 0 hull i 4 × 4000 tilfeller); B ga MERGE på runde 7 med ett lavt funn N2 (flerlinjet verdi i anførselstegn kan skjule/avsløre linjer), rettet i runde 8 (tokenizer; B sitt eget fuzz-batteri: 0 hull); B ga MERGE også på runde 8 med to lave funn (N5: ikke-ASCII/blanke i nøkkel kunne skjule en åpen flerlinjet verdi; N6: falsk positiv på `\\`), rettet i runde 9 og verifisert mot B sine egne faser (0 hull). typecheck (contracts, tool-gateway, api, knowledge, self-modification), eslint, `check:containment` og gitleaks (`cc424843..HEAD`) er rene; bred testbatch (322 filer, som `postgres`): 5390 av 5394 grønne (de 4 røde er de kjente sandkassefeilene `wpc3-review1-hardening` F10a/b/c og `break-glass-guard`); runde 4: `acceptance-script` (30), `runbook` (24), `github-repo` (7) og `github-repo-drift` (6) = 67 grønne. Ingen CI er kjørt (Actions er ikke slått på). `NOT VERIFIED` (ingenting kjørt mot ekte GitHub/NAS). Trinn for deg: `docs/runbooks/GITHUB_ACCOUNT_MOVE.md`.
- **WP-G1b (D-480, 2026-11-23; eierens «Fortsett»):** JARVIS-112 (a) og (e) rettet: nyttelast-avtrykket (tenant, rom, kanonisk nyttelast) er et ledd i den skopede idempotensnøkkelen for de 27 ikke-journalførte comms-handlingene, nøkler over 160 tegn gir `idempotency_key_too_long`, og en oppgitt valgfri nøkkel må ha riktig form; `modules/tool-gateway` urørt, ingen migrasjon, alt AV som før. To uavhengige gjennomganger, tre fiks-runder, delta-re-review: A (korrekthet og regresjon): MERGE; B (sikkerhet og personvern): MERGE (begge etter delta-re-review av fiks-runde 2 og 3). 32 filer, 451 tester grønne (`modules/comms/test` 29 filer/400, `wpg1-comms-routes` 30, `wpg1-channels` 20, `comms-erasure` 1; som `postgres`, 2 arbeidere); typecheck (comms, api), eslint og gitleaks (`cc424843..HEAD`) er rene; `modules/tool-gateway` og ledgeren er urørt (0 linjer, ingen migrasjon). `NOT VERIFIED` på NAS. Oppfølger (ii) avvis nøkkelgjenbruk for `record_opt_out` m.fl.: Q-78.
- **Integrasjonsverifikasjon (2026-11-23; lokal gren med main + WP-A1 + WP-G1b + denne docs-PR-en, ikke pushet):** full suite på de tidligere spissene (999 filer): 17 003 av 17 009 tester grønne. De 6 røde er de 5 kjente sandkassefeilene (`wpc3-review1-hardening` F10a/b/c, `break-glass-guard`, `nas-ua0-gate`) og `embedded-postgres-port-lease`, som er belastningsfølsom (feilet mens andre tester kjørte samtidig; grønn, 71 av 71, når den kjøres alene). Etter at sluttspissene ble slått sammen (WP-A1 `cccd1d7c`, WP-G1b `df0f4602` og denne docs-grenen): typecheck, eslint, `check:containment` og gitleaks (`cc424843..HEAD`) er rene, og de berørte testene (78 filer, 1363 tester, inkludert docs-vaktene) er grønne. Ingen CI er kjørt på GitHub (Actions er ikke slått på i forken).
- **GitHub-kontobytte (D-478, 2026-11-22; blokkeringen fra 2026-11-15 er løst):** GitHub var utilgjengelig fra sesjonen 2026-11-15 til 2026-11-22, og kontoen `tsworkflow` kan ikke lenger skrive (e-postbekreftelse lar seg ikke gjennomføre; `403` på alle pushes). Eieren har flyttet til `FFrollerskis/jarvis-build` (Claude GitHub App er installert); alle 14 grener er pushet, og PR #1-#13 er åpnet der. `tsworkflow/jarvisbuild` er frosset og kun lesbart (remote `upstream`). Eieren har selv merget hele kjeden i GitHub-grensesnittet (PR #1-#14, 2026-11-22; `main` = `9151df14`, ingen åpne PR-er). **Åpent (Q-77, JARVIS-117):** GitHub Actions må slås på av eieren (ingen CI er kjørt ennå), merge-fullmakt og arkitekt-protokoll i det nye repoet, ny credential for Jarvis' GitHub-connector, og kodestandarder som peker på det gamle repoet (WP-A1: bygget, se over).
- **PR-kjeden (merget 2026-11-22):** #1 K → #5 B3 → #6 D3 → #7 B4 → #8 G1 → #9 G2 → #10 G3 → #11 G4 → #12 docs-konsolidering → #13 WP-N1 → #14 D-478 (PR #2 H1, #3 I og #4 H2 ble merget først). Hver PR-gren inneholdt forgjengerne (kjedet med merge-commits; konflikter løst som i prøvekjøringen), så eieren merget #13 og #14 som to-forelder merge-commits i GitHub-grensesnittet, og PR-ene under ble merket som merget fordi grentippene var innlemmet. `main` = `9151df14`; treet er identisk med den lokalt testede N1-tilstanden pluss D-478-dokumentene (docs-vaktene 26 filer/612 tester grønne). **Ingen CI er kjørt på GitHub:** Actions er ikke slått på i forken, så det finnes ennå ingen kjøring på GitHub-runnere. De to test-tilpasningene fra integrasjonen fulgte G2- og G4-PR-ene (`apps/api/test/wpg1-comms-routes.test.ts`, `modules/situations/test/wpg2-autonomy-step-up.test.ts`).
- **Åpne sikkerhetsposter:** JARVIS-111 (step-up-kanalen er klient-påstått; foreslått WP-S1, krever en navngitt D-beslutning og endrer kjerne-autentisering: ikke startet; **oppdatert 2026-12-01: WP-S1 er bygget og merget (D-499, PR #33), `CODE_FIXED (DORMANT)`; `enforce` er eierens handling og S2 gjenstår**), JARVIS-112 (a) og (e) er rettet i WP-G1b (D-480; `NOT VERIFIED` på NAS, oppfølger Q-78), og N1 (JARVIS-101) er nå bygget (WP-N1, D-477, `DORMANT`) men må NAS-verifiseres før Finans-/Verdi-sentrene og modellvendte vision-/helseverktøy slås på; øvrig rest i JARVIS-116.
- **Neste:** slå på Actions i forken og få første CI-kjøring på `main` (de fem kjente sandkasse-feilene kan bestå på GitHub-runnere), Q-77 (merge-fullmakt, Actions, GitHub-credential for det nye repoet), eier-handlingene (`docs/OWNER_ACTIONS_HF1_HF2.md` §7), NAS-verifisering per runbook (K, H0-H2, I, B3, D3, B4, G1-G4; blokk 2-12), `JARVIS_CLAUDE_BUDGET_USD` (anbefalt 95 til kalibrert) etter NAS-verifisering, WP-N1-verifisering (runbook steg 1-8 og 7b-7e) før `JARVIS_RESTRICTED_CONTEXT_GUARD` slås på, og anbefalte smale re-reviewer før aktivering: K (policy-journal), H Finans/Verdi etter N1, I (`real_transport`-bro), G1 (utgående sending), G2 (kritiske handlinger), G4 (autonom ACT).

## AKTIV STATUS – HF1/HF2-byggeprogrammet (D-450, oppdatert 2026-10-10)

- **Mandat:** Tobias' «ja til alle Q» og «ikke stopp før helt ferdig» (D-450): bygg alt som kan kodes i HF1 (Sovereign Autonomy v4.0) og HF2 (Evolution v1.2). Alt som skriver/sletter/betaler/endrer infrastruktur/selvmodifiserer er DORMANT eller bak eksisterende step-up/bekreftelse; selvendring er fortsatt frosset (D-397); `HARD_EXTERNAL_BLOCKER` (credential, betaling, fysisk handling, juridisk aksept) stopper kun den berørte delen.
- **Levende status per punkt:** `docs/CLOSURE_MATRIX_HF1_HF2.md` (bygget / koblet / sovende / ikke bygget, og hva som gjenstår å verifisere). **Ingenting er `VERIFIED` før det finnes et artefakt (kommandoutskrift/host-kjøring) på gjeldende kode.** Siste NAS-observasjon: 2026-10-10, baseline (blokk 0) etter oppdatering til `c0a1f8d`, evidens `docs/evidence/2026-10-10-hf-0-gate.md`: HF1/HF2-porten PASS=5 / WARN=2 / UNKNOWN=0 / FAIL=0 / INFO=6 (migrasjon 086–101 anvendt, alle nye funksjoner AV, ingen hemmelighetsformer i loggene) - ingen rad er `VERIFIED` av dette. Blokk 1 (chat, WARN): fire av fem spørsmål observert, evidens `docs/evidence/2026-10-10-hf-1-chat-observasjon.md` (håndlimt av eier); AI-mesh-status viser «oppfylt» fra trafikk siste 7 døgn (runbookens «0 av 3» var feil forventning, rettet); EV-1 er `PARTIAL` fordi confidence-gate ikke har noen kjøretidsbruker. Evolusjonsrapporten («hvordan utvikler du deg») er også observert uten feil (`docs/evidence/2026-10-10-hf-1-chat-observasjon-2.md`, WARN): 7 OK, 2 trenger oppmerksomhet, 2 ikke målt, 1 sovende; E1 driftsstatus var da IKKE observert (modellen valgte forretningsverktøy). 2026-10-11 (sammendrag `docs/evidence/2026-10-11-hf-1-chat-observasjon-3.md`, WARN): helsetestene ga tilstand for alle 36 konfigurerte tilkoblinger (4 feiler: Slack, Google Sheets, Sentry, Jira); driftsstatus (E1) ble nådd fra chat, men den lokale modellen snudde to fakta; funn ført som Q-57, Q-58 og Q-59 (D-469, eier «ja»), og Q-60 etter eierens spørsmål om PC-/filtilgang (anbefaling: GitHub-baserte kodejobber via job-runneren, blokk 3). GitHub-koblingen er låst til `jarvisbuild` (standard). Byggepausen (D-468) står.
- **Merget til `main` (alt DORMANT/SOVENDE/AV som standard, `NOT VERIFIED` på NAS):** WP-A (D-451), WP-B1/B2 (D-452), WP-C1 job-runner (D-455, #322), WP-C2 backup/off-site/heartbeat (D-453, #310/#317/#323), WP-C3 GitHub App (D-454, #311), WP-C4 Value Center (D-456, #312/#318), WP-D1 kunnskapskilder (D-457, #325), WP-D4 AI Mesh (D-460, #315), WP-F1 finans D-kjede (D-462, #321), WP-H0 kontrollsentre (D-467, #316), WP-D2 Business OS (D-458, #326), WP-E1 skymål og hendelser (D-461, #324), WP-J2 evidens-opptaker (#320) og WP-J3 NAS-port, runbooks og eier-handlinger (#327).
- **Åpne PR-er:** ingen (alt som er bygget er merget; denne dokumentasjons-PR-en #328 er den siste).
- **Byggepause OPPHEVET av eieren 2026-11-14 (D-470; opprinnelig D-468, 2026-10-10):** byggingen er gjenopptatt i rekkefølgen K + H1/H2, I + B3, D3 + G1, G2 + G3, G4; alt nytt er DORMANT/AV og `NOT VERIFIED`, NAS-verifiseringen (blokk 2-12) fortsetter parallelt. Delene (var pauset): WP-D3 Growth-skriving, G1 Comms, G2 Personal, G3 Vision, G4 Situation-broer, K (ledger-rester), I Connector SDK, H1/H2 (7 kontrollsentre), B3 (kostmodell, EV-22/23). D-ID-ene D-459 og D-463…D-466 er reservert til disse.
- **Rettelsene etter hver uavhengig review er IKKE selv re-reviewet.** Anbefalte smale re-reviewer før aktivering: C1 (nekteliste/`diff-tree`/minnegrense, proxy, host-modus-tilbakekall), F1 (lås-nøkkel, DELETE-trigger, re-arm-stien), C4 V2-push, C2 globals-filter, D1 filleser + skyskjerm, D2 (F1-valget, PII-maske), D4 rådsforslag, E1 (step-up, eier-port, WAF-roundtrip), H0.
- **Blokk 2 – backup (NAS, 2026-10-12, [evidens](evidence/2026-10-12-hf-1-ops-runtime-nas.md), håndlimt av eier):** cron-tikk (hvert 15. min som bruker Jarvis, installert med `sudo crontab -u`) kjører; off-site rclone → Google Drive er sha256-bekreftet; statuseksporten er montert i api; `acceptance-ops.sh nas` ga PASS=5 / FAIL=0 / ikke satt opp=3 (exit 3 = IKKE lukket). Gammel nattjobb fjernet. Gjenstår: ekstern heartbeat, RPO/RTO-mål (Q-62), restore-drill fra off-site, Google-token/nøkkel-opprydding (Q-61), chat-test av «Backup»-området.
- **Neste:** NAS er oppdatert og baseline er målt 2026-10-10; fortsett den felles økten fra blokk 1 (`docs/runbooks/VERIFICATION_SESSION_HF1_HF2.md`) og eier-handlingene (`docs/OWNER_ACTIONS_HF1_HF2.md`). Åpent fra baseline: Safety Constitution er ikke signert (C09). Den uspora `writing` (H00) er borte (eier 2026-10-10, ikke lagret som evidens), og chat-måling (C07) er gjort ved blokk 1. Gjenstår i blokk 1 (eier): «driftsstatus» (E1), SQL-svaret for bakgrunnsjobben (Sonnet eller lokal, Q-50), og kryssjekk av verdirapportens tall mot Telegram og Anthropic (ca. 364 av de 372 kr siste 30 døgn ligger i september); deretter blokk 4, 10 og 11 (les-økten) før sandbox-blokkene. Eier-valg 2026-10-10 (D-468): Q-55 og Q-56 besluttet A; Q-48 og Q-54 avtaler eieren selv med Jarvis når temaet blir aktuelt (standardene gjelder).

## AKTIV STATUS – Remediering del 3 av 10 (2026-10-03) – kun observerbare fakta

- **Fase/oppgave:** remediering del 3 («LLM-autoritet, verktøy, prompt injection og godkjenning»). Branch `remediation/03-authority-tool-safety`, **draft-PR, IKKE merget, ikke uavhengig reviewet**. Beslutninger: D-374…D-377, åpne spørsmål Q-47. Del 4 er IKKE startet.
- **Gjort i repoet (kode + tester):** sentralt tool-manifest med invarianter; per-flate verktøysett (målt 38 382 → 602 skjema-tokens/runde); data-envelope med bevart trust; tur-taint + bundne engangs-bekreftelser (migrasjon 066, dashbord «Bekreftelser», `POST /confirmations`); klasse D minimumspipeline som hard port (nøkkel, kjede, postconditions, Telegram-varsling, avstemming); jobbidentitet fra kontrakt + `allowed_tools` i skjema og gateway; credential-binding til eieren + scope-vakt; step-up + vertsallowlist for kontrollflaten; innholdsbasert sensitivitetsruting (chat, råd, uttrekk, critic); reklassifisering + utgående validering; hemmelighetsdeteksjon; Telegram read-only med varig offset. Bevis og ærlig DEFERRED-liste: [`docs/remediation/PHASE_3_GATE.md`](remediation/PHASE_3_GATE.md); funn: [`FINDINGS_LEDGER.md`](remediation/FINDINGS_LEDGER.md).
- **Dette er `CODE_FIXED`/`CONTAINED` i repoet – IKKE `VERIFIED` i runtime** og ingen erklæring om at Jarvis er «sikker mot prompt injection» - kun de testede invariantene.
- **Atferdsendringer for eier (Q-47):** seks klasse D-handlinger er utilgjengelige til kjeden finnes (finans-betaling/refund/capture, Zapier `call_tool`, Outlook `send_mail`); URL-konfig via dashbord krever `JARVIS_DESTINATION_HOST_ALLOWLIST`; privat/helse/finans-innhold går ikke til gratis delt sky; Telegram er read-only.
- **Merget og delvis observert på NAS (2026-10-03):** #227 (del 3) og #229 (worker-hotfix) er på `main`. NAS kjører `04de63b` (inkl. #228): api healthy, worker startet (bekreftet 11:35), migrasjon 065/066 anvendt. Worker krasjet først på manifest-vakten (funnet i drift, rettet i #229). Atferden (bekreftelsespanel, step-up, klasse D-varsling, sensitivitetsruting) er IKKE observert. #228 (allowlist i compose) er merget; `JARVIS_DESTINATION_HOST_ALLOWLIST` er ikke satt på NAS (valgfritt).
- **Besluttet av Tobias (D-378, 2026-10-03):** Q-47(b) - helse/finans er `SECRET_RESTRICTED` (kun lokal modell, usladdet); faktiske hemmeligheter sladdes fortsatt. Observert: `gemma_local` (`gemma3:4b`) er konfigurert og nåbar fra api-containeren; ikke observert: ekte chat-ruting av helse/økonomi. #230 og #231 er merget; NAS (12:14) viser api healthy, worker startet uten feil, Bekreftelser-panelet synlig (tomt).
- **D-379/D-380/D-381 (2026-10-03, merget #233/#234, D-381 i PR):** chat for SECRET_RESTRICTED feilet lukket (fikset); SECRET_RESTRICTED beholder verktøy med nedgradering når lokal modell avviser dem (observert `d380_...` med gemma3:4b; byttet til `llama3.1:8b` som har `tools`); chattens lese-nivå (171 lese-handlinger, kun web_chat, scope bundet i trusted lag, finans ⇒ SECRET_RESTRICTED). Åpent: fast saldo-bane, relevansfiltrering av minne, Neonomics-samtykke ikke verifisert.
- **D-414 (2026-10-07, branch `claude/ev-2-slo`):** «chat først» på lokal modell: bakgrunnsformål (minneuttrekk/sammendrag) venter mens chat pågår (maks 90 s), etter NAS-måling av CHAT-ttft 15-100 s bak EXTRACT. Tester grønne lokalt; `NOT VERIFIED` på NAS. Oppfølging: skille mellom chat og agenter (kravet: kunne fortsette å prate mens en bestilt oppgave kjører som sub-agent).
- **D-415 (samme branch):** chat-svar etter verktøykall på lokal modell: norsk ramme + ferdig `summary_no` i verktøyresultatet, småprat uten verktøy. Tester/typecheck/lint grønne lokalt; `NOT VERIFIED` på NAS. Neste: chat/agent-skille (bakgrunnsagent + varsling tilbake i chat).
- **D-416 (branch `claude/chat-agent-delegation`):** chat og agenter er to løp: `tasks.delegate_background_task`/`get_task_status` (uten bekreftelse i ren eier-tur, med i tainted tur), migrasjon 076, levering tilbake til samtalen + Telegram, UI-jobbkort. Tester grønne lokalt; `NOT VERIFIED` på NAS.
- **D-417 (branch `claude/ev-2-slo-telemetry`):** EV-2: SLO-er (forslag), drift (siste døgn mot uken før), dataskvalitet for minne; `executive.get_slo_report`, nye selvdiagnose-områder, hurtigbane «hvor bra yter du». Ingen ny tabell/migrasjon. Tester grønne lokalt; `NOT VERIFIED` på NAS. Neste: eier godkjenner SLO-mål; deretter neste EV-slice når Tobias sier det.
- **D-418 (branch `claude/ev-3-10-gates`):** EV-3/4/5/7/8/9/10 som rene beslutningsporter (forslag, radar-sikkerhetssone, eval-regresjon, avhengighetsport, utrulling/tilbakerulling, selvhelbredelsesnivåer, minnevedlikehold). Ikke koblet til produksjon; EV-6 ikke bygget (venter UA-0 D-32). Tester/typecheck/lint grønne lokalt. Neste: EV-11+ (utfallslæring, modell-autopilot, personlighet) eller kobling av portene til runtime - når Tobias sier det.
- **D-419 (branch `claude/ev-12-21-gates`):** EV-12/13/14/16/17/19/21 som rene beslutningsporter (modellruting, personlighet, uttrykksstil, ressurs/kost, credentials, vedlikeholdsplan, sikkerhetstilpasning). Ikke koblet til produksjon. Bevisst ikke bygget: EV-6/11/15/18/20/22/23 (planens egne forutsetninger). Neste: koble portene til kjøretiden i små slices (f.eks. EV-5-forslag i endringsregisteret, EV-19-plan i scheduler) - når Tobias sier det.
- **D-420/421/422 (branch `claude/ua-0-runrate-privacy-acceptance`):** UA-0: samlet behandlingsoversikt + DPIA-trigger-matrise med CI-vakt; run-rate-rapport + connector maintenance ledger (migrasjon 077) med dashbord-panel og «hva koster du»; NAS-akseptansescript (`ops/acceptance/nas-ua0-gate.sh`). Tester grønne lokalt; `NOT VERIFIED` på NAS - kjør scriptet der. Ikke bygget: vertsside job-runner (sikkerhetsvalg Q-45), backup-operasjonalisering/off-site/uptime.
- **D-423 (branch `claude/fix-api-zod-prod-dep`):** prod-feil funnet ved første NAS-deploy: `zod` kun i devDependencies i apps/api -> api-containeren startet ikke. Fikset + CI-vakt mot samme feilklasse. NAS må bygges på nytt etter merge.
- **D-424 (branch `claude/chat-fast-delegate-cost`):** første NAS-test funn: småprat arvet verktøy, «hva koster du» og «… i bakgrunnen» avhang av 8B-modellen. Nå: tomt utvalg for småprat, hurtigbane for kostnad og eksplisitt bakgrunnsjobb, `use_tools` standard sant.
- **D-425 (branch `claude/chat-tool-selection-focus`):** arvede verktøy kun når meldingen ikke selv treffer noe; metaklager gir ingen verktøy (fant ved NAS-test: «sjekk github» ga selvdiagnose). Testet lokalt (tool-gateway); CI pågår.
- **D-426 (branch `claude/chat-complaint-with-request`):** klage + forespørsel i samme melding beholder verktøyene; feilede kall i kostnadsrapport viser modell. NAS kjører f99af4b (acceptance 9 PASS/2 WARN/1 UNKNOWN). Åpent: GitHub-lesing fra chat/bakgrunnsjobb svarer ikke på NAS (credential/repo ikke verifisert).
- **D-427 (branch `claude/background-github-read`, draft):** bakgrunnsjobber får GitHub-lesing (PR-er/branches/commits/workflow-kjøringer). Venter på Tobias' eksplisitte ja (utvidelse av tillatelser). Typecheck + 1114 tester grønne lokalt.
- **D-428 (branch `claude/memory-trace-guard`):** minneuttrekk forkaster kandidater som ikke kan spores til eierens siste ytring (assistent-setning lagret som betrodd minne funnet på NAS). 105 minnetester grønne lokalt; `NOT VERIFIED` på NAS.
- **D-429 (branch `claude/github-read-params`):** GitHub-lesing uten feil repo-format: manglende/korte repo-navn løses til eierens repo for de åtte lese-handlingene (årsak til «GitHub avviste innholdet i kallet» i bakgrunnsjobben). 1117 tester/typecheck/lint grønne lokalt; `NOT VERIFIED` på NAS.
- **D-430 (branch `claude/tool-failure-honesty`):** verktøyfeil gir fast, ærlig melding i stedet for modelloppdiktet svar (observert: oppdiktet saldo 123,45 kr etter avvist bankkall). 475 tester i modellgateway/apps-api grønne lokalt; typecheck/lint rene; `NOT VERIFIED` på NAS.
- **D-431 (branch `claude/route-tools-to-sonnet`):** verktøyturer → skymodell (standard Sonnet 5.5, byttbar via `JARVIS_TOOL_TURN_MODEL`), ren prat lokalt, helse/finans alltid lokalt; prisliste rettet (Sonnet 5.5 $2/$10, Haiku 4.5 lagt til). `NOT VERIFIED` på NAS. Måling av modeller på egne meldinger og embeddings til NAS er ikke bygget.
- **D-412/D-413 (2026-10-07, branch `claude/ev-1-self-model`):** EV-1 selvmodell: `executive.get_self_diagnosis` + hurtigbane («hva er galt med deg», «status») med kildebelagte observasjoner, Limitation Registry og metrikk-avledet confidence-gate (kun kjerne; ingen selvrapportert confidence). Backup og watchdog er bevisst UKJENT. Nye tester grønne lokalt (1 789 i berørte områder); `NOT VERIFIED` på NAS. D-413: Tobias ga stående merge-fullmakt (rutine-PR-er, D-192-veien) og ba om større PR-er.
- **D-411 (2026-10-06, branch `claude/ev-0-boot-check`):** EV-0 slice 5: oppstartssjekk (observasjon) av konstitusjon + endringsregister i API-et (`ev0-boot.ts`, logger `ev0_constitution_boot`/`ev0_change_ledger_boot`). Blokkerer ingenting, selvendring forblir frosset (D-397). 8 nye tester grønne lokalt; `NOT VERIFIED` på NAS. EV-0 er ferdig i kode; gjenstår at Tobias signerer + festet fingeravtrykk i NAS-`.env`, og bevis i drift.
- **D-410 (2026-10-06, branch `claude/ev-0-break-glass`):** EV-0 slice 4: break-glass - `ops/break-glass/freeze-jarvis.sh` (eierens nødstopp på NAS-verten, tørrkjøring som standard), vakt-tester som beviser at Jarvis aldri holder eierens nøkkel, runbook. 9 + 6 nye tester grønne lokalt; skriptet `NOT VERIFIED` mot ekte NAS (øv først, se runbook). Gjenstår i EV-0: boot-tilkobling + at Tobias signerer.
- **D-409 (2026-10-06, branch `claude/ev-0-budget-locks`, stablet på D-408/#262):** EV-0 slice 3: budsjettlåser (signerte grenser i konstitusjonen, harde tak i koden, `BudgetLock` fra endringsregisteret, stopper automatiske merger over døgngrensen). 154 tester i modulen grønne lokalt; `NOT VERIFIED` på NAS; dormant. Utkastverdiene må vurderes av Tobias før signering. Gjenstår i EV-0: break-glass + boot-tilkobling.
- **D-408 (2026-10-06, branch `claude/ev-0-change-ledger`):** EV-0 slice 2: append-only endringsregister med hash-kjede (migrasjon 075, `change-ledger.ts`, koblet valgfritt inn i `SelfModificationService`). 137 tester i modulen + migrasjonsvakter grønne lokalt; `NOT VERIFIED` på NAS (migrasjon 075 ikke kjørt der). Dormant. Gjenstår i EV-0: budsjettlåser, break-glass, boot-tilkobling.
- **D-406 (2026-10-05, branch `claude/ev-0-safety-constitution`):** Evolution-programmet (HF2) startet etter Tobias' ordre om å bygge planene én og én. EV-0 slice 1: signert Safety Constitution + endringsklasser E0-E3 (`modules/self-modification/src/constitution.ts`, manifest i `config/evolution/`, offline-signeringsverktøy). Dormant (selvendring er frosset). 47 tester + typecheck grønne; `NOT VERIFIED` i runtime. Venter på at Tobias genererer nøkkel og signerer (runbook `EV0_CONSTITUTION_SIGNING.md`). Gjenstår i EV-0: endringsregister, budsjettlåser, break-glass.
- **D-402 (2026-10-05, branch `claude/gemma-extraction-load`):** NAS-funn: chat gikk til Anthropic (ca. 20 øre/melding) fordi minneuttrekk mot Llama 8B overbelastet Gemma og stengte den ute via helsesporing. Rettet: uttrekk ett om gangen + bakgrunnstidsavbrudd straffer ikke helsen. `NOT VERIFIED` på NAS før deploy og ny `cost_events`-sjekk. Åpent: eierens valg lokal vs. Sonnet; caching/rådgiver for sky-kost.
- **D-404 (2026-10-05, branch `claude/local-streaming`):** rotårsak til at chat aldri gikk lokalt: `gemma_local` manglet `streaming` (adapteren hadde ingen `.stream()`), så D-354 «Gemma først» falt til Anthropic for all streamet chat. Rettet: ekte SSE-strømming i lokal adapter, `streaming` i registeret, reservefall ved Gemma-feil før noe er sendt, tydelig avvisningsårsak i loggen. Enhetstestet mot fake SSE-server; `NOT VERIFIED` mot ekte Ollama. Eierbeslutning: lokal llama 8B (gratis, svakere) vs. Sonnet (ca. 20 øre/melding).
- **D-405 (2026-10-05, branch `claude/voice-settings`):** stemmeinnstillinger (hastighet, uttrykk, pause) i voice-gateway + panel i `voice.html`; Piper-flagg kun ved avvik, fallback til standard hvis binæren avviser dem. Stemmen kan ikke byttes (kun én norsk Piper-stemme); «snakk saktere» via tale ikke bygget (egen oppgave, regel 6). `NOT VERIFIED` mot ekte Piper på NAS.
- **D-403 (2026-10-05, branch `claude/stt-remote-whisper`):** STT mot eierens egen Whisper-server (GPU) med lokal fallback; privat adresse håndhevet i kode. Enhetstestet mot fake server, `NOT VERIFIED` mot ekte server. Krever at Tobias installerer en Whisper-server på PC-en og setter `JARVIS_STT_REMOTE_URL` på NAS.
- **D-401 (2026-10-05, branch `claude/fix-command-voicedot`):** `command.html` TDZ-feil (`voiceDot`) ved oppstart funnet i første nettleser-test mot NAS; rettet og verifisert i lokal Chromium (0 sidefeil, 3/3 flater). Ikke verifisert på NAS før Tobias har hentet og lastet siden på nytt.
- **D-400 (2026-10-04, branch `claude/fix-068-vector-cast`):** NAS-migrasjon 068 feilet (`real[]::text` = `{..}`, pgvector krever `[..]`); rettet med `translate(...)`. Testet kun statisk (embedded Postgres mangler pgvector) - `NOT VERIFIED` før NAS-migrasjonen går gjennom. DB intakt (per-migrasjon-transaksjon). Se D-400 for checksum-merknad.
- **D-432 (branch `claude/anthropic-caching-daycap`):** Anthropic prompt-caching (3 cache-punkter, bruk normalisert, skriving 1,25x) + dagstak for verktøyturer til sky (`JARVIS_TOOL_TURN_DAILY_CAP_ORE`, standard 30 kr; over taket går turen lokalt med synlig merknad). 2 360 tester/typecheck/lint grønne lokalt; `NOT VERIFIED` på NAS (effekten på regningen måles med cost_events etter noen dager).
- **D-433 (branch `claude/executive-queue-owner`):** worker-containeren eier bakgrunnsjobb-køen (valg B, JARVIS-025): API-et drainer ikke lenger `executive`, workeren har `memory.search` og `executive.get_capability_status` (filtrert, minste privilegium). Nødbryter `JARVIS_API_DRAINS_EXECUTIVE=true`. 1 112 tester/typecheck/lint grønne lokalt; `NOT VERIFIED` på NAS (verifiser at en bakgrunnsjobb fullføres og at `executive_queue_owner` logger `worker`).
- **D-434 + D-437 (merget #285 + #288, 2026-10-07):** worker-miljø snevret til `WORKER_CONNECTOR_ENV` (15 variabler) + rettelser etter uavhengig review (modusvariabler, `evaluation_caveat` også i `summary_no`, skjerpet vakt B2). **Q-46 punkt 2 er DELVIS:** workeren beholder Infisical-maskinidentiteten og kan fortsatt lese dashbord-lagrede hemmeligheter (full løsning = separate Infisical-identiteter per tjeneste, eier-handling). `NOT VERIFIED` på NAS.
- **D-435 (Q-44, merget #286):** alle 113 tenant-kryssende FK-er → `(tenant_id, id)`-komposittnøkler (migrasjon 078–081; gjenbrukbare `jarvis_scope_fk`/`jarvis_scope_fk_named`, pre-flight som lister alle kryss-tenant-rader, baseline tom, vakt dekker også koblingstabeller uten `tenant_id`). Review fant og fikk rettet: `incident_diagnosis_evidence` uten `tenant_id` (081), RLS-regresjon (minne-rom-isolasjon beholdt), erasure-dekning, falsk FAIL i akseptanseskript. Migrasjonene feiler høyt ved boot hvis en rad faktisk krysser tenant. `NOT VERIFIED` på NAS.
- **D-436 (merget #287, DELVIS):** alle leverandørkall i `modules/tool-gateway/src` via `guardedFetch` (Infisical 5 s, browser 30 s, standardport godtatt, rekursiv vakt). **DEFERRED:** finans-, growth-, self-modification-, embedding-, trace- og voice-transportene bruker fortsatt rå `fetch` (listet i D-436).
- **D-438 (JARVIS-025, merget #289 + review-rettelser i #286):** infra-modus (NORMAL/DEGRADED/PAUSED) delt mellom API og worker via `owner_control_state`, lest LIVE av `PolicyGateway` (første pollede cache-versjon ble forkastet etter review), strengeste-av lokal/delt, fail-closed ved lesefeil, kun eier, `/infra/status` med `infra_mode_in_sync`. **DEFERRED:** per-prosess rate-limit-teller (opptil 2x i verste fall) og per-prosess connector-helse. `NOT VERIFIED` på NAS.
- **D-439 (merget #291):** modellmåling (bake-off) på eierens egne meldinger - VERKTØY, **ingen måleresultater**; D-431-valget er fortsatt umålt. **D-440 (Q-46 punkt 7, merget #292):** CSP uten `style-src-attr 'unsafe-inline'`; verifisert i Chromium (0 brudd, kontroll utløser brudd), dynamisk innhold ikke sett rendret.
- **D-451 (WP-A, branch `claude/wp-a-q-code`, 2026-10-09):** koden for Q-53 A, Q-52 A, Q-51 D, Q-50 B og #228 (chattens minnesøk-skjerm). Én uavhengig adversariell gjennomgang fant 11 punkter (bl.a. at skyvarianten slapp oppfølginger uten stikkord til Sonnet og at en lokal verktøyrunde kunne mate skyen i neste runde); alle er rettet eller bevisst avgrenset i D-451: halen holdes utenfor, kommende forpliktelser i minneblokken følger treff-regelen, minneblokken klassifiseres som tekst (+ nattlig `memory-resensitize-sweep`, `report` som standard), `localStickiness` i verktøyløkken, D-380-fallback for alle lokale forsøk, falske «helse»-treff i Jarvis' egen driftsprat fjernet, ReDoS i hemmelighetsskanningen og PIN-former. Tester: se D-451; `NOT VERIFIED` på NAS (krever nytt bygg). **Eierhandling ved verifisering:** se `memory_resensitize_sweep_done` i loggen og sett `JARVIS_MEMORY_RESENSITIZE=apply`.
- **D-450 (2026-10-09, Tobias direkte i chat):** «Ja til alle Q» + «bygg alt i HF1 og HF2, ikke stopp før helt ferdig». Anbefalt alternativ på alle Q-er med anbefaling (Q-53 A, Q-52 A, Q-51 D, Q-50 B, Q-48 C nå); leverandør-/nøkkel-/fysiske valg er IKKE besvart av et generelt ja. Byggeprogram i rekkefølge: WP-A Q-kode → WP-B HF2-rester → WP-C…G HF1-gap → WP-H/I kontrollsentre og Connector SDK → WP-J/K verifiseringspakke. Alt nytt som skriver/betaler/endrer infrastruktur bygges sovende eller bak step-up; selvendring forblir frosset. Styring: [`CLOSURE_MATRIX_HF1_HF2.md`](CLOSURE_MATRIX_HF1_HF2.md) (bygget/koblet/sovende/ikke bygget + hva Tobias må gjøre). Ingenting er VERIFIED på NAS.
- **D-449 (Q-50, eierens ja 2026-10-08; PR #305 MERGET som `9590a9b`, CI grønn på HEAD `c09ef48`):** delegerte bakgrunnsjobber MED verktøy bruker chattens skyrute (Sonnet 5.5, samme dagstak 30 kr). Fire uavhengige gjennomganger: de tre første fant seks HØYE hull (verktøyresultater med `special`/helse-minne til skymodellen; en eier-godkjent bekreftelse omgikk «lokalbetjent tur forblir lokal»; hurtigbanen ignorerte historikk og «kun lokale modeller»; minnetreff via relasjon/versjoner uten sensitivitet; hurtigbanen ignorerte verktøyutvalgets finansnivå D-381, provider og minnemetadata) pluss svakere funn; den fjerde (snever) fant ingen HØY/MIDDELS, men tre LAVE tilfeller der hurtigbanen var løsere enn chatten (frasen midt i en ruteinstruksjon, linjeskift, en leveringsmelding som forskjøv vinduet) og én stille nedgradering - alle rettet og testet. Hurtigbanen og chatten deler nå SELVE ruteberegningen (`resolveTurnRouting`), låst av en paritetstest over produksjonens verktøyoverflate og en differensialtest (66 600 vurderinger, hurtigbane-sky ⇒ chat-sky, 0 brudd; reviewerens egen kjøring på 233 100 vurderinger: 669 brudd før rettelsene, 0 etter). I tillegg: skjerming av minnetreff på skyruten (positivt trygt, ellers tilbake), fail-closed opphav, minnerom/tittel/finansintensjon i klassifiseringen, `POST /tasks/submit` avviser det interne flagget, skriveren regner om sensitivitet ved oppdatering, egen bryter `JARVIS_JOB_TOOL_TURN_MODEL`. Lokal fallback FØR første verktøy, aldri etter; `route` i resultatet og `d449_job_tool_route` i loggen. Mutasjonssjekker: 57 manuelle kjøringer (runde 1-3) + 11 (runde 4), hver ga rød test; skript og utdata er ikke arkivert i repoet - testene er det gjenkjørbare beviset. **Ærlig begrensning (Q-52, venter på Tobias):** «økonomi/helse lokalt» gjelder bare stikkordene klassifiseringen kjenner (bestemte former som «legen» og ord som «helse», «tannlege», «skatten» slipper gjennom, i chatten også), og kun minnetreff skjermes strukturelt. **Nytt (Q-53, venter på Tobias):** D-431s «kun minne forblir lokalt»-unntak treffer aldri i produksjon, så nesten all chat som ikke er småprat går til Sonnet. Chattens skyrute-minnehull er ikke rettet her (egen oppfølging). `NOT VERIFIED` på NAS (krever nytt bygg: `git pull`, bygg i bakgrunnen, gjenta chat-test 3 og 4, se `docs/runbooks/NAS_UPDATE_2026-10-07.md`). Repo-låsing (Q-50 B) er ikke gjort. **Neste (ingen eierbeslutning nødvendig):** skjerm minnesøk-resultater også på chattens skyrute (egen PR, gjenbruker `cloud-tool-screen.ts`). **Venter på Tobias:** Q-51, Q-52 (anbefaling A), Q-53.
- **D-448 (Q-49, eierens ja 2026-10-08):** `gjeld` og `bic` i sensitivitetsklassifiseringen fanger ikke lenger «gjelder/gjelde/gjeldende» og «bicycle» (som tvang verktøyturer til den lokale modellen); gjeld/gjelden/gjeldsbrev, BIC og alle øvrige økonomiord er uendret. 38 tester i filen (9 røde mot gammelt mønster). Restene (helseord i programvarebruk, «hold utenfor»-alternativet) er Q-51. `NOT VERIFIED` på NAS.
- **NAS-oppdatering 2026-10-08 (utført av Tobias utenfra via Tailscale, `main` = `6362896`; observert, ikke bare forventet):** backup (cron har kjørt 7. og 8. okt kl. 02:17; manuell ekstra tatt), `git pull`, bygg i bakgrunnen, `migrate`/`db-bootstrap` Exited (0), migrasjon 080-084 øverst i `schema_migrations`, `executive_queue_owner: worker`, `tool_turn_route` Sonnet 5.5 med dagstak 3000 øre, `jarvis-worker started` uten `drain_error`; akseptanseport **10 PASS / 2 WARN / 0 UNKNOWN / 0 FAIL** (WARN: C08 1 av 28 lokale kall feilet, årsak ikke undersøkt; C09 konstitusjon usignert, kjent). Enhetsinnrullering i ny nettleser virket via `migrate`-tjenesten. Chat-test 1 (hei), 2 (GitHub: ekte PR #301 og issue #68) og 5 (e-post) OK. **Test 3 ga et uleselig svar:** kjørte på `llama3.1:8b`, ikke Sonnet (`cost_events`) - sensitivitetsregelen D-378 utløst av ordene «saldoen» og «gjelder» i Jarvis' forrige svar (D-384-vinduet). **Test 4 (bakgrunnsjobb) endte ærlig med GitHub 404:** delegerte jobber har `paid_models_allowed: false` (D-416) og kjører på 8B-modellen. Eieren sa ja til **Q-49** (D-448, merget #304) og **Q-50** (D-449, delegerte verktøyjobber via Sonnet-ruten). **Ikke observert:** runbook 4b (infra pause/resume), 4c (daglige jobber, tidligst et døgn etter), env-probe for GitHub-nøkkel i api vs worker, test 4 på nytt.
- **D-447 (PR #303):** synlig merknad og logglinje når en verktøytur tvinges lokalt av sensitivitet (regelen er uendret); 11 nye tester; `NOT VERIFIED` på NAS. I PR #302: `ops/nas/enroll-device.sh` (innrulleringskommando som virker i compose-oppsettet), ærlig evidensmelding i akseptanseporten (skrev «Evidens skrevet til» selv når filen ikke kunne skrives) og runbook-observasjoner. Q-49 (rett `gjeld`/`bic`-mønstrene): eieren sa ja 2026-10-08, se D-448.
- **D-441 + D-444 (merget #295, 2026-10-08):** streaming holder `usage`/`finish` tilbake til utfallet er klassifisert (tomt/avkortet svar gir retry, neste kandidat eller en ærlig feil, aldri en stille suksess); uavhengig gjennomgang fant og fikk rettet avbrudd som ble ignorert i retry-banen og konsument-feil som ble feilklassifisert som leverandørfeil; tomt lokalt svar faller nå tilbake til vanlig ruting (kan gi skykostnad, sensitivitetsreglene uendret). 407 + 46 tester grønne lokalt, CI grønn; `NOT VERIFIED` på NAS.
- **D-442 + D-443 (merget #296, 2026-10-08) + D-445 (merget #298):** 17 daglige jobber forkastet tenant-feil (dagen ble «fullført» uten retry); nå kaster de etter at alle tenants er forsøkt (retry 1/5/15 min, `last_error`), morgenbrief som uteble prøves på nytt, heartbeat for lange kjøringer, minneretensjon per dag, og feil vises i «Hva er galt med deg?» (`scheduled_jobs`) og morgenbriefen (kun eier). **Funnet:** Gmail/Kalender-sveipene kjører som `system` og kan ikke bruke eierens credentials (Q-48). D-445: PC-avhengige nattjobber (reembed/minneretensjon) er best effort i jobbstatusen (DEGRADED, aldri DOWN/morgenbrief). 265 testfiler grønne lokalt, CI grønn; `NOT VERIFIED` på NAS.
- **Gjenstår av Q-46 (kan ikke gjøres uten ekte container/NAS):** seccomp-trimming, egen egress-proxy-container. **Venter på Tobias:** oppdater NAS (sjekkliste `docs/runbooks/NAS_UPDATE_2026-10-07.md`, nå inkl. punkt 4c), beslutt Q-48 (identitet for planlagte Gmail/Kalender-jobber) og Q-47f (samtykkekontroller, JARVIS-084), kjør chat-testene, `gemma_local`-spøkelseskostnad-spørringen, kjør modellmålingen, Q-45a/b, signering av konstitusjonen, backup-mappe/off-site, Q-43-dokumenter.
- **D-399 (2026-10-04, branch `claude/model-advisor`):** Modellrådgiver - riktig MODELL per oppgave: per-kall modell i Anthropic/OpenAI/Gemini-adapterne, modellkatalog med trinn, heuristisk rådgiver, billigst-som-holder-utvalg, **shadow som standard** (logg `model_advice`), `active` via `JARVIS_MODEL_ADVISOR`. Dyre modeller (Opus/Fable/Haiku) er ikke valgbare før eier har bekreftet pris (`JARVIS_MODEL_PRICING`). Jev-lignende ekstern rådgiver ikke bygget.
- **D-394 (2026-10-04, branch `claude/remediering-6`, stablet på `claude/remediering-base`):** Del 6 (sikkerhet/hemmeligheter/sporbarhet): ingen `spawnSync` i produksjonsstier (asynkron `execProcess`/`execFile`), audit-korrelasjon (`task_id`/`trace_id`/`actor_kind`/`process`, migrasjon 072), webhook-hemmeligheter og Telegram-poller via den delte SecretProvider-kjeden, sentral redaksjon i driftstekst/evidens/artefakter. **Verifisert/ikke verifisert/DEFERRED:** se D-394 og ledgeren (023, 054, 056, 069 = `CODE_FIXED (delvis)`).
- **D-397 (2026-10-04, branch `claude/remediering-9`, stablet på `claude/remediering-base`):** Remediering del 9 - selvmodifikasjon: godkjenning og merge bundet til commit-SHA (migrasjon 069), kill switch/connector-freeze som påkrevd kontroll-port, revisjon av alle beslutninger (strict før merge), paginert filliste, CI fra statuser + check-runs for eksakt SHA (JARVIS-042 `CODE_FIXED` i modulen; wiring fortsatt FROSSET - Tobias avgjør opphevelse). JARVIS-052 forblir `CONTAINED` (`BLOCKED_EXTERNAL`: egen GitHub-identitet for barnet, deaktiver PC-oppgaven, roter PAT). JARVIS-088 `CODE_FIXED` delvis: tidsavbrudd på alle gh/git-kall. Del 4–8 er IKKE utført (bakgrunnsarbeiderne stoppet på kreditt-grensen før de leverte noe).
- **D-395 (2026-10-04, branch `claude/remediering-7`, stablet på `claude/remediering-base`):** Del 7 (drift/datalivssyklus/konfigurasjon): migrator med lås + sjekksum + plan (075), oppbevaring/indekser/logg-rotasjon (074, migrasjon 073), erasure-kaskade + dekningsvakt (030, migrasjon 074), ruting/råd-defekter (078), vekst-KPI (083), konfig-drift-test + videresending (092), én budsjettkilde + varselgrense + varsel-nedkjøling (039). `CODE_FIXED` (delvis), ingenting `VERIFIED` (ingen runtime mot NAS/leverandører). Åpent/DEFERRED og `BLOCKED_EXTERNAL`: se D-395 og FINDINGS_LEDGER (down-migrasjoner, backup-før-migrasjon, retensjon av revisjon/hendelser, erasure-inngang, signert budsjett-godkjenning, annonsesynk, SOPS).
- **D-392 (2026-10-04, branch `claude/remediering-4`, stablet på `claude/remediering-base`):** Del 4 (dataintegritet verktøykjede + finans): reserve-then-execute-ledger i `ToolGateway` (migrasjon 070, ingen forbindelse holdt over leverandørkall), kanonisk idempotency-nøkkel, trygg retry/tidsavbrudd (GitHub/GCE/Zapier + alle fem finanstransporter), finans-innsending/refund/capture/cancel utenfor radlås, riktig Stripe/Vipps webhook-tilstandsmaskin, dødbrev-reprosessering, bigint-beløp som tall, ærlig readback, idempotens-konflikt. **Verifisert:** embedded-Postgres-tester (tool-gateway 99 filer/1262 tester, finance 23/463), typecheck hele monorepoet, eslint. **Ikke verifisert:** ingen kjøring mot ekte leverandør/NAS (alt `CODE_FIXED`, aldri `VERIFIED`). **DEFERRED:** se D-392.
- **D-398 (2026-10-04, branch `claude/remediering-10`, stablet på `claude/remediering-base`):** Del 10 (styring/testsannhet/rest): vakuøse tester fjernet + vakt (029), infra-journal idempotent/nøkkelkollisjon (094), Oslo-dato/Fiken-token-cache/ILIKE-escape (097), Telegram i behandlermatrisen (087), ADR-001-bannere (100), ConsentPurpose-drift-vakt (084), worker-timeout-tak (099). **Ikke gjort:** 098 (BLOCKED_EXTERNAL), samtykke-standarder (NEEDS_TOBIAS), eier-modus-e2e, kontraktversjon-uforanderlighet (migrasjon). Ingenting `VERIFIED` mot runtime.
- **D-396 (2026-10-04, branch `claude/remediering-8`, stablet på `claude/remediering-base`):** Del 8 (forretningsdomener/kunnskap/spøkelser): situasjonsmeldinger med tak og policy-merge (085), support-livssyklus med idempotent re-levering/svar (046), open-loop-sortering/operatør-lukking/kroner/confidence (082/045), `business.find_*`/`get_customer_overview` (049), Gmail/Calendar-paginering + token-cache (047 fase A), synlig tom tenant-katalog (044), ærlig jobbkvittering (062), config i imaget (057), helse fail-closed + fake-vakt (093/096), kunnskapssync med SAVEPOINT/partiell listing/modellfilter (032/031). **Ikke gjort:** 068 (venter på #248), 081 (macOS), synk-cursorer/space-UNIQUE (migrasjon), NAS-/pgvector-verifisering. Ingenting `VERIFIED` mot runtime.
- **D-393 (2026-10-04, branch `claude/remediering-5`, stablet på `claude/remediering-base`):** Del 5 (prosesser + modellruting): helse med gjenoppretting, bokføring isolert fra leverandørfeil, ærlig capability-registry, avbrutte strømmer, ekte `/health`/`/ready`/`/live` (api + voice), scheduler-retry (migrasjon 071), lease-fornyelse + drain uten overlapp, watchdog under RLS med sjekk-tidsavbrudd, begrenset policy-audit. **Verifisert:** 199 testfiler / 2679 tester (tasks, watchdog, policy, model-gateway, provider-adapters, api, voice-gateway, tool-gateway; embedded Postgres), typecheck monorepo, eslint. **Ikke verifisert:** ingen runtime mot ekte leverandør/NAS. **DEFERRED:** 025, deler av 027/033/040/041, se D-393.
- **D-391 (2026-10-04, branch `claude/remediering-base`, stablet på `claude/voice-v2`):** Remediering del 4–10 definert fra ledgerens TASK-tagger (del 4 DI-01/02 verktøykjede+finans · del 5 REL/DI-04/05 prosesser+ruting · del 6 SEC/OPS-02 hemmeligheter+sporbarhet · del 7 OPS/DI-03 drift+datalivssyklus · del 8 BIZ/ARCH/MEM-02 domener+spøkelser · del 9 selvmod/#68/PC-worker · del 10 GOV+restfunn). Én branch `claude/remediering-N` og draft-PR per del; alt som krever Tobias hoppes over og listes som BLOCKED_EXTERNAL.
- **D-390 (2026-10-04, PR `claude/voice-v2`, stablet på `claude/tools-v2`):** Tale v2 - adaptiv VAD-terskel (støygulv, maksturlengde), pre-roll 300 ms, 64 ms-rammer fra klienten, whisper-tråder/-prompt, TTS-forhåndshenting (én foran), fyllord «Et øyeblikk.» ved treg modell, talt verktøystatus, riktig avspillingsrate per TTS-adapter (piper 22 050), norsk TTS-normalisering (prosent/kroner/klokkeslett/forkortelser/URL/emoji), JARVIS-079 lukket i kode (VAD per sesjon, ingen zombie-tur etter frakobling, barge-in stopper verktøyløkka). Hele voice-gateway- og model-gateway-suiten grønn. Ikke live-verifisert med ekte mikrofon/whisper/piper.
- **D-389 (2026-10-04, PR `claude/tools-v2`, stablet på `claude/connectors-v2`):** Charlies verktøybruk v2 - utvalget forstår hverdagsnorsk for alle tjenester (hjemmet, drift, kontrakter, n8n, Sentry, CRM ...), navngitt tjeneste prioriteres, oppfølgingsspørsmål arver tjenesten fra eierens forrige meldinger, hvert mislykket verktøykall bærer en norsk forklaring med `retry`/`fix_location` (nøkkel mangler → Integrasjoner, fryst → eierkontroller, osv.), katalog med hverdagsord, prompt som sier «bruk verktøyene aktivt», web_chat-grenser hevet til 12/4000/5 runder. 971/971 tool-gateway- og 596/596 api-tester grønne. Ikke verifisert mot ekte modell.
- **D-388 (2026-10-04, PR `claude/connectors-v2`, stablet på `claude/ui-v2`):** Tilkoblinger v2 - OAuth-refresh med cache for Dropbox og Microsoft Graph (OneDrive/Outlook; roterte refresh-tokens persisteres til Infisical), Spotify-rotasjon persistert og client-id/-secret via secret-kjeden, Vercel full D-41-kapabilitet (prosjekter, deployment, env-nøkler, upsert_env, promote/rollback/cancel, teamId), ekte Home Assistant-transport med eier-konfigurert romkart (JARVIS-061 lukket i kode), Dropbox upload/download, n8n deactivate_workflow. Nye handlinger i Charlies lese-/handlingsnivå. 961/961 tool-gateway-tester grønne. DEFERRED med grunn: Telnyx read_messages, Playwright-mutasjoner, Vercel redeploy. Ikke live-verifisert mot noen leverandør.
- **D-387 (2026-10-04, PR `claude/ui-v2`, stablet på `claude/memory-v2`):** UI v2 - alle fire sider i `apps/web/` lagt ut på nytt med felles design-språk: skall med sidepanel/delt visning/hurtigtaster/live statuslinje (postMessage fra iframene, origin-sjekket), chat med stopp-knapp (ekte abort), prøv igjen, rikere markdown og sessionStorage-visning, tale med ekte lydnivå i orben, live partial-transkript og målt svartid, dashbord med statusstripe/seksjonsnav/tellere/auto-oppdatering. Identitets-/grant-/lydlogikk uendret; 123/123 wiring-tester grønne; headless-Chromium-skjermbilder mot stub-data. Ikke verifisert på NAS. Første av fem deler i Tobias sin ordre (UI → tilkoblinger → verktøybruk → tale → del 4–10).
- **D-386 (2026-10-04, PR, pågår):** Minne v2 - lokalt semantisk vektorrom (Ollama/bge-m3, sky avvist), modellbevisst `memory_vectors`, ELLER-fulltekst + nøkkelord + RRF + viktighet/ferskhet over items/episoder/sammendrag, tokenbudsjett, eierprofil, innholdsbasert sensitivitet. Slice A (vektorrom/gjenfinning), B (uttrekk/skrivevei v2: episoder, hendelsestid, negasjon, konfidensgate, gating) og C (profil, lesbare LLM-sammendrag, prompt, eval-skript) ferdig lokalt i samme PR. Ikke verifisert på NAS; krever `ollama pull bge-m3` + `JARVIS_EMBEDDING_PROVIDER=ollama` for semantikk.
- **D-384 (2026-10-03, PR):** minnefiltrering - helse/special-minne kun ved direkte treff, gamle sensitive historikkmeldinger sendes ikke med i stedet for å låse samtalen lokalt; `contextWithMeta` koblet i `main.ts` (var ikke i drift før). Ikke verifisert på NAS.
- **D-382/D-383 (2026-10-03, PR):** chattens handlingsnivå (154 B/C-handlinger, alltid utførende eier-godkjenning via /confirmations, migrasjon 067), katalog + spilleregler i systemprompten hver tur, muntlig talestil, nytt chat-UI med bekreftelseskort, restylet tale-side. Ikke verifisert på NAS.
- **Operatørhandlinger:** sett `JARVIS_DESTINATION_HOST_ALLOWLIST` hvis URL-refs skal lagres; roter Infisical-nøklene som ble limt inn i chat (Q-47e); migrasjon 065/066 kjøres ved neste migrate.
- **Neste oppgave:** uavhengig arkitekt-review av del 3; Tobias svarer på Q-47; del 4 først etter eksplisitt ordre.

---

## (HISTORISK) Remediering del 2 av 10 (2026-10-02) – kun observerbare fakta

- **Fase/oppgave:** remediering del 2 («nettverk, autentisering, enheter, secrets og isolasjon»). Branch `remediation/02-identity-network-isolation` (**stablet på `remediation/01-containment-baseline` / PR #218 – del 1 er IKKE gjennomgått eller merget**), **draft-PR, IKKE merget**. Beslutning: D-364. Del 3 er IKKE startet.
- **Gjort i repoet (kode + tester, kjørt lokalt mot ekte Postgres/Chromium/git):** alle kontrollruter bruker server-verifisert grant (identitetsfelt i body = 400, manglende grant 401, ugyldig/revokert 403); permanent enhetsrevokering; godkjenninger v2 bundet til tool/action/parametre/tenant/person/approver/utløp/nonce; Ed25519-validering; én aktiv sesjon per person (unik indeks); browser-gateway med tjeneste-token + egress-proxy + egen kontekst per kall + ikke-root/sandbox-krav; executive shell-gren fjernet og jobb-container-grensesnitt som feiler lukket; per-tjeneste secrets (ingen `env_file`), egne DB-roller for Infisical/Langfuse, ikke-root + `cap_drop ALL` + read-only; git-credential kun til github.com + allowlistet repo; én validert eier-identitet (ingen `person-tobias`); `jarvis_definer` eier alle SECURITY DEFINER-funksjoner; RLS-/FK-invarianter; nonce-CSP; sentral URL-sikring. Detaljer og bevis: [`docs/remediation/PHASE_2_GATE.md`](remediation/PHASE_2_GATE.md), status per funn: [`FINDINGS_LEDGER.md`](remediation/FINDINGS_LEDGER.md).
- **Dette er `CODE_FIXED`/`CONTAINED` i repoet – IKKE `VERIFIED` i runtime.** Ingen Docker-daemon, NAS, Swift-verktøykjede eller GitHub App i sandbox: ikke-root/read-only/seccomp/Chromium-sandbox i kjørende containere, live-DB-migrering (063/064, nye roller), Infisical/Langfuse under nye roller og Swift-klienten er IKKE kjørt.
- **NAS-redeploy (2026-10-02, observert via Tobias sine utskrifter):** 063/064 migrert, ikke-root/read-only/cap_drop/seccomp/roller/401-sjekker observert OK. Tre funn rettet i repoet: Infisical-skjema-eierskap (`66236c3`), seccomp-sti (`6b716e3`), Chromium-sandbox krever `SYS_CHROOT` (D-365, målt med isolerte prober). D-365 redeployet og bekreftet på NAS (`08ec679`): `browser-gateway` healthy (`/health` ok), `CapAdd=[SYS_CHROOT]`, Infisical 200. Gjenstår kun det som er listet som «fortsatt IKKE verifisert» i PHASE_2_GATE §5a.
- **D-367 (egen branch `claude/memory-propose-quarantine`, stablet på del 2, IKKE merget):** `memory.propose` → karantene + dashbord-godkjenning via `/memory/proposals`; modellflaten er nå 5 lese-handlinger + 1 karantene-skriving. Testet i repoet (ekte Postgres for karantene-semantikken); IKKE verifisert i kjørende stack ennå.
- **D-369 (egen branch `claude/memory-autoapprove` fra `main`, IKKE merget):** minner eieren uttrykkelig ber om («husk at …») auto-godkjennes deterministisk; modellens egne forslag og alt uten dekning i eierens melding forblir i karantene. Testet i repoet (ekte Postgres) og observert live på NAS 2026-10-02 (auto_approved-kjeden for `tobias.familie`); modellens eget forslag → karantene er ikke observert live ennå.
- **Operatørhandlinger før redeploy (`BLOCKED_EXTERNAL`):** sett i NAS-`.env`: `JARVIS_TENANT_ID`, `JARVIS_OWNER_PERSON_ID`, `JARVIS_OWNER_NAME` (api/worker/migrate nekter ellers å starte), `INFISICAL_DB_PASSWORD`, `LANGFUSE_DB_PASSWORD` (≥24 tegn a-zA-Z0-9), `JARVIS_BROWSER_GATEWAY_TOKEN_SECRET` (≥32 tegn), `JARVIS_GIT_ALLOWED_REPOS`. Kodejobber feiler lukket til en vertsside runner finnes (Q-45).
- **Gjenstår/DEFERRED:** Q-44 (≈113 tenant-kryssende FK-er, baseline låst), Q-45 (job-runner, GitHub App, non-extractable nettleser-nøkkel, `memory_items`-unikhet). Del 1-blokkeringene (backup/NAS-baseline, PC-worker, branch protection) er uendret.
- **Merge-status (2026-10-02, observert på GitHub):** #218 (del 1) er merget til `main` (`4b33bdf`). #219 (del 2) ble merget inn i `remediation/01-containment-baseline` (`6c005c5`) og #220 (memory.propose, D-367) inn i `remediation/02-identity-network-isolation` (`0b1bc11`) - **del 2 og memory.propose er IKKE på `main` ennå**; en egen PR fra `remediation/02-identity-network-isolation` til `main` er åpnet (draft). Arkitekt-review (D-368): #218 APPROVE; #219 CHANGES_REQUESTED → rettet i `1a3dd38` (P1 `owner_person_id`, P2 WebRTC, P3-ene), men rettelsene og memory.propose er IKKE uavhengig re-reviewet. NAS kjører del 1+2 på `1b38e46` (ikke rettelsene/memory.propose).
- **Neste oppgave:** kort uavhengig re-review av `remediation/02-identity-network-isolation` (HEAD `0b1bc11`) → `ARCHITECT_MERGE_APPROVED` i issue #68 → merge til `main` → NAS følger `main`. Del 3 starter først når Tobias leverer del 3-ordren (omfanget finnes ikke i repoet: ledgeren har bare «ikke tildelt»-rader; PHASE_2_GATE §6 nevner taint-gate/ubetrodd innhold, bekreftelsesmodell for utvidet verktøyflate, kostnads-/budsjettgrenser og øvrige `OPEN` funn).

---

## (HISTORISK i denne økten) Remediering del 1 av 10 (2026-10-01)

- **Fase/oppgave:** remediering del 1 («containment + baseline + sporbar prosess»). Branch `remediation/01-containment-baseline`, **draft-PR, IKKE merget**. Basert på audit av `35075a2` (JARVIS-001…100). Del 2 er IKKE startet.
- **Gjort i repoet (kode + tester, kjørt lokalt/CI):** modellflate = eksplisitt lesende 5-handlingers allowlist (api + worker, boot-sjekk feiler lukket); executive `command` avvises; `/worker/tick` og `/tools/critical-demo` kun bak test-flagg; selvmodifikasjon og issue-#68-worker frosset; voice rå-lyd-dump fjernet som standard + test-adaptere feiler lukket; eksplisitt pris for alle providere (`gemma_local`=0); admin-/DB-porter på 127.0.0.1 og images pinnet til digest (`docker compose config`-bevis i `docs/remediation/PHASE_1_GATE.md`); ugyldig env = oppstartsfeil; `pnpm check:containment` i CI; host-akseptansescript krever eksplisitt samtykke.
- **Dette er CONTAINMENT, ikke lukking.** Underliggende funn (autoritetsmodell, taint-gate, bekreftelse m.fl.) er IKKE fikset; status per funn: [`docs/remediation/FINDINGS_LEDGER.md`](remediation/FINDINGS_LEDGER.md).
- **Ikke kontrollert (kunne ikke nås fra denne økten):** faktisk deployet commit/image og kjørende porter på NAS, PC-worker, backup/restore mot ekte data. Se [`BASELINE.md`](remediation/BASELINE.md) (operatørkommando: `ops/remediation/collect-runtime-baseline.sh`).
- **Backup (JARVIS-007): `BLOCKED_EXTERNAL`.** Verktøy + runbook er ferdig og bevist mot lokale Postgres-klynger; ingen restore fra NAS er kjørt, så backup er IKKE verifisert. Se [`BACKUP_RESTORE_RUNBOOK.md`](remediation/BACKUP_RESTORE_RUNBOOK.md).
- **Blokkeringer (krever Tobias/host):** NAS-baseline, første ekte backup + restore + kopi utenfor NAS, Infisical-nøkkel-escrow, deaktivering av PC-worker/schtask + PAT-rotasjon, branch protection/required review, anvendelse av fantomkostnad-kompensasjon, sletting av eksisterende voice-dumper, Q-43 (HF6 mangler → `MISSING_GOVERNING_INPUT`). Full liste: [`PHASE_1_GATE.md`](remediation/PHASE_1_GATE.md).
- **Motsagte påstander:** `LIVE-PROVEN`/`VERIFIED`-påstander under (og i `SOVEREIGN_GRADUATION_MATRIX.md`/`RUNTIME_GATES.md`) som audit-funnene motsier er merket `CLAIM_DISPUTED_BY_AUDIT` eller dekket av banner. **Alt under denne seksjonen er HISTORISK logg per slice, ikke gjeldende status** (ADR-001, JARVIS-059/100).
- **Neste oppgave:** Tobias/arkitekt gjennomgår PR og `PHASE 1 GATE`; deretter del 2 etter eksplisitt ordre. Dokumenthierarki: [`ADR-001`](remediation/ADR-001-dokumenthierarki.md).

---


**MERGET under D-192 (2026-10-01, commit `35075a2`): PR #217 (D-362 voice-gateway/Tailscale
portkollisjon-fiks).** CI grønt (gitleaks/windows-git-auth/build-test, inkl. én ruled-out-as-unrelated
flake i `embedded-postgres-port-lease.test.ts` bekreftet via én re-run), `mergeable_state: clean`, ingen
åpne review-tråder, to-forelder `merge_method=merge`. Branch resatt til `origin/main`. Denne fiksen var
TIDLIGERE kun pushet til feature-branchen ved en feil fra Claude sin side (ikke merget) - Tobias sin
forrige `git pull origin main` fant derfor korrekt "Already up to date" men INNEHOLDT IKKE fiksen; dette
er nå rettet. **Neste steg for Tobias:** `git pull origin main` + `docker compose -f
infra/local/docker-compose.yml up -d --build` på nytt (denne gangen inneholder `main` faktisk D-362), så
verifiser `docker port local-voice-gateway-1` (forvent `127.0.0.1:3020->3020/tcp`) og `curl -s
http://127.0.0.1:3020/health`, og til slutt et ekte taleforsøk via Tailscale-URL-en eller `/`-sidens
Tale-fane. Se D-362 i DECISIONS_AND_ASSUMPTIONS.md.

**Oppdatert 2026-10-01 - D-362: live NAS-redeploy-funn under D-361-testing, port-fiks pushet.**
Tobias kjørte selv `git pull` + `docker compose up -d --build` på NAS-en for D-358/D-360/D-361.
To problemer dukket opp, begge løst i chat: (1) `.env`-interpolasjon i `docker compose` (v5.1.3) leste
ikke repo-rotens `.env` for sin EGEN topp-nivå-variabelsubstitusjon - løst med en lokal, git-ignorert
kopi i `infra/local/.env` (ren NAS-drift, ingen kodeendring, rotårsak IKKE fullstendig forklart).
(2) **Ekte kodefiks:** `voice-gateway` sin host-portbinding (3020) kolliderte med en ALLEREDE
eksisterende Tailscale Serve-konfigurasjon som lyttet på samme port - endret til kun loopback
(`127.0.0.1:3020:3020`) i `infra/local/docker-compose.yml`, siden Tailscale Serve uansett alltid
forwarder til `localhost`. **IKKE verifisert av Tobias ennå at voice-gateway faktisk starter** etter
denne fiksen - venter på hans neste `git pull` + redeploy-forsøk. Se D-362 i
DECISIONS_AND_ASSUMPTIONS.md.

**Oppdatert 2026-10-01 - D-359a: Honcho AVVIST (Tobias direkte i chat: "ja dropp det").** Honcho er
IKKE integrert - ingen kode/avhengighet/skjema lagt til noe sted. Jarvis sitt eget minnesystem
(D-357/D-358) dekker behovet; en ekstern tjeneste ville enten kostet penger (cloud) eller lagt til ny
driftskompleksitet (selvhostet) for en kapabilitet ingen konkret funksjon er bedt om. Se D-359a i
DECISIONS_AND_ASSUMPTIONS.md. Alle tre delene av "Hermes + Honcho + sinnsyk interface"-ordren er nå
ferdig behandlet: D-358/D-360/D-361 merget, D-359 avklart/lukket.

**MERGET under D-192 (2026-10-01, commit `e133eb1`):** PR #216 (D-358/D-360/D-361) - Tobias direkte i
chat: "merge PR #216". CI grønt på HEAD `4f917d7`, ingen åpne review-tråder, to-forelder
`merge_method=merge`. Branch resatt til `origin/main` per konvensjon. **IKKE live-testet av Tobias på
NAS-en ennå** for noen av D-358/D-360/D-361 - neste anbefalte steg er hans egen redeploy + faktisk bruk
(spesielt D-361s samlede `/`-flate og D-360s Hermes-nøkkel).

**Oppdatert 2026-10-01 - D-361 (BYGGET + EKTE HOST-VERIFISERT): samlet kommandosentral, del 2 av 2 ("Hermes + Honcho + sinnsyk interface"-ordren).**
`apps/web/command.html` - et nytt HUD-skall som viser de tre allerede-hardnede sidene (nå `/chat`,
uendret `/voice`/`/dashboard`) som samme-origin iframes bak en fane-bar, IKKE en omskrivning av deres
egen Ed25519-/lyd-/SSE-logikk. `GET /` serverer skallet nå (chat-siden flyttet til `/chat`). Visuelt
gjenbruker dashboard.html sin D-239-HUD-palett, utvidet med arc-reactor-logo/glødende faner/
hjørnerammer ("iron vibes"). Fant og fikset FØR commit: Oversikt-fanen stod fast på "Laster ..." etter
innrullering via Samtale-fanen (alle tre iframes monteres samtidig, FØR enhetsnøkkelen fantes) -
`pendingReload`-flagg tvinger en reload av den fanen FØRSTE gang brukeren faktisk bytter til den.
**Ekte host-verifisert** (system-Postgres fra D-358, alle 62 migrasjoner, en ekte `main.ts`-serverprosess
på port 3010, en ekte enrollment-billett, det pre-installerte Chromium via Playwright): full
ende-til-ende-flyt bevist i en EKTE nettleser - auto-innrullering, deretter ekte autoriserte
dashbord-data (ikke "Laster ...") i Oversikt, Tale-fanen rendret korrekt. Skjermbilder sendt til
Tobias. Ny `apps/api/test/d361-command-center-wiring.test.ts` (16 tester) + eksisterende 42 relaterte
wiring-tester - alle grønne. `tsc`/`eslint` rene. Se D-361 i DECISIONS_AND_ASSUMPTIONS.md.

**Oppdatert 2026-10-01 - D-359 (STOPPET, krever Tobias-retning) + D-360 (BYGGET): "Hermes + Honcho + sinnsyk interface"-ordre, del 1 av 2.**
Tobias ba direkte i chat om tre ting: (1) "hermes" (avklart: NousResearch-modellfamilien) integrert i
ModelGateway, (2) Honcho sjekket for minne ("reell integrasjonsvurdering (D-64-gate)", hans eget svar
på et oppklaringsspørsmål), (3) en samlet, "sinnsyk" command-center-flate (chat+tale+dashboard ett
sted, "iron vibes"). **D-359 (Honcho): D-64-porten kjørt, konkluderte `CORE_DEPENDENCY_DECISION_
REQUIRED=true`** - "minne/theory-of-mind om personer" er ordrett et JARVIS_CANONICAL-eksempel i D-64s
egen tekst, og Jarvis har ALLEREDE et fullstendig egenbygget sovereign minnedomene (D-357/D-358,
FERDIGSTILT i samme økt). Portvurderingen stopper derfor der D-64 sier den skal - INGEN Honcho-kode
lagt til, venter på Tobias sitt retningsvalg (avvis / kun sidestilt read-only adapter / annet). Se
D-359 i DECISIONS_AND_ASSUMPTIONS.md. **D-360 (Hermes): BYGGET og testet.** `HermesAdapter`
(`packages/provider-adapters/src/hermes.ts`) - OpenAI-kompatibelt mønster identisk med Kimi,
base-URL/modell-ID (`Hermes-4-70B`) WebSearch-verifisert mot to uavhengige kilder (D-41-disiplin,
ingen live Nous-nøkkel/nettverkstilgang i denne sandkassen - `HERMES_LIVE_GATE=PENDING_CREDENTIALS`).
Wiret inn overalt (capability-registry/override-parser/pricing/main.ts/worker-main.ts/.env.example).
**Bevisst IKKE** lagt til AI Councilets automatiske default-medlemskap - et første forsøk ble reversert
etter at en full testkjøring viste det ville brutt eksisterende `council.test.ts`-eksakthetssjekker
(samme bug-klasse som D-310a). 378 testet bestått/3 hoppet over (kun den forhåndseksisterende embedded-
Postgres-sandkasse-begrensningen feilet, uberørt). `tsc`/`eslint` rene på provider-adapters/model-
gateway/api. Se D-360 i DECISIONS_AND_ASSUMPTIONS.md. **Del 2 (det samlede interfacet) gjenstår** -
neste steg i denne økten.

**Oppdatert 2026-10-01 - D-358: FIKSET (Tobias direkte i chat: "Først fiks ferdig resten av minne").**
Ferdigstiller D-357s eneste gjenstående "funnet, ikke fikset"-punkt: GDPR-erasure kastet for enhver
person med en versjonert minnerad (`memory_versions` sin `forbid_mutation()`-trigger blokkerte
`plan.ts` sin rå DELETE ubetinget). Fikset med en navngitt, dobbelt avgrenset unntaksvei (ny migrasjon
`062_memory_erasure_bypass.sql`: `TG_TABLE_NAME='memory_versions'` OG en transaksjonslokal GUC,
`jarvis.erasure_in_progress`, satt KUN av `ErasureService.executeErasure()` sin delete-gren) -
`events`/`audit_events` sin ubetingede append-only-garanti er UBERØRT. **Ekte host-verifisert denne
gangen** (ikke bare trace-gjennom): oppdaget at et system-installert PostgreSQL 16 var tilgjengelig i
sandkassen UAVHENGIG av `embedded-postgres`-npm-pakken testene bruker (som fortsatt feiler - trolig
fordi den binæren ikke kjører riktig som root) - kjørte alle 62 ekte migrasjoner + fire eksplisitte
scenarioer (blokkert uten flagg / lykkes med flagg / flagg lekker ikke på tvers av transaksjoner /
`events` fortsatt blokkert selv med flagget) + en full 10-tabells simulering av `plan.ts` sin eksakte
produksjonsrekkefølge, alle mot en ekte non-superuser app-rolle. Ny test "V (D-358)" i
`erasure-service.test.ts` (kan ikke kjøres via vitest i DENNE sandkassen, men CI sin `pnpm test` kjørte
embedded Postgres vellykket på D-357s nettopp mergede PR #215 - forventes å kjøre der).
`pnpm --filter @jarvis/erasure exec tsc --noEmit`/`eslint` rene. Se D-358 i
DECISIONS_AND_ASSUMPTIONS.md. **Gjenstående, bevisst ikke rørt (arkitekturvalg, ikke bugs):**
`LocalHashEmbedding` som produksjons-"semantisk" søk; `KnowledgeRetriever`/`ContextEngine` uten
produksjonskonsument; MEMORY_ARCHITECTURE.md §9 sitt eval-sett aldri kjørt.

**MERGET under D-192 (2026-09-30, commit `e5138c4`):** PR #215 (D-353/D-354/D-355/D-356/D-357) - CI
grønt på HEAD `99a95c2`, ingen åpne review-tråder, to-forelder `merge_method=merge`. Branch resatt
til `origin/main` per konvensjon. **IKKE live-testet av Tobias på NAS-en for noen av de fem ennå** -
neste anbefalte steg er hans egen redeploy + faktisk taletest, PLUSS (for D-356 sin streaming-STT)
hans egen raske Deepgram Data-controls-gjennomgang FØR `DeepgramStreamingStt` kan aktiveres.

**Oppdatert:** 2026-09-30 (branch `claude/hva-skjer-hvordan-ligger-0z3ztp`) - **D-357: FIKS + FUNN
("...så minne ferdig" - reell "kan aldri læres på nytt etter invalidering"-bug FIKSET i
`MemoryWriter.apply()`; en separat GDPR-erasure/append-only-trigger-konflikt FUNNET men IKKE fikset,
krever embedded-Postgres-verifisering denne sandkassen ikke tillater) + D-356: DELVIS BYGGET
("fortsett og fikse voice ferdig" - streaming-STT bygget/testet for Deepgram, gated NOT_VERIFIED
inntil Tobias-DPA-gjennomgang; VAD-modell-bytte BEVISST fortsatt utsatt, begrunnet; en OpenAI
Realtime-variant ble bygget OG REVERTERT midt i økten da den viste seg motsi en eksisterende
arkitektursperre - se eget avsnitt under) + D-355: BYGGET, steg 2
av to (verktøy-utløst eskalering fra Gemma til Anthropic/OpenAI/Gemini for kode-deloppgaver via nytt
`delegate_code_task`-verktøy, tilbakelevering til Gemma via eksisterende tool-loop-arkitektur; bilde-
generering trengte INGEN ny kode - allerede et mesh-verktøy Gemma kan kalle) + D-354: BYGGET, steg 1
(Gemma som REELL default for tekst+tale via eksplisitt `providerPreference`-injeksjon med
gjennomsiktig fallback-retry) + D-353: FUNN + DELVIS FIKS (tale: Markdown lest bokstavelig FIKSET,
VAD-terskel/hangover gjort tunbar, batch-STT-latens dokumentert som en fremtidig, større byggeslice)
+ D-352: BYGGET (dashbord: statusfiltre + merke-ikoner inkl. Discord + større/"fansy" kort +
heartbeat-prikk på alle connectorer) + D-351: FUNN + FIKS (mesh-verktøy-output-kapping skjulte 40 av
56 connectorer for Charlie) + D-350: BYGGET (Zapier `call_tool`, Q-40(b) LUKKET) + D-349: FIKS (Jira
tom-JQL-400).**

**D-357 ("...så minne ferdig" - andre halvdel av samme ordre som D-356):**
1. **FIKSET: `MemoryWriter.apply()` kunne ALDRI lære et invalidert faktum på nytt.** Oppslaget etter
   en eksisterende rad ekskluderte `status='invalidated'` - en tidligere invalidert rad (D-287 sin
   60-dagers retensjons-sveip, eller en eksplisitt `invalidate()`) ble usynlig for oppslaget, og et
   nytt forsøk på samme faktum traff `memory_items` sin `UNIQUE (tenant_id,space,type,subject)` og
   kastet en rå Postgres-krasj - SVELGET stille av `ConversationEngine` sitt fire-and-forget
   `memory.ingest()`-kall (D-283). Observerbart symptom: "dette kan ALDRI læres på nytt" - en TREDJE,
   uavhengig rotårsak til samme "husker ingenting"-symptomklasse D-300 allerede delvis fikset. Fikset
   ved å utvide oppslaget til å inkludere `invalidated` og eksplisitt gjenopplive raden via samme
   bitemporale oppdateringsvei (ALDRI et stille NOOP selv ved identisk innhold; ny status følger
   SAMME regel som et helt nytt faktum - trusted->active, untrusted->quarantined med uendret krav om
   eksplisitt `promoteFromQuarantine()`-godkjenning). 4 nye tester lagt til. **Kan IKKE kjøres i denne
   sandkassen** (embedded Postgres, `/tmp`-tilgang - samme kjente, FØR-eksisterende begrensning som
   flere andre testfiler denne økten, et reelt arbeidsforsøk med alternativ `TMPDIR` mislyktes også) -
   fiksen er i stedet manuelt spor-gjennom-verifisert mot koden for alle fire testscenarioene.
2. **FUNNET, IKKE FIKSET: GDPR-sletting krasjer for enhver person med minst én `memory_versions`-rad.**
   `memory_versions` har en `BEFORE UPDATE OR DELETE`-append-only-trigger; `modules/erasure/src/
   plan.ts` gjør likevel en rå `DELETE FROM memory_versions` (bekreftet innenfor en eksplisitt
   transaksjon) - kaster og ruller HELE slettingen tilbake for enhver person som noensinne har hatt
   et minnefaktum oppdatert ELLER invalidert. Ikke fikset her - krever en migrasjonsendring jeg ikke
   kan skyte blindt uten embedded-Postgres-verifisering. Registrert som egen, fremtidig oppgave.
3. **Andre kjente arkitekturgap, bevisst IKKE rørt denne runden:** `LocalHashEmbedding` (ikke-
   semantisk hash) er fortsatt den faktiske produksjons-embeddingen; `KnowledgeRetriever`/
   `ContextEngine` fortsatt uten produksjonskonsument; MEMORY_ARCHITECTURE.md §9 sitt eval-sett
   fortsatt aldri kjørt. Se D-357 i DECISIONS_AND_ASSUMPTIONS.md for full begrunnelse på alle punkter.

**D-356 ("fortsett og fikse voice ferdig", direkte oppfølging av D-353s to eksplisitt utsatte funn):**
1. **VAD-modell-bytte (Silero) - FORTSATT BEVISST UTSATT, med begrunnelse.** Grensesnittet er
   swappbart, men (a) async inferens ville krevd en reell endring i `session.ts` sin
   `pushAudio()`-kallsted, (b) INGEN ekte lyd finnes i denne sandkassen for å validere at en ny
   modell faktisk HJELPER fremfor å regredere den allerede D-275-tunede `EnergyVad`-en, (c) den
   dypere rotårsaken (ekko/støy fra egen TTS-avspilling) krever AEC, som er en EGEN, EKSPLISITT
   fremtidig stop/go-arkitekturbeslutning (`VOICE_ARCHITECTURE.md` §3) - en VAD-modell-bytte alene
   løser ikke den uansett. En begrunnet risikovurdering, ikke en udokumentert mangel.
2. **Streaming STT - BYGGET: `DeepgramStreamingStt`.** Ekte `wss://api.deepgram.com/v1/listen`,
   server transkriberer fortløpende (VÅR EGEN VAD styrer fortsatt turgrenser, ikke leverandørens) -
   eliminerer D-353s batch-dekode-flaskehals. **Ærlighetsnotat:** et FØRSTE forsøk denne økten bygget
   mot OpenAI sitt Realtime API (`intent=transcription`) - fullt bygget, 17 tester grønt - FØR det
   ble oppdaget at DETTE motsier D-328/Q-42 (en TIDLIGERE, `WebSearch`-VERIFISERT konklusjon: hele
   `/v1/realtime` er "ikke kodbar før presisert"). Siden denne økten har blokkert nettverkstilgang og
   ikke kan re-verifisere om et smalere unntak faktisk finnes, ble koden REVERTERT I SIN HELHET FØR
   commit (ingen spor i historikken) i stedet for å stille overstyre en bedre informert tidligere
   konklusjon. Pivoterte til Deepgram (rent, avgrenset transkripsjons-API, INGEN av D-328s
   samtaletilstand/verktøykall-bekymring) - passer eksisterende `SttAdapter`-kontrakt uendret, kun
   D-320s allerede kjente "ny leverandør krever DPA-gjennomgang"-sperre gjelder (`processor_terms_
   status: "NOT_VERIFIED"`, `evaluateSpeechRouting()` avviser for alle memory spaces til Tobias
   gjennomgår Deepgram sin Data controls-side - trolig ÉN handling dekker begge Deepgram-radene).
   BEVISST IKKE wiret inn i `main.ts` sin aktive adapter-utvelgelse (samme mønster som D-319/D-320).

18 nye tester (`d356-deepgram-streaming-stt.test.ts`) - 18/18 grønt. Full `apps/voice-gateway/test`
kjørt fil-for-fil: 16/16 filer, 152/152 tester grønt (`voice-e2e.test.ts` samme kjente sandkasse-
hengning som D-353, ikke kjørt). `pnpm -w typecheck`/`eslint` rene. **IKKE live-testet av Tobias, IKKE
aktivert i produksjon ennå** - krever hans egen Deepgram Data-controls-gjennomgang + matriseoppdatering
FØR denne faktisk kan slås på. Se D-356 i DECISIONS_AND_ASSUMPTIONS.md.

**D-355 (Tobias gjentok D-354-ordren ordrett direkte i chat etter en worker-restart - samme
avklaring gjelder: kun Anthropic/OpenAI/Gemini, konkrete kategorier). Steg 2, BYGGET:** nytt
`modules/model-gateway/src/specialist-delegation.ts` - `delegate_code_task`-verktøy Gemma kan kalle
(samme agentiske mønster som de ~56 andre mesh-verktøyene) for å delegere en konkret kode-deloppgave
til Anthropic/OpenAI/Gemini (`providerPreference`, D-106s eksisterende mekanisme, `purpose: "CODE"`).
Verifisert FØR bygging (kildekode lest, ikke gjettet) at `completeWithTools()` sin ytre tool-loop
ALLEREDE bygger `roundInput` fra det faste ytre `input`-objektet hver runde (`model-gateway.ts`
linje 592-596) - et nestet delegerings-kall lekker ALDRI sin `providerPreference` ut til neste runde,
så Gemma AUTOMATISK synter det endelige svaret fra spesialistens resultat, ingen ny mekanikk. Bilde-
generering trengte INGEN ny kode - `openai_images.generate_image` (D-316) er allerede et ordinært
mesh-verktøy, allerede eksponert til Gemma. Ingen automatisk Gemma-fallback hvis alle tre spesialister
feiler her - feiler ÆRLIG tilbake som en verktøyfeil. Wiret inn i `apps/api/src/main.ts` sin
`conversationEngine`-tools (samtale-/tale-flaten, D-30) via en liten komposisjons-dispatcher ved
siden av `MeshToolExecutor` - BEVISST avgrenset til chat/voice, ikke `executiveHandler`-workeren.
11 nye tester (6 executor-logikk + 5 kildeteksts-baserte wiring-bevis) - 11/11 grønt. `pnpm -w
typecheck`/`eslint` rene. Full `modules/model-gateway/test`: 243/246 grønt (3 skippet, kun kjent
FØR-eksisterende embedded-Postgres-sandkassebegrensning, ingen regresjon). Se D-355 i
DECISIONS_AND_ASSUMPTIONS.md. **Med dette er BEGGE steg av Tobias sin "Gemma som standard, eskaler
ved behov"-ordre bygget.**

**D-354 (Tobias direkte i chat: "gemma skal være standar for tekst og tale siden den er gratis ...
først ved større forespørsler ... skal den spinne opp agenter" - avklart via `AskUserQuestion`: kun
Anthropic/OpenAI/Gemini som eskaleringsmål, samme flyt for tekst+tale, konkrete kategorier avgjør
eskalering). Steg 1 (nå, BYGGET): `apps/api/src/conversation.ts` sin `ConversationEngine.handle()`
injiserer `providerPreference: ["gemma_local", "gemma_hosted"]` (D-106s eksisterende, allerede
testede mekanisme i `router.ts` - INGEN ny routing-logikk) som default for ordinær chat, KUN når
eieren/override IKKE allerede har bedt om noe spesifikt (eksplisitt `provider`/`providerPreference`/
`mode`) - aldri en stille overstyring av en eksplisitt forespørsel. Gateway-kallet er pakket i
try/catch: `NoEligibleProviderError`/`provider_preference_exhausted` fra DENNE defaulten (aldri fra
en eksplisitt "bruk Gemma"-forespørsel, som feiler ærlig i stedet) trigger en retry UTEN
`providerPreference` (normal AUTO-vekting/betalt fallback som før), logget eksplisitt
(`d354_gemma_default_preference_exhausted_fallback`) - aldri en stille degradering. Verifisert trygt
å prøve på nytt (routeren velger provider FØR noe strømmes, ingen delvis tekst tapt/duplisert). Tale
dekkes automatisk (samme `/chat`-sti som tekst, D-30) - ingen egen voice-gateway-endring nødvendig.
`sensitivity` (D-203) og `runCouncil()` (alltid kvalitetsprioritert) er BEVISST UBERØRT.
`apps/api/test/conversation-d106-overrides.test.ts`: 28/28 grønt (4 nye D-354-tester + 1 oppdatert).
`tsc --noEmit`/`eslint` rene. **Steg 2 (verktøy-utløst eskalering for kode/bilde-generering med
tilbakelevering til Gemma) er BEVISST IKKE bygget her** - egen, større runde. Se D-354 i
DECISIONS_AND_ASSUMPTIONS.md.

**D-353 (talekvalitet, tre funn rapportert samtidig av Tobias - ulik "fikset"-status per funn,
ALDRI late som alle tre er løst fordi de kom i samme melding):**
1. **TTS leste Markdown bokstavelig ("stjerne stjerne punktum") - FIKSET.** Ny `sanitizeForSpeech()`
   (`apps/voice-gateway/src/text-sanitize.ts`), ETT sentralt sanerings-punkt i `session.ts` sin
   `enqueueTts()` FØR enhver TTS-adapter - fjerner fet/kursiv/kode/lenker/liste-markører, siste
   sikkerhetsnett fjerner enhver gjenværende `*`/`` ` ``. 15 nye tester, 15/15 grønt.
2. **STT hører dårlig + kan ikke avbryte - IKKE manglende funksjon, en kalibreringsbegrensning gjort
   tunbar.** Barge-in FINNES og er testet allerede - mest sannsynlig oppdager `EnergyVad` sin faste
   terskel (0,05) rett og slett ikke avbruddsforsøket som tale. `JARVIS_VOICE_VAD_THRESHOLD`/
   `JARVIS_VOICE_VAD_HANGOVER_MS` er nå miljøvariabel-styrt (`main.ts`, samme D-236/D-340
   "tom streng er ikke usatt"-disiplin fanget FØR den ble en ny bug), UENDREDE defaultverdier -
   krever Tobias sin egen kalibrering mot `voice_audio_heartbeat`-loggen, ikke en kodefiks jeg kan
   gjøre blindt uten ekte lyd å teste mot. Full VAD-modell-utskifting (Silero-klasse) er en større,
   IKKE forsøkt endring.
3. **Respons-latens - TTS/LLM-strømming ALLEREDE bra, flaskehalsen er batch-STT (whisper.cpp venter
   på HELE ytringen).** Ekte fiks (streaming STT) er en større arkitektonisk endring, IKKE forsøkt i
   dag - `hangoverMs` (punkt 2) er eneste tilgjengelige, trygge latens-spak nå.

`pnpm --filter @jarvis/voice-gateway typecheck`/`eslint` rene. 16/17 testfiler, 139/139 tester grønt
(`voice-e2e.test.ts` hopper over - BEKREFTET FØR-eksisterende sandkasse-hengning via `git stash`, ikke
en regresjon). **IKKE live-testet av Tobias ennå** - krever NAS-redeploy. Se D-353 i
DECISIONS_AND_ASSUMPTIONS.md.

**D-352:** Tobias direkte i chat: "LEGG OPP FILTRE PÅ TILKOBLINGER OG LEGG OPP LOGER SÅ DU SER
DISCORD LOGOEN PÅ DISCORD TILKOBLINGEN GJØR DEM LITT STØRRE OG MER FANSY OG SETT OPP HEART BEAT PÅ
ALLE SÅ VI VET NÅR NOEN AV DE FEILER". RENT presentasjon i `apps/web/dashboard.html` - statusfilter-
chips (Alle/Konfigurert/Ikke konfigurert/Feiler/Ikke bygget) kombinert med eksisterende fritekstsøk,
et lokalt håndskrevet SVG-merkeikon per connector (egen Discord-glyff + Slack/Vercel/Telegram/
WhatsApp/Spotify/Notion/GitHub, fargekodet monogram-fallback for resten - ALDRI en ekstern
logo-CDN), større kort med ny ikon-header, og en pulserende heartbeat-prikk som gjenbruker DEN
EKSISTERENDE `ToolGateway.health`-dataen (BO-03/D-242 sin daglige sveip) - ingen ny backend-
mekanisme. `node --check` på scriptet gyldig, alle 82 eksisterende dashbord-wiring-tester UENDRET
grønt. Se D-352 i DECISIONS_AND_ASSUMPTIONS.md.

**D-351:** Tobias, live via Charlie: "ER MANGE FLERE EN DE" - Charlie rapporterte kun ~16
"kjernesystemer" fra `executive.get_connector_status`, mens det ekte registeret har 56. Rotårsak
IKKE i `executive`/`connector-registry.ts` (begge bekreftet korrekte ved lesing) - lå i
`MeshToolExecutor.execute()` (`mesh-bridge.ts`): en FLAT `maxOutputChars`-grense på 4000 tegn brukt
UNIFORMT for ALLE meshverktøy, uten noe tydelig varsel når data ble kappet. Host-målt (midlertidig
skript, kjørt mot det ekte registeret, deretter slettet): 56 connectorer, 12 472 tegn full
serialisert payload - over 3x den gamle grensen. **Fikset:** `maxOutputChars`-default hevet fra
4000 til 20 000 (mesh-bridge.ts sin konstruktør) + de tre eksplisitte kallstedene (`apps/api/src/
main.ts` ×2, `apps/api/src/worker-main.ts` ×1). Selve trunkeringsmekanismen er uendret - kun
grensen hevet, med >60% headroom for videre registervekst. 4 nye tester (`d351-mesh-tool-executor-
output-cap.test.ts`, inkl. en "audit-as-code"-regresjon mot det ekte `CONNECTOR_REGISTRY`) - 4/4
grønt. Se D-351 i DECISIONS_AND_ASSUMPTIONS.md.

**D-350:** Tobias spurt EKSPLISITT via `AskUserQuestion` (ikke gjettet) om godkjenningsmodell for
Zapier sin live verktøykjøring - valgte "klasse D som standard". `mcp_zapier.call_tool` er nå
bygget (`tools/call` JSON-RPC, `{name, arguments}`), `capability_class: "D"` FAST for ALLE
dynamisk oppdagede verktøy uansett navn - ingen ny godkjenningsmekanisme, gjenbruker eksisterende
generisk klasse D-håndtering. `result.isError` (MCP sitt eget "kallet gikk gjennom, men verktøyet
feilet internt"-signal) kastes eksplisitt, ALDRI rapportert som suksess, og `content` lekkes ALDRI
i feilteksten. 6 nye tester (`mcp-zapier-transport.test.ts`, 19/19 grønt). Se D-350 i
DECISIONS_AND_ASSUMPTIONS.md og Q-40 i OPEN_QUESTIONS.md (nå FULLSTENDIG LUKKET).

**D-349:** "sjekk jira" → 400 Bad Request. WebSearch-verifisert mot Atlassian sin egen
dokumentasjon: `/rest/api/3/search/jql` krever en "bounded" JQL - en TOM streng gir 400.
`z.string()` alene lot en tom streng bestå Zod-valideringen og nå frem til Jira sitt API i stedet
for å bli avvist lokalt. **Fikset:** `z.string()` → `z.string().min(1)`. 1 ny test, 15/15 grønt.

**Refresh-token-/credential-status per Tobias sin brede live-sveip ("fikse refresh token på alle
som trenger det"):**
- **Fiken** (`invalid_grant`) - refresh-tokenet er FAKTISK ugyldig/tilbaketrukket hos Fiken, IKKE en
  kodefeil (`fiken-oauth.ts`/`fiken-transport.ts` sin fornyelsesflyt typechecker rent og er uendret
  siden D-107/D-241). Dette KREVER Tobias sin egen browser-interaktive handling - kan ikke
  automatiseres fra denne økten. Eksisterende, uendret bootstrap-skript:
  `node --env-file=.env --experimental-transform-types modules/finance/scripts/fiken-reauth.ts`
  (kjøres på NAS-en, repo-rot, forutsetter `JARVIS_FIKEN_CLIENT_ID`/`_CLIENT_SECRET` allerede i
  `.env`).
- **Sentry** (403) - IKKE en refresh-token-arkitektur (statisk `JARVIS_SENTRY_API_TOKEN` sendt som
  Bearer, ingen fornyelse finnes eller trengs for denne integrasjonstypen). 403 betyr tokenet
  mangler org-tilgang/scope eller er ugyldig - krever Tobias genererer et nytt Internal Integration
  Token i Sentry sitt UI og limer det inn i Infisical/.env. IKKE kodbart.
- **Vipps/Wallester/Grafana/Prometheus/Docker(host)** - `credential_unavailable`/`ENOENT`: aldri
  konfigurert i det hele tatt (Docker: selve binæren finnes ikke i miljøet Charlie kjører fra),
  ikke en fornyelsesfeil av noe slag.

**Neste (umiddelbart):** commit/push/PR for D-349+D-350+D-351 (samme branch/PR #214), merge under
D-192 når CI er grønt. Deretter NAS-redeploy for at Zapier `call_tool` OG den hevede
mesh-output-grensen faktisk blir tilgjengelig for Charlie - Tobias bør da be Charlie kjøre
`get_connector_status` på nytt og bekrefte alle 56 nå vises. Fiken/Sentry venter på Tobias sin egen
handling (reauth-skript / nytt token) - ingen videre kode mulig før det.

**Forrige milepæl (uendret, MERGET under D-192): D-348 - Gmail-sending manglet i den EKTE
transporten.** Tobias, live via Charlie: "send en epost til henrik@ffskis.com å si hei det er
jarvis" → `gmail_unsupported_action_send`. `tool_id: "email", action: "send"` var registrert
(klasse D) og FULLT policy-testet, men KUN mot en `FakeTransport` - den ekte `GmailTransport`
(wiret i `main.ts`) implementerte aldri selve `send`-casen. SAMME funnklasse som D-345 (deklarert
kapabilitet uten fungerende utførelse), her for chat-mesh-siden. **Fikset:** `GmailTransport.send()`
- `users.messages.send` med et base64url-kodet RFC 2822-`raw`-felt, Subject RFC 2047-kodes for
norske tegn (æøå), body base64/76-tegns linjebrutt. 3 nye tester (`gmail-attachment-transport.
test.ts`, 11/11 grønt). Se D-348 i DECISIONS_AND_ASSUMPTIONS.md. **LIVE BEKREFTET** (Tobias sin
egen test via Charlie, denne økten): e-post faktisk sendt til BÅDE henrik@ffskis.com og
tobias.sg@icloud.com.

**Forrige milepæl (uendret, MERGET PR #211/#212 under D-192): D-347 - dashbord-innrullering.** Mens
Tobias forsøkte å visuelt bekrefte D-340/D-346 sin fiks i selve dashbordet
(`http://10.0.0.11:3010/dashboard`), viste siden `POST /session/authorize` 403 × 8 og stod evig på
"Laster …". Database-bevist rotårsak (`audit_events` sin `identity.denied`-tabell ga **0 rader** -
utelukker `unknown_membership`/`unknown_device`/`unknown_memory_space`/`device_authority_revoked`,
ren kodelesing av `dashboard.html`/kontraktsenumene utelukker `unknown_channel`/`malformed_evidence`):
**`device_proof_invalid`** - denne nettleseren har simpelthen ALDRI kjørt innrulleringsflyten
(FORVENTET, korrekt håndhevelse - ikke en autorisasjonsbug). Den reelle bruksfeilen: D-260 sin
`?enroll=`-URL-autoinnrullering fantes KUN i `voice.html`, aldri portert til `dashboard.html`/
`index.html`. **Fikset:** samme `tryAutoEnrollFromUrl()`/`submitEnrollment()`-mønster lagt til
begge sider; `enroll-ticket-main.ts` fikk et `--path <side>`-flagg (default uendret `voice`) for å
peke den klikkbare lenken direkte til `/dashboard`. Krever fortsatt NAS-redeploy for å virke live -
se "Neste" over. Frem til redeploy: Tobias kan innrullere via `/voice` (uendret siden D-260) -
`docker exec local-api-1 node --experimental-transform-types apps/api/src/enroll-ticket-main.ts`,
klikk lenken eller lim billetten inn på `/voice`, gå deretter til `/dashboard`.

**Forrige milepæl (uendret, MERGET PR #210 under D-192): D-340/D-346 - LUKKET, LIVE BEKREFTET.**
Hele kjeden fra D-340 (Infisical 401) til D-346 (SMTP-gap som blokkerte selve gjenopprettingen) er
bevist løst end-to-end på produksjons-NAS-en:
1. Tobias fylte inn ekte `INFISICAL_SMTP_*`-verdier (Gmail SMTP) i `.env`, redeploy av `infisical`
   bekreftet SMTP fungerer (host-loggen viste `SMTP - Verified connection to smtp.gmail.com:587`).
2. Selve nettleser-gjenopprettingsflyten i DENNE spesifikke Infisical-versjonen viste seg å ha en
   EKTE, uavhengig frontend-bug (ikke noe VI konfigurerte feil): "Confirm Email"-knappen i
   passord-reset-flyten fanger ALLTID enhver feil generisk og viser en misvisende "Email service
   not configured"-modal/side, uansett faktisk årsak (bekreftet ved å lese den FAKTISK kjørende
   frontend-bundlen direkte i containeren, `docker exec ... grep`, ikke gjettet fra GitHub - versjonen
   som kjører stemmer IKKE med `main`-branchen sin kildekode). Omgått ved å kalle backend-endepunktene
   direkte (`/api/v1/password/email/password-reset` → `/api/v1/password/email/password-reset-verify`
   → `/api/v2/password/password-reset`) via `docker exec local-api-1 node -e fetch(...)` - bekreftet
   at kontoen (`post@tsworkflow.com`) hele tiden var fullt frisk (`isAccepted:true`,
   `isEmailVerified:true`), passordet ble satt på nytt reelt (200 OK).
3. Tobias logget inn i Infisical-UI-et, fant `jarvis-api`-maskinidentiteten (Access Control →
   Identities → Universal Auth), genererte en NY Client Secret, oppdaterte `INFISICAL_CLIENT_ID`/
   `_CLIENT_SECRET` i `.env`, redeploy av api+worker.
4. **Live bekreftet:** `docker exec local-api-1 node -e fetch(.../universal-auth/login,...)` → `200`
   (var `401` siden D-340). D-340 er dermed FAKTISK lukket, ikke bare kode levert.

**Forrige milepæl (uendret, MERGET PR #208 e722d5b under D-192): D-345: FUNN + FIKS
- Tobias direkte i chat, etter D-344 sin bekreftede fiks: "rydd alt å fiks at jeg kan koble alt til
å når jeg kobler det til så ser jarvis det med en gang... viktig at absolutt alt i dash faktisk
fungerer å koble til".** Agent-undersøkelse (IKKE gjettet) bekreftet at "koble til → Jarvis ser det
med en gang"-mekanismen ALLEREDE er bygget og fungerer (`ToolGateway.execute()`/`hasSecret()` henter
credentials LIVE fra Infisical per kall, ingen restart nødvendig) - BETINGET av at Infisical faktisk
er nåbar (Infisical 401 er FORTSATT en ren, ekstern credential-blokkering, uendret siden D-340,
krever Tobias sin egen handling). Fant OGSÅ en ekte dashbord-løgn: av 59 registrerte connectorer er
49 faktisk bygget, men de 10 `backlog`/`backlog_d64_gate`-plassholderne (apple_watch/homekit/apns
osv.) viste et IDENTISK "lagre credential"-skjema som de ekte - en lagret verdi ville skrives til
Infisical, men ALDRI bli brukt (ingen `ToolTransport` finnes for dem). **Fikset, to lag:**
`apps/web/dashboard.html` viser nå en inert "ikke bygget"-pille og INGEN lagre-/test-UI for disse
10; `modules/owner-controls/src/transport.ts` sin `set_connector_credential` avviser NÅ eksplisitt
ethvert forsøk på dem FØR `gateway.setSecret()` kalles (forsvar i dybden, ikke bare skjult i UI).
**Testdekning:** `d213-connector-credentials.test.ts` (+1) - 14/14 grønt. `node --check` på
dashbordets script fortsatt gyldig. `pnpm -w typecheck` (33/33)/eslint rene. Bredere
`modules/owner-controls`-suite: 59 reelle tester grønt (1 fil feilet KUN på kjent
embedded-Postgres-begrensning). Se D-345.

**Neste:** commit/push D-345, ny PR, vent på CI, merge under D-192. Deretter be Tobias fikse
Infisical-siden selv (regenerere maskinidentitet i admin-UI, port 3060) - det er nå den ENESTE
gjenværende blokkeringen for at "koble til" faktisk gir umiddelbar effekt for Vercel/andre
Infisical-avhengige connectorer. Test deretter i dashbordet at de 10 ubygde connectorene nå viser
tydelig "ikke bygget"-status uten et falskt lagre-skjema.

**D-345 tillegg (samme dag, PR #207 allerede merget 92990e8):** Tobias rapporterte etter redeploy
403 på "Lagre" for Vercel/Notion (ekte, ferdigbygde connectorer - IKKE D-345 sin backlog-liste) og
"feilet: credential_unavailable" på "Test tilkobling" for begge. Kodesporing (IKKE gjettet):
`InfisicalSecretProvider.set()`/`.login()` (`modules/tool-gateway/src/gateway.ts:82-143`) kaster
`infisical_login_401`/`infisical_auth_expired` på et 401 fra Infisical - fanges av
`ToolGateway.execute()` sin catch-all (`gateway.ts:590-600`, logger KUN til Postgres-audit via
`writeAudit()`, ALDRI til stdout - derfor tomt `docker logs local-api-1`), gis videre som
`tool_denied`-403 til dashbordet. `credential_unavailable` (`gateway.ts:486-487`) er SAMME
mekanisme for lesing (`secrets.get()` returnerer `null` når Infisical er unåbar). Begge symptomene
forklares dermed FULLT UT av den allerede kjente, uløste D-340 Infisical `401`-blokkeringen - dette
er IKKE en ny/annen feil og krever INGEN kodeendring. **LIVE BEKREFTET (2026-09-29, ikke gjettet):**
containeren manglet `curl`, så Tobias kjørte i stedet den EKSAKT SAMME kall-formen med Node 22 (som
allerede kjører i containeren): `docker exec local-api-1 node -e 'fetch(process.env.INFISICAL_URL+
"/api/v1/auth/universal-auth/login",{method:"POST",headers:{"content-type":"application/json"},
body:JSON.stringify({clientId:process.env.INFISICAL_CLIENT_ID,clientSecret:process.env
.INFISICAL_CLIENT_SECRET})}).then(r=>console.log(r.status))'` - svarte `401`. Dette er NØYAKTIG det
samme kallet `InfisicalSecretProvider.login()` selv gjør, så D-340 er nå bevist å være den ENESTE og
FAKTISKE årsaken til Vercel/Notion-403-ene - ingen videre kodeundersøkelse nødvendig. Gjenstår KUN:
Tobias regenererer maskinidentiteten (`INFISICAL_CLIENT_ID`/`INFISICAL_CLIENT_SECRET`) i Infisical
sitt admin-UI (port 3060), oppdaterer `.env`, redeployer.

**Forrige milepæl (uendret): D-344: MERGET, PR #205
(to-forelder-merge `efe0558`, under D-192 stående fullmakt) OG LIVE BEKREFTET AV TOBIAS: etter
redeploy svarte Charlie normalt på BÅDE tekst-webchat ("Hei, hei, hei — jeg hører deg!") OG
tale-hilsen ("Hei igjen 🙂 Hva kan jeg hjelpe deg med?"), INGEN feilmeldinger, `check_my_capabilities`
kjørte gjennom det fulle verktøymeshet og listet reell konfigurert/ikke-konfigurert status korrekt.**
Hele D-340→D-344-kjeden (tom `.env`-verdi → Google Schema anyOf/additionalProperties →
exclusiveMinimum boolsk-vs-numerisk) er dermed bevist faktisk løst end-to-end på produksjons-NAS-en,
ikke bare i isolerte offline-tester.

D-344 sin opprinnelige FUNN + FIKS: Tobias sin egen live NAS-redeploy av D-343: `docker logs local-api-1` viste `gemma_hosted` sin
feilklasse SKIFTET fra `INVALID_ARGUMENT`-400 til `RESOURCE_EXHAUSTED`-429 (BEVIS på at D-343
faktisk traff), MEN `anthropic` sin `invalid_request_error`-400 PERSISTERTE UENDRET gjennom
D-340/D-341/D-343.** Kodeinspeksjon (IKKE gjettet): `anthropic.ts` (OG `openai.ts`/`kimi.ts`/
`local-llm.ts`/`ollama.ts`) bruker `allMeshTools()` sin RÅ `zodToJsonSchema(...,{target:"openApi3"})`
-utdata UTEN sanering - `sanitizeGeminiSchema()` kjøres KUN i `gemini.ts`/`gemma.ts`. De SAMME 9
finans-verktøyene D-343 fant sender `exclusiveMinimum: true` (OpenAPI-3.0-BOOLSK stil) til Anthropic,
som forventer standard JSON Schema (draft-07+, TALL direkte) - en KVALITATIVT ANNEN defekt enn D-343
(Google mangler feltet HELT; Anthropic FORVENTER det, men i feil form). **Fikset, IKKE en strip:**
ny `normalizeJsonSchemaBounds()` i `allMeshTools()` sin KILDE (`mesh-bridge.ts`) konverterer
MATEMATISK KORREKT `{minimum: X, exclusiveMinimum: true}` → `{exclusiveMinimum: X}` - bevarer den
faktiske grensen for ALLE providere (i motsetning til D-343 sin Google-spesifikke strip).
`sanitizeGeminiSchema()` sin ubetingede sletting fungerer uendret på begge former, INGEN endring i
`types.ts`. Offline-sveip: 0/400 gjenværende boolsk form. **Testdekning:**
`d289-full-capability-mesh.test.ts` (+2) - 8/8 grønt. `pnpm -w typecheck` (33/33)/eslint rene.
Bredere `modules/tool-gateway`-suite: 681 reelle tester grønt (12 filer feilet KUN på kjent
embedded-Postgres `/tmp`-tillatelsesfeil). Se D-344.

**Neste:** ingen umiddelbar oppfølging påkrevd for chat/voice-generering - bekreftet fungerende.
Gjenstående, eksplisitt utsatte punkter fra denne økten: persistent volume for `tailscaled`
(unngå fremtidig tilstandstap ved daemon-krasj), opprydding av Tailscale-enhetsnavn
(`jarvis-nas-1` vs. det opprinnelige `jarvis-nas-2`, orphan-oppføring), og den fortsatt uavklarte
Infisical `401`-credential-blokkeringen for Vercel/dashbord-connector-credentials (krever Tobias
sin egen handling i Infisical sitt admin-UI). Ingen av disse er kodefeil.

**Forrige milepæl (MERGET, PR #204): D-343: FUNN + FIKS
- Tobias sin egen live NAS-redeploy av D-342 nådde FØRSTE gang en ekte tool-mesh-samtale over
HTTPS/Tailscale (enhet innrullert via `enroll-ticket`), men `docker logs local-api-1` viste
`gemma_hosted` FORTSATT `INVALID_ARGUMENT`, voice-gatewayen logget `voice_core_error`.** D-341 sin
`sanitizeGeminiSchema()` var IKKE tilstrekkelig - et TREDJE Google Schema-hull. Rotårsak, IKKE
gjettet (offline `npx tsx` mot ALLE 400 registrerte verktøy sin sanerte utdata): 9 finans-relaterte
verktøy (`finance`/`finance_spend`/`finance_stripe`/`finance_vipps` sine beløps-/intervallfelter,
f.eks. `finance:create_payment_intent.amount_ore`, fra Zod sin `.positive()`) produserer
`exclusiveMinimum: true`/`exclusiveMaximum` (OpenAPI-3.0-boolsk stil) - et felt Google sitt
begrensede Schema-format ikke dokumenterer. SAMME "ett usupportert verktøy-skjema knekker ALLE 400
samtidig FØR generering"-mekanisme som D-341 sin `anyOf`-oppdagelse - rammet derfor ALLE samtaler,
ikke bare finans-relaterte. **Fikset:** `sanitizeGeminiSchema()` (`types.ts`) fjerner nå OGSÅ
`exclusiveMinimum`/`exclusiveMaximum` rekursivt (samme "modell-veiledende kopi"-begrunnelse som
`additionalProperties`/unions) - `minimum`/`maximum` selv BEHOLDES uendret. Offline-sveip etter
fiksen: 0/400 gjenværende kjente issues (utvidet skanning: `type`-array, `$ref`,
`definitions`/`$defs`, `const` - ingen funnet). **Testdekning:** `conformance.test.ts` (+1) -
100/100 grønt (targeted). `pnpm -w typecheck` (33/33) og `npx eslint` rene. To-forelder-merge
`f2457fb`, under D-192 stående fullmakt. Se D-343.

**Forrige milepæl (MERGET, PR #202+#203): D-342: crypto.randomUUID secure-context-fiks
- Tobias nådde NAS-en over Tailscale/HTTP etter en Docker daemon-krasj + Tailscale-reautentisering,
fikk `Uncaught TypeError: crypto.randomUUID is not a function at loadOrCreateDeviceId (voice:119:32)`
- "kommer inn men i9ngenting fungerer".** Rotårsak: `crypto.randomUUID()` krever en "secure context"
(HTTPS/`localhost`) - ren `http://<tailscale-hostnavn>:<port>`-tilgang er IKKE en secure context.
Rammer alle tre klientsidene likt (`voice.html`/`index.html`/`dashboard.html`, delt
`loadOrCreateDeviceId()`-mønster, D-252). **Fikset:** ny lokal `randomUUID()`-wrapper i alle tre
filer - bruker ekte `crypto.randomUUID()` når tilgjengelig, ellers en `Math.random()`-basert
v4-UUID-fallback. Trygt fordi `device_id` KUN er en lokal enhetsidentifikator (D-131/D-252), ALDRI
et kryptografisk hemmelig token. To-forelder-merge `bf2da67`/`4132e7f`, under D-192 stående
fullmakt. Se D-342.

**Forrige, separat FUNN under samme live NAS-testrunde (host-side, IKKE en kodefeil i seg selv,
løst via kommandoer i chat):** Tailscale `serve`-konfigurasjonen (HTTPS-frontering, dokumentert i
`docs/runbooks/D250_NAS_MIGRATION.md` trinn 7) forsvant sammen med resten av tailscaled sin tilstand
i samme Docker daemon-krasj som utløste D-342 - gjenopprettet med
`tailscale serve --bg http://127.0.0.1:3010` + `--https=3020 http://127.0.0.1:3020`. Dette avdekket
i sin tur `crypto.subtle.generateKey()` (Ed25519-enhetsnøkkel, D-131/D-252 sin ekte
kryptografiske PÅSTAND) som OGSÅ krever secure context - MEN her finnes bevisst INGEN kode-fallback
(ekte signering, ikke en trygg-å-fallback-verdi som device_id var) - fikset utelukkende ved å
gjenopprette HTTPS-tilgangen. Enheten måtte deretter rulles inn på nytt (`enroll-ticket`) siden
nøkkelen fra den usikre HTTP-konteksten ikke lenger var gyldig.

Følg opp senere (ikke denne økten): persistent volume for `tailscaled` (unngå fremtidig
tilstandstap ved daemon-krasj), opprydding av Tailscale-enhetsnavn, og den fortsatt uavklarte
Infisical `401`-credential-blokkeringen (krever Tobias sin egen handling, se under). Anthropic sin
`invalid_request_error` sin rotårsak er nå (D-344) en konkret, testet hypotese - se D-344 øverst i
dette dokumentet for status.

**Forrige milepæl (uendret): D-341: FUNN + FIKS
- Charlie svarte FORTSATT 400 (gemini/gemma_hosted/anthropic) etter at D-340 (merget, PR #200) var
deployet på NAS-en (Tobias sin egen `docker logs`-paste viste D-106-diagnostikken direkte).** D-340
løste riktig modellnavn, men avdekket en HELT SEPARAT skjema-inkompatibilitet mot Google sitt
Generative Language API. Rotårsak, verifisert offline mot de EKTE registrerte verktøy-skjemaene: (1)
`modules/memory/src/extraction.ts` sitt LLM-uttrekk-skjema (`additionalProperties: false`) sendes
RÅTT som `responseSchema` til gemini/gemma_hosted - INGEN sanering fantes for `responseSchema` noe
sted (kun for verktøy-parametre, D-204). (2) `mesh-bridge.ts` sender ALLE ~400 registrerte verktøy på
HVER melding (D-289) - Google Sheets sin celleverdi-union (`z.union([string,number,boolean])`)
produserer `anyOf`, IKKE støttet av Google sitt Schema-format; siden Gemini validerer HELE
verktøy-arrayet FØR generering, slår disse TO verktøyene ut ALLE 400 samtidig. **Fikset:** ny delt
`sanitizeGeminiSchema()` (`types.ts`, erstatter `gemma.ts` sin gamle kun-tools `stripAdditionalProperties()`)
- fjerner `additionalProperties` rekursivt OG kollapser `anyOf`/`oneOf`/`allOf` til en
tom, permissiv skjema (trygt - `ToolGateway.execute()` validerer uansett alltid mot den ekte
Zod-typen). Brukt for `gemma.ts` sine `tools` (uendret atferd) OG NÅ `responseSchema` i BÅDE
`gemini.ts`/`gemma.ts` (nytt). **Anthropic sin `invalid_request_error` er IKKE fikset** - Anthropic
støtter standard JSON Schema markant bredere enn Google, samme rotårsak forklarer den ikke uten
videre bevis; blir praktisk ikke-blokkerende så snart gemini/gemma_hosted lykkes først i
fallback-kjeden. Nye tester: `conformance.test.ts` (+2). `pnpm -w typecheck` (33/33)/eslint rene,
123/123 targeted grønt. Se D-341.

**Forrige milepæl (MERGET, PR #200): D-340: FUNN + FIKS
- Charlie svarte "Noe gikk galt under generering" på HVER melding etter NAS-deployen av PR #199/
#159 (Tobias direkte i chat: "HVORFOR FUNGERER IKKE JARVIS").** Rotårsak, host-bevist via
`docker logs local-api-1`: en systemisk "tom-streng-er-ikke-usatt"-bug (SAMME klasse D-236 allerede
fikset for `EnvSecretProvider.get()`, ALDRI generalisert videre) - `docker compose` sin `env_file`
setter en variabel til en FAKTISK tom streng når `.env` har `NAVN=` uten verdi, men samtlige
provider-adaptere (anthropic/gemini/openai/gemma/kimi/ollama/local-llm) og `InfisicalSecretProvider`
leste default-modell/-miljø med rå `process.env[X] ?? "default"` (`??` fanger KUN null/undefined).
Alle tre modell-leverandører (`gemma_local`/`gemini`/`anthropic`) var derfor samtidig UNAVAILABLE
(`no_eligible_provider`). `anthropic.ts` manglet i tillegg HELT D-106 Defekt B sin trygge
feilsøkings-diagnostikk (nå fikset, matcher gemini/gemma/kimi). **Fikset:** nye
`envOrDefault()`/`firstNonEmptyEnv()`-hjelpere (`packages/provider-adapters/src/types.ts`), brukt i
alle sju adaptere; `gateway.ts` sin `InfisicalSecretProvider.env`-default byttet `??`→`||`. Nye
tester: `conformance.test.ts` (+3) + `d213-writable-secret-provider.test.ts` (+1). `pnpm -w
typecheck` (33/33) og `npx eslint` begge rene. **Utvidet sveip** (samme økt, mens PR #200 ventet på
CI): repo-bred grep fant seks flere ekte forekomster av samme bug utenfor provider-adapters -
`JARVIS_BROWSER_GATEWAY_PORT` (browser-gateway sin port, `Number("")` er 0), `JARVIS_GEMMA_LOCAL_MODEL`
(2 steder, bypasset adapterens egen fiks), `JARVIS_GOOGLE_ACCOUNT` (7 steder: worker-main/email-
ingress/business-event-sync/live-transports×3/conversation-graph + 2 host-scripts) - alle rettet med
`||`. `pnpm -w typecheck` re-kjørt (33/33), eslint rent, `browser-gateway` sin DB-uavhengige
testsuite 9/9 grønt; de øvrige sveip-rettede stedene er DB-avhengige og IKKE kjørt denne runden
(sandkasse-begrensning, se under). Se D-340 for full detalj.

**UAVKLART BLOKKERING (krever Tobias sin egen handling, IKKE en kodefiks):** Vercel/dashbordets
connector-credentials 403'et samtidig (`tool_failed:infisical_login_401`) - `InfisicalSecretProvider.
login()` bruker KUN `clientId`/`clientSecret`, INGEN `??`-bug der. Dette er et reelt, uverifisert
credential-problem i NAS-ens `.env` (`INFISICAL_CLIENT_ID`/`_CLIENT_SECRET` - trolig utløpt/aldri
faktisk provisjonert). Tobias må selv sjekke/regenerere Infisical-maskinidentiteten (admin-UI på
NAS-en, port 3060) - IKKE gjettet frem her uten host-bevis.

**Forrige milepæl (MERGET, PR #199): D-337+D-338+D-339 - GCE-connector (Google Compute Engine,
servere) + MCP Zapier-klient (KUN discovery) + Playwright lokal nettleserautomasjon (KUN
read-only).** Se D-337/D-338/D-339 i DECISIONS_AND_ASSUMPTIONS.md for full detalj.

**Forrige milepæl (MERGET, PR #159): D-250 NAS-migreringsrunbook - Jarvis kjører nå i produksjon på
Tobias sin UGREEN-NAS (bekreftet direkte i chat: "den kjører på nas-en nå").** PC-en er tilbake til
utviklings-/GPU-maskin. Se D-250.

**Åpen, ikke-merget: PR #200 (kosmetisk) - inline SVG-favicon lagt til `voice.html`/`dashboard.html`
for å fjerne en harmløs `/favicon.ico 404`-konsollfeil Tobias så i Charlie.**

**Neste:** commit/push D-340-fiksen, ny PR, vent på CI, merge under D-192. Deretter: verifiser med
Tobias at Charlie faktisk svarer normalt igjen på NAS-en etter redeploy (krever `git pull` +
`docker compose ... up -d --build` på NAS-en for denne fiksen), og følg opp Infisical-
credential-blokkeringen over. Gjenstående backlog uendret fra forrige sveip: `apple_music`/`folio`,
`homekit`/enhets-spesifikke punkter, Home Assistant sin transport (D-336), `openai_realtime`/
`livekit` (Q-42), og `browser.click`/`fill_form`/`submit` (D-339 sin utsatte mutasjonshalvpart).

**Forrige milepæl (uendret): D-336: FUNN, IKKE en full byggeslice - Home Assistant sin transport
BLE IKKE bygget (en genuin, ubekreftet room→entity-mapping-avgjørelse), MEN `philips_hue` sin
backlog-plassholder FJERNET HELT (ren ALLEREDE_DEKKET-rydding).** Se D-336 i
DECISIONS_AND_ASSUMPTIONS.md for full detalj.

**Forrige milepæl (uendret): D-335: Meta Ads bygget som en Growth Core-ADAPTER, lukker det siste
D-316-notat-funnet med faktisk kode.** Se D-335 i DECISIONS_AND_ASSUMPTIONS.md for full detalj.

**Forrige milepæl (uendret): D-334: SJETTE og SISTE av de seks D-64-port-krevende faktisk bygget -
Pipedrive, kun transport-laget. Hele D-64-gate-connector-FAMILIEN er nå fullført i kode.** Se D-334
i DECISIONS_AND_ASSUMPTIONS.md for full detalj.

**Forrige milepæl (uendret): D-333: FEMTE av de seks D-64-port-krevende faktisk bygget - HubSpot,
kun transport-laget.** Se D-333 i DECISIONS_AND_ASSUMPTIONS.md for full detalj.

**Forrige milepæl (uendret): D-332: FJERDE av de seks D-64-port-krevende faktisk bygget - Linear,
kun transport-laget.** Se D-332 i DECISIONS_AND_ASSUMPTIONS.md for full detalj.

**Forrige milepæl (uendret): D-331: TREDJE av de seks D-64-port-krevende faktisk bygget - Jira,
kun transport-laget.** Se D-331 i DECISIONS_AND_ASSUMPTIONS.md for full detalj.

**Forrige milepæl (uendret): D-330: ANDRE av de seks D-64-port-krevende faktisk bygget - Trello,
kun transport-laget.** Se D-330 i DECISIONS_AND_ASSUMPTIONS.md for full detalj.

**Forrige milepæl (uendret): D-327: FJERDE og FAKTISK SISTE video-gen-familie-slice - Higgsfield
bygget som en ORDINÆR `ToolGateway`-connector, MEN med et EKSPLISITT kaller-oppgitt `model_path` i
stedet for en hardkodet default-modell.** Se D-327 i DECISIONS_AND_ASSUMPTIONS.md for full detalj.

**Forrige milepæl (uendret): D-326: FUNN, IKKE en byggeslice - `playwright`/`google_cloud` er
fortsatt for VAGE til å bygge, nå FORMALISERT med et eget Q-nummer (Q-41).** Se D-326 i
DECISIONS_AND_ASSUMPTIONS.md for full detalj.

**Forrige milepæl (uendret): D-325: FUNN, IKKE en byggeslice - Zapier sin gamle NLA REST-API er
SUNSET, leverandøren peker nå til en MCP-server, IKKE en REST-connector.** Se D-325 i
DECISIONS_AND_ASSUMPTIONS.md for full detalj.

**Forrige milepæl (uendret): D-324: TREDJE og
SISTE video-gen-familie-slice - Google Veo bygget som en ORDINÆR `ToolGateway`-connector** (Tobias
direkte i chat: "Fortsett mens ci kjører" - mens PR #195/D-323 sin CI fortsatt kjørte). Fullfører
alle tre opprinnelig identifiserte video-gen-punkter (runway/kling/google_veo) i samme sveip.
Kritisk D-64-funn FØR bygging: Google Veo kjøres over den SAMME Gemini API-vert/auth-form
(`generativelanguage.googleapis.com`, `x-goog-api-key`) som `gemini` sin EKSISTERENDE
model_provider-oppføring (verifisert direkte mot EKSISTERENDE kildekode, `gemini.ts`) - MEN
`predictLongRunning` er en STRUKTURELT ULIK kapabilitet (videogenerering, ikke tekst-fullføring) -
egen `tool_id`, SAMME "samme konto, ulik kapabilitet"-presedens som OpenAI Images (D-316) fikk for
`openai`. Bygget `GoogleVeoTransport` (`live-transports.ts`) - tre handlinger: `list_models`
(klasse A, `GET /v1beta/models`, brukt som `live_test`), `generate_video` (klasse B,
`POST /v1beta/models/{model}:predictLongRunning`, EKTE kostnad per kall - ALDRI `live_test`) og
`get_task_status` (klasse A, `GET /v1beta/{operation_name}` - PÅKREVD polling av Google sin
standard long-running-operation-kontrakt). `connector-registry.ts` sin D-232-plassholder oppdatert
i place (`category: "backlog"` → `"tool_gateway"`, credential_refs UENDRET - kun én nøkkel var
alltid korrekt). Wiret inn i BÅDE `main.ts` og `worker-main.ts` med TOM konstruktør (bump 20→21 i
begge "tom konstruktør"-tellinger). NY
`modules/tool-gateway/test/d324-google-veo-transport.test.ts` (12 tester).
`connector-registry.test.ts`/`drive-runtime-wiring.test.ts` oppdatert (21 gjenværende
backlog-punkter, 40 bygde, live_test-telling 35→36, 61 totalt UENDRET). `pnpm --filter
@jarvis/tool-gateway typecheck`/`pnpm --filter @jarvis/api typecheck`/`npx eslint` rene. Se D-324 i
DECISIONS_AND_ASSUMPTIONS.md.

**Forrige milepæl (uendret): D-323: ANDRE video-gen-familie-slice - Kling bygget som en ORDINÆR
`ToolGateway`-connector, MEN med en STRUKTURELT ANNERLEDES autentisering (selv-generert JWT).** Se
D-323 i DECISIONS_AND_ASSUMPTIONS.md for full detalj.

**Forrige milepæl (uendret): D-322: FØRSTE video-gen-familie-slice - Runway bygget som en ORDINÆR
`ToolGateway`-connector.** Se D-322 i DECISIONS_AND_ASSUMPTIONS.md for full detalj.

**Forrige milepæl (uendret): D-321: Telnyx bygget som en ORDINÆR `ToolGateway`-connector, IKKE en
`SpeechAdapter`.** Se D-321 i DECISIONS_AND_ASSUMPTIONS.md for full detalj.

**Forrige milepæl (uendret): D-320: ANDRE tale-backlog-slice - Deepgram bygget som NY
`SttAdapter`, SAMME mønster som ElevenLabs D-319.** Se D-320 i DECISIONS_AND_ASSUMPTIONS.md for
full detalj.

**Forrige milepæl (uendret): D-319: FØRSTE tale-backlog-slice - ElevenLabs bygget som NY
`TtsAdapter`, IKKE en `ToolGateway`-connector.** Se D-319 i DECISIONS_AND_ASSUMPTIONS.md for full
detalj (samme mønster D-320 gjenbrukte identisk for Deepgram/STT).

**Forrige milepæl (uendret): D-318: registeropprydning - "Microsoft 365" fjernet HELT som egen
backlog-plassholder** (Tobias direkte
i chat: "fortsett å jobbe", fortsatt gjennomgang av D-231-backlogen etter D-192-merge av PR
#192/#193). `INTEGRATIONS.md` sin Microsoft 365-rad var stale siden D-310 landet: sa fortsatt
`NY_BACKLOG`, men Microsoft sin praktiske ekvivalent til Gmail+Drive er NÅ FAKTISK komplett -
`microsoft_outlook` (D-310, e-post) + `onedrive` (D-309, fillagring), begge Microsoft Graph
v1.0. SAMME "ALLEREDE_DEKKET, ingen egen connector nødvendig"-presedens som Google Docs (dekkes
av Google Drive). `microsoft_365`-oppføringen (`category: "backlog"`,
`JARVIS_MICROSOFT_365_TOKEN`) FJERNET HELT fra `connector-registry.ts` (IKKE bygget - ren
dekningserkjennelse, ingen kode-slice). `.env.example` ryddet, `INTEGRATIONS.md` raden endret til
`ALLEREDE_DEKKET (D-318)` med eksplisitt presisering at BREDERE M365-flater (Teams/SharePoint/
Excel Online/delt kalender) forblir ubygd/ubedt - krever fersk, presist scopet instruks fra
Tobias om ønsket, ALDRI stille antatt dekket. `connector-registry.test.ts` oppdatert (28→27
gjenværende backlog-punkter, 64→63 totale registeroppføringer - IKKE en byggeslice, så "bygde"-
tallet er uendret på 36), ny dedikert "BEVISST IKKE registrert"-test lagt til (samme mønster som
Supabase/Neo4j/1Password/Windows/macOS, D-232/D-290). `pnpm --filter @jarvis/tool-gateway
typecheck` og `npx eslint` på begge endrede filer rene. `connector-registry.test.ts` isolert:
18/18 grønt. Bredere `modules/tool-gateway apps/api`-suite: 513 reelle tester grønt (12 filer
feilet KUN på kjent, forhåndseksisterende embedded-Postgres `/tmp`-tillatelsesfeil, uendret av
denne posten). Se D-318 i DECISIONS_AND_ASSUMPTIONS.md.

Underveis vurdert og bevisst IKKE forsøkt bygget denne runden: Zapier (backlog) - forsøkte å
verifisere Zapier NLA-API-et sin gjeldende status/endepunkter via `WebFetch` mot
`docs.zapier.com`, men nettverksegress til dokumentasjonsdomener er blokkert denne økten (SAMME
D-297-mønster som gjentatte ganger tidligere) - IKKE bygget på gjettet/muligens utdatert
API-kunnskap, per CLAUDE.md regel 12. Video-gen-familien (higgsfield/runway/kling/google_veo) og
resten av de harder-tier-kategoriene (vage/nye-auth-mønstre/ikke-cloud-API/D-64-gate) står fortsatt
som beskrevet i "Nytt merknad"-seksjonen under - venter på Tobias sitt retningsvalg eller en
uttrykkelig instruks om å bygge under eksplisitt lavere-sikkerhet-forbehold.

**Forrige milepæl (uendret): PR #192 (D-311 til D-317) MERGET til `main`, deretter oppfølgings-PR
#193 (kun docs) OGSÅ MERGET til `main`.** (to-forelder-merge
`9453f737f7763fb9d76df965aa475380aa226e5d`, under D-192 stående fullmakt - Tobias direkte til
stede i chat-økten hele veien, ingen separat ChatGPT-arkitekt-forhåndsreview for dette scopet).
Fersk HEAD-/base-guard rett før merge bekreftet uendret `head.sha bf8a4687.../base.sha
5cc6aeaa...` på tvers av to konsekutive `pull_request_read`-kall, `mergeable_state: "clean"`, CI
grønt på begge runs (`pull_request` #1218 og `push` #1217, begge `conclusion: "success"`) - PR-en
ble markert `draft: false` rett før selve merge-kallet (påkrevd av GitHub for å tillate merge).

PR-en dekket TO strukturelt forskjellige spor, landet på samme branch fordi det var øktens eneste
designerte branch:

**Del 1 (connector-byggeslicer):** D-311 n8n, D-312 gitleaks-CI-fiks, D-313 Spotify (EKTE OAuth2
refresh_token-utveksling), D-314 WhatsApp (Meta Graph API), D-315 Make (`Authorization: Token`),
D-316 OpenAI Images (egen `tool_id` fra `openai` sin model_provider-oppføring).

**Del 2 (D-317, IKKE en connector):** modell-selvbevissthet bygget inn i `check_my_capabilities`
(Tobias direkte i chat, eksplisitt bestilling: "bygg modell-selvbevissthet inn i
check_my_capabilities", svar på hans eget funn at Charlie strukturelt ikke kunne vite hvilken
modell/leverandør som faktisk svarte). `ToolCallRequest.provider`/`.model` var ALLEREDE stemplet
av hver adapter og ALLEREDE tilgjengelig UENDRET i `MeshToolExecutor.execute()` - ingen ny
datakilde nødvendig. Løsningen trer denne trusted-lag-fakta gjennom SAMME kanal som
`identity`/`approval` (D-68) - ALDRI via `parameters` (der en modell selv kunne LYVE om egen
identitet): `ToolInvocationContext`/`ToolGateway.execute()` (`gateway.ts`) fikk et nytt valgfritt
`servingModel?: {provider, model}`-felt; `MeshToolExecutor.execute()` (`mesh-bridge.ts`) sender
det NÅ på ALLE mesh-dispatchede kall; `ExecutiveTransport`/`ExecutiveService.getCapabilityStatus()`
leser/returnerer det; `CapabilityStatus` fikk `serving_model: {provider, model} | null`. Zod-
`input_schema`-en for `get_capability_status` er BEVISST UENDRET (streng, ingen ekstra felt) -
INGEN vei for en modell å injisere en falsk verdi via `parameters`, bevist eksplisitt med to
adversarielle tester. `modules/executive/test/capability-status.test.ts` utvidet 13→19 tester.

**Kvalitetsgates (bekreftet FØR merge):** `pnpm -w typecheck` (32/32 pakker) og `npx eslint` på
alle endrede filer - begge rene. `modules/tool-gateway modules/executive`-suite: 568/568 reelle
tester grønt (13 filer feilet KUN på kjent, forhåndseksisterende embedded-Postgres `/tmp`-
tillatelsesfeil). gitleaks v8.24.3 kjørt lokalt mot hele historikken FØR push - "no leaks found".

Se D-311 til D-317 i DECISIONS_AND_ASSUMPTIONS.md for full detalj per post.

**Neste:** fortsett systematisk gjennom de resterende ~28 backlog-connectorene, ELLER avvent
Tobias sitt retningsvalg på de harder-tier kategoriene (meta_ads/Folio/vage entries/nye auth-
mønstre/ikke-cloud-API/lavere-sikkerhet video-gen) beskrevet i "Nytt merknad"-seksjonen under.

**Forrige milepæl (uendret): D-316: OpenAI Images-connectoren bygget fullt ut - TJUEANDRE
konkrete byggeslice, SAMME åpne branch/PR (#192) som n8n D-311/Spotify D-313/WhatsApp D-314/Make
D-315.** `OpenAIImagesTransport` (`live-transports.ts`) - OpenAI Images API, EGEN `tool_id` fra
`openai` sin model_provider-oppføring (ModelGateway) - strukturelt ulik kapabilitet
(bildegenerering, ikke tekst-fullføring). To handlinger - `list_models` (klasse A, GRATIS/
sideeffekt-fritt, brukt som `live_test`) og `generate_image` (klasse B, EKTE skrivehandling med
REELL kostnad per kall - D-41, ALDRI brukt som live_test). `OPENAI_IMAGES_LIVE_GATE=
PENDING_CREDENTIALS`. PR #192 sin tittel/body dekker D-311+D-313+D-314+D-315+D-316 - allerede
committet OG pushet (`81f880e`). CI-notifikasjoner mottatt har GJENTATTE GANGER referert eldre,
allerede-forbikjørte head_sha-er (b50bf5c, a14cde4, 387e245, 8bc5f6f, 19cad8f) - verifisert stale mot
en fersk `pull_request_read`/`actions_list`-sjekk hver gang (ingen nye røde funn på gjeldende
HEAD) - IKKE reelle, uadresserte CI-funn.

**Nytt merknad (viktig, IKKE stille omgått):** før neste backlog-connector plukkes, to funn fra
denne sveipen:
1. **`meta_ads` er IKKE en enkel ToolGateway-connector-kandidat.** `modules/growth` EIER allerede en
   kanonisk kampanje-/annonseforbruk-domenemodell (`marketing_campaigns`/`marketing_spend_events`/
   `marketing_campaign_tracking_tags`, JARVIS_CANONICAL) - Google Ads er BEVISST bygget som en
   D-64-korrekt ADAPTER inn i DENNE modellen (`modules/growth/src/google-ads-transport.ts`, egen
   doc-kommentar sier dette eksplisitt), IKKE som en frittstående `ToolGateway`-connector med egne
   rå handlinger. Meta Ads ville trengt SAMME adapter-arkitektur (skrive inn i de eksisterende
   kanoniske tabellene via `modules/growth` sin egen service), IKKE det enkle "ny `ToolTransport` +
   to `ToolDefinition`-er"-mønsteret brukt for Slack/Discord/n8n/Spotify/WhatsApp - en vesentlig
   større undersøkelse/byggeoppgave, ikke gjettet frem her. `meta_ads` sin registeroppføring har
   category `"backlog"` (IKKE `"backlog_d64_gate"`) i dag - dette er en presis rettelse: den
   BURDE regnes i samme "krever egen D-64-undersøkelse FØR bygging"-klasse som de seks eksplisitte
   D-64-gate-punktene, selv om registeret ikke merker den slik ennå.
2. **`Folio`** sin eneste kildedokumentasjon (`01_Jarvis_Masterplan_v2.1.md` linje 316: "Fiken/Folio
   og økonomidata") og `INTEGRATIONS.md` sin egen note ("kun tidligere vag plassholder") gir IKKE
   nok til å identifisere en konkret leverandør/API trygt - bygging her ville vært et gjettet
   API-endepunkt, IKKE trent kunnskap om en navngitt, kjent leverandør (i motsetning til Spotify/
   WhatsApp/Meta Graph API, som ER veldokumenterte, kjente API-er). Avventer et presist svar fra
   Tobias om hvilken faktisk leverandør "Folio" betyr her FØR noe bygges, i stedet for å gjette.
3. **Etter D-316 er de gjenværende ~27 backlog-punktene EN ANNEN risikoklasse enn de 22
   connectorene bygget så langt i denne sveipen** (alle sammen stabile, velkjente, veldokumenterte
   plattformer - Slack/Discord/n8n/Spotify/WhatsApp/Make/OpenAI osv.). Fire undergrupper krever
   enten avklaring eller en egen vurdering FØR bygging, ikke stille gjettet:
   - **`microsoft_365`/`google_cloud`/`playwright`** er for VAGE til å identifisere en konkret,
     avgrenset API-kapabilitet (Microsoft 365/Google Cloud dekker hundrevis av del-API-er hver;
     Playwright er et open source-BIBLIOTEK uten egen API-nøkkel-modell i det hele tatt - selve
     plassholderen `JARVIS_PLAYWRIGHT_API_KEY` gir mistanke om en feil-scopet backlog-oppføring).
   - **`apple_music`/`apns`** krever ES256-JWT-signering (asymmetrisk nøkkelpar, team-ID/key-ID fra
     Apple Developer) - strukturelt ulikt ALLE credential-mønstre bygget så langt (statisk
     Bearer-token/OAuth2 refresh-token). Apple Music sin PERSONLIGE bibliotek-skriving krever i
     tillegg en separat "Music User Token" som KUN kan hentes via MusicKit JS i en nettleser
     (Apple sin egen flyt) - IKKE oppnåelig headless fra en server-side connector uten ny
     nettleser-basert auth-infrastruktur.
   - **`ios_shortcuts`/`apple_watch`/`apple_shortcuts`** er enhetssside automasjon (krever en
     følge-app på selve enheten som mottar triggere via push/URL-skjema) - IKKE en cloud REST-API i
     det hele tatt, passer strukturelt IKKE inn i det etablerte "ToolTransport mot et vertsnavn"-
     mønsteret uten helt ny infrastruktur.
   - **`higgsfield`/`runway`/`kling`/`google_veo`** (generativ video-AI) har LAVERE trent-kunnskap-
     sikkerhet enn de 22 allerede bygde connectorene - mindre/raskere-bevegende leverandører med
     mindre stabile, mindre kanoniske API-flater i treningsdata. Vurderes likevel bygget ETT AV
     GANGEN under SAMME D-297-forbehold som resten (aldri denne-økten-verifisert), men med et
     EKSPLISITT lavere-sikkerhet-merke i beslutningsloggen per connector - IKKE behandlet som
     samme sikkerhetsnivå som f.eks. Spotify/WhatsApp uten å si det.

**Neste:** committe/pushe D-316, oppdatere PR #192 sin tittel/body til å dekke
D-311+D-313+D-314+D-315+D-316, la CI kjøre og merge under D-192 når grønt. Deretter fortsett
systematisk gjennom de resterende ~27 reelt enkle backlog-connectorene (utenom meta_ads/Folio til
over er avklart) - unngå de seks `backlog_d64_gate`-punktene
(hubspot/pipedrive/linear/jira/trello/todoist) til en egen D-64-sync-adapter-undersøkelse er gjort
for hver, unngå homekit/philips_hue (skal rute via Home Assistant), og unngå de voice-relaterte
backlog-punktene (openai_realtime/elevenlabs/deepgram/livekit/telnyx) til en kort D-64-lignende
sjekk mot `SpeechAdapter`-arkitekturen (CLAUDE.md regel 3/5, task #125 lokale
whisper.cpp/piper-adaptere) er gjort. For de gjenværende genererings-connectorene
(higgsfield/runway/kling/google_veo) følg D-316 sin presedens: bruk en gratis/sideeffekt-fri
handling som `live_test`, ALDRI selve den kostnadsbærende genererings-handlingen.

**Forrige milepæl (uendret): D-315: Make-connectoren bygget fullt ut - TJUEFØRSTE konkrete
byggeslice.** `MakeTransport` (`live-transports.ts`) - Make sitt API v2, `Authorization: Token
<token>`. To handlinger - `get_current_user` (klasse A) og `run_scenario` (klasse B, EKTE
skrivehandling - D-41). `MAKE_LIVE_GATE=PENDING_CREDENTIALS`. Se D-315 i
DECISIONS_AND_ASSUMPTIONS.md.

**Forrige milepæl (uendret): D-314: WhatsApp-connectoren bygget fullt ut - TJUENDE konkrete
byggeslice.** `WhatsAppTransport` (`live-transports.ts`) - WhatsApp Business Cloud API (Meta Graph
API). To handlinger - `get_phone_number_info` (klasse A) og `notify` (klasse B, EKTE
skrivehandling - D-41). Samtidig rettet en D-312/D-313-nummereringsfeil (Spotify sin wiring var
feilaktig merket "D-312" - rettet til "D-313" overalt, testfilen omdøpt). `WHATSAPP_LIVE_GATE=
PENDING_CREDENTIALS`. Se D-314 i DECISIONS_AND_ASSUMPTIONS.md.

**Forrige milepæl (uendret): D-313: Spotify-connectoren bygget fullt ut - NITTENDE konkrete
byggeslice.** `SpotifyTransport` (`live-transports.ts`) - FØRSTE connector i denne sveipen med en
EKTE OAuth2 `refresh_token`→`access_token`-utveksling PER kall. To handlinger -
`get_currently_playing` (klasse A) og `add_to_queue` (klasse B, EKTE skrivehandling - D-41).
`SPOTIFY_LIVE_GATE=PENDING_CREDENTIALS`. Se D-313 i DECISIONS_AND_ASSUMPTIONS.md.

**Forrige milepæl (uendret): D-311: n8n-connectoren bygget fullt ut - ATTENDE konkrete
byggeslice.** `N8nTransport` (`live-transports.ts`) - `X-N8N-API-KEY`-header (IKKE `Authorization:
Bearer`) mot n8n sitt REST-API v1. TYPISK selv-hostet (SAMME resolver-closure-mønster som Grafana
D-305/Prometheus D-306). To handlinger - `list_workflows` (klasse A) og `activate_workflow` (klasse
B, EKTE skrivehandling). `N8N_LIVE_GATE=PENDING_CREDENTIALS`. Se D-311 i
DECISIONS_AND_ASSUMPTIONS.md.

**Forrige milepæl (uendret): D-310: Microsoft Outlook-connectoren bygget fullt ut - SYTTENDE
konkrete byggeslice, FØRSTE etter D-192-merge av PR #190, tilbake til ett-connector-per-PR.**
`MicrosoftOutlookTransport` (`live-transports.ts`) - `Authorization: Bearer` mot Microsoft Graph
v1.0. To handlinger - `list_messages` (klasse A) og `send_mail` (klasse D - SAMME klassifisering
som Gmail sin `email.send`). Inkluderte også en CI-fiks (D-310a: fjernet et hardkodet
`"notion"`-navn i `d242-connector-health-sweep.test.ts` som D-308 hadde gjort falskt; byttet til en
dynamisk `NO_LIVE_TEST_IDS`-sjekk). `MICROSOFT_OUTLOOK_LIVE_GATE=PENDING_CREDENTIALS`. Se
D-310a/D-310 i DECISIONS_AND_ASSUMPTIONS.md.

**Forrige milepæl (uendret): D-309: OneDrive-connectoren bygget fullt ut - SEKSTENDE konkrete
byggeslice, bygget PARALLELT mens PR #190 (D-301 til D-308) sin CI fortsatt kjørte.**
`OneDriveTransport` (`live-transports.ts`) - `Authorization: Bearer` mot Microsoft Graph v1.0. To
handlinger - `list_folder` (klasse A) og `create_folder` (klasse B, EKTE skrivehandling). SAMME
"fil-lagring"-domenestatus som Dropbox (D-307). `ONEDRIVE_LIVE_GATE=PENDING_CREDENTIALS`. Se D-309
i DECISIONS_AND_ASSUMPTIONS.md.

**Forrige milepæl (uendret): D-308: Notion-connectoren bygget fullt ut - FEMTENDE konkrete
byggeslice, bygget PARALLELT mens PR #190 (D-301 til D-307) sin CI fortsatt kjørte.**
`NotionTransport` (`live-transports.ts`) - `Authorization: Bearer` PLUSS en fast `Notion-Version:
2022-06-28`-header mot Notion sitt REST-API v1. To handlinger - `search` (klasse A) og
`create_page` (klasse B, EKTE skrivehandling). Bevisst DEFERRED: `rollback_procedure` er manuell
arkivering. `NOTION_LIVE_GATE=PENDING_CREDENTIALS`. Se D-308 i DECISIONS_AND_ASSUMPTIONS.md.

**Forrige milepæl (uendret): D-307: Dropbox-connectoren bygget fullt ut - FJORTENDE konkrete
byggeslice, bygget PARALLELT mens PR #190 (D-301 til D-306) sin CI fortsatt kjørte.**
`DropboxTransport` (`live-transports.ts`) - `Authorization: Bearer` mot Dropbox API v2
(`api.dropboxapi.com/2/files/...`, JSON-RPC-lignende POST-kall). To handlinger - `list_folder`
(klasse A, lesing) og `create_folder` (klasse B, EKTE skrivehandling). Bevisst DEFERRED: ekte
fil-INNHOLD-opplasting/nedlasting er IKKE bygget. `DROPBOX_LIVE_GATE=PENDING_CREDENTIALS`. Se
D-307 i DECISIONS_AND_ASSUMPTIONS.md.

**Forrige milepæl (uendret): D-306: Prometheus-connectoren bygget fullt ut - TRETTENDE konkrete
byggeslice, bygget PARALLELT mens PR #190 (D-301 til D-305) sin CI fortsatt kjørte.**
`PrometheusTransport` (`live-transports.ts`) - SAMME "typisk selv-hostet"-struktur som Grafana
(D-305): base-URL må konfigureres (`JARVIS_PROMETHEUS_API_BASE_URL`), resolver-closure. To
handlinger - `query`/`query_range` - begge klasse A, INGEN skrivehandling finnes. Fullfører
"observability-paret" (Grafana+Prometheus). `PROMETHEUS_LIVE_GATE=PENDING_CREDENTIALS`. Se D-306 i
DECISIONS_AND_ASSUMPTIONS.md.

**Forrige milepæl (uendret): D-305: Grafana-connectoren bygget fullt ut - TOLVTE konkrete
byggeslice, bygget PARALLELT mens PR #190 (D-301+D-302+D-303+D-304) sin CI fortsatt kjørte.**
`GrafanaTransport` (`live-transports.ts`) - FØRSTE connector i denne rekken som er TYPISK selv-
hostet - base-URL må konfigureres (`JARVIS_GRAFANA_API_BASE_URL`), resolver-closure, SAMME mønster
som Sentry sin org-slug (D-297). To handlinger - `search_dashboards`/`get_dashboard`.
`GRAFANA_LIVE_GATE=PENDING_CREDENTIALS`. Se D-305 i DECISIONS_AND_ASSUMPTIONS.md.

**Forrige milepæl (uendret): D-304: Google Routes-connectoren bygget fullt ut - ELLEVTE konkrete
byggeslice, bygget PARALLELT mens PR #190 (D-301+D-302+D-303) sin CI fortsatt kjørte.**
`GoogleRoutesTransport` (`live-transports.ts`) mot det ELDRE, stabile Directions-/Distance
Matrix-API-et - API-nøkkel som `key`-QUERY-PARAMETER. Fullfører "Google-lokasjons-trioen"
(Maps/Places/Routes). To handlinger - `get_directions`/`get_distance_matrix`. `GOOGLE_ROUTES_
LIVE_GATE=PENDING_CREDENTIALS`. Se D-304 i DECISIONS_AND_ASSUMPTIONS.md.

**Forrige milepæl (uendret): D-303: Google Places-connectoren bygget fullt ut - TIENDE konkrete
byggeslice, bygget PARALLELT mens PR #190 (D-301+D-302) sin CI fortsatt kjørte.**
`GooglePlacesTransport` (`live-transports.ts`) mot det ELDRE, stabile Places-API-et - API-nøkkel
som `key`-QUERY-PARAMETER. To handlinger - `search_places`/`get_place_details`. `GOOGLE_PLACES_
LIVE_GATE=PENDING_CREDENTIALS`. Se D-303 i DECISIONS_AND_ASSUMPTIONS.md.

**Forrige milepæl (uendret): D-302: Exa-connectoren (nevralt websøk) bygget fullt ut - NIENDE
konkrete byggeslice, bygget PARALLELT mens PR #190 (D-301 Tavily) sin CI fortsatt kjørte.**
`ExaTransport` (`live-transports.ts`) mot `POST https://api.exa.ai/search`/`/findSimilar` -
API-nøkkel som `x-api-key`-HEADER. TO separate, EGNE dokumenterte endepunkter
(`web_search`/`find_similar`), ULIK Tavily sitt delte endepunkt. `EXA_LIVE_GATE=
PENDING_CREDENTIALS`. Se D-302 i DECISIONS_AND_ASSUMPTIONS.md.

**Forrige milepæl (uendret): D-301: Tavily-connectoren (websøk) bygget fullt ut - ÅTTENDE konkrete
byggeslice, FØRSTE etter at PR #189 (D-297+D-298+D-299+D-300) ble merget og lukket - tilbake til
ett-connector-per-PR-mønsteret.** `TavilyTransport` (`live-transports.ts`) mot
`POST https://api.tavily.com/search` - API-nøkkel som `api_key`-FELT I POST-BODY-en (IKKE en header,
ULIK Sentry/Brave Search). Kun ÉTT reelt dokumentert endepunkt kjent - `web_search`/`news_search`
skiller seg KUN på et `topic`-body-felt (general/news) mot SAMME endepunkt. `TAVILY_LIVE_GATE=
PENDING_CREDENTIALS`. Se D-301 i DECISIONS_AND_ASSUMPTIONS.md.

**Forrige milepæl (uendret): D-297+D-298+D-299+D-300 MERGET til `main`** (PR #189, to-forelder-merge
`e050799`, under D-192 stående fullmakt - se blokkene under for full begrunnelse per D-nummer). Alle
55 nye tester + `pnpm -w typecheck`/`npx eslint` grønt i CI. **D-300 er nå LIVE PÅ `main`:**
`LlmExtractionAdapter` erstatter D-287 sin for-strenge `RuleBasedExtractor` som produksjons-extractor
for samtaleminne. **Ærlighet om deploy, uendret:** denne sesjonen har INGEN tilgang til Tobias sin
NAS - fiksen er nå merget, men Tobias må selv `git pull` + rebuilde/redeploye på NAS-en for å faktisk
teste den live på telefonen.

**Forrige milepæl (uendret): D-300: KRITISK
MINNEFUNN + FIKS - LLM-basert minneuttrekk erstatter D-287 sin for-strenge regelbaserte extractor**
(Tobias direkte i chat: "husker han ingenting... vi trodde det fungerte fungerte det ikke", etter
live telefon-testing). D-287 (allerede på `main`) sin `RuleBasedExtractor` krevde ETT av kun fire
navngitte signalord-mønstre for HVER kandidat - D-285 sin "live-bekreftede" test ("pappa heter
Henrik") traff PRESIST det ene mønsteret som overlevde, IKKE representativt for normal samtale, som
derfor har blitt systematisk UTELATT fra minnet siden D-287 ble merget. Tobias valgte eksplisitt
"bygg ekte LLM-basert uttrekk" (fremfor "utvid regex") da han fikk begge alternativene.
`LlmExtractionAdapter` (`modules/memory/src/extraction.ts`) - PRESIST det `ExtractionAdapter`-
grensesnittet alltid var designet for ("LLM-assistert uttrekk... kobles på samme grensesnitt senere"),
aldri bygget før nå. `purpose: "EXTRACT"` + `structured_schema`, norsk systemprompt instruerer
modellen å bruke "episodic" (ryddes automatisk av D-287 sin retensjons-sveip) når usikker på
varighet - bredere fangst er derfor TRYGT nå på en måte den ikke var FØR D-287 sin opprydningsvei
fantes. Fail-closed (ALDRI fail-kastende) på uparsérbart/ugyldig/for-stort strukturert svar.
`ExtractionAdapter.extract()` utvidet til å ta full `IdentityContext` (ikke bare `space`) -
`RuleBasedExtractor` UENDRET oppførsel, kun signaturen justert, forblir en deterministisk test-/
referanse-implementasjon. Wiret inn i `apps/api/src/main.ts` (`new LlmExtractionAdapter(gateway)`,
erstatter `new RuleBasedExtractor()`). `worker-main.ts` har ingen minne-skrivevei (uendret, ikke
berørt). 20 nye tester (`llm-extraction.test.ts` + `extraction.test.ts` oppdatert), `pnpm -w
typecheck`/`npx eslint` rene. Se D-300 i DECISIONS_AND_ASSUMPTIONS.md.

**Forrige milepæl (uendret): D-299: Google Sheets-
connectoren bygget fullt ut - ÅTTENDE slice, FORTSATT parallelt mens PR #189 sin CI kjørte** (Tobias
direkte i chat: "ja du kan ikke vente 20 min mellom hver"). PR #189 dekker nå TRE slices samlet
(D-297 Sentry + D-298 Google Maps + D-299 Google Sheets) - en bevisst avvik fra ett-connector-per-PR-
mønsteret (se PR #189 sin oppdaterte tittel/body), akseptert fordi alle tre er uavhengig testet og
dokumentert med hvert sitt D-nummer. `GoogleSheetsTransport` (Sheets API v4) gjenbruker den EKSISTERENDE
`googleAccessToken()`-OAuth-veien (Gmail/Calendar/Drive), MEN med sin EGEN `JARVIS_GOOGLE_SHEETS_TOKEN`
(Sheets krever `spreadsheets`-scope, Drive sin bredere `auth/drive`-scope dekker den ikke - å anta
delt token ville vært en usikker antakelse). **D-41 sitt "maksimal nyttig kapabilitet" fulgt FULLT UT**
(IKKE read-only av bekvemmelighet slik Brave Search/Google Maps var, der leverandøren genuint ikke
tilbød mer): `list_sheets`/`read_range` (A) + `update_range`/`append_row` (B, EKTE skrivehandlinger),
samme "full funksjonell tilgang"-disiplin D-42 etablerte for Drive. **D-64-sjekk:** ingen kanonisk
"regneark"-domenemodell finnes i Jarvis - samme rene status som Drive. 9 nye tester, `pnpm -w typecheck`/
`npx eslint` rene. `GOOGLE_SHEETS_LIVE_GATE=PENDING_CREDENTIALS`. Se D-299 i DECISIONS_AND_ASSUMPTIONS.md.

**Forrige milepæl (uendret): D-298: Google Maps-
connectoren (Geocoding) bygget fullt ut - SJETTE slice, bygget PARALLELT mens PR #189 (D-297 Sentry)
sin CI fortsatt kjørte** (Tobias direkte i chat: "ja du kan ikke vente 20 min mellom hver" - sluttet å
vente idle, jobber videre på neste connector mens en åpen PR sin CI går i bakgrunnen). `GoogleMapsTransport`
(`geocode`/`reverse_geocode` mot Google Maps Platform sitt Geocoding-API, API-nøkkel som `key`-query-
parameter, IKKE en header) - BEVISST AVGRENSET til KUN Geocoding, `google_places`/`google_routes`
forblir separate, ubygde backlog-punkter. INGEN skrivehandling finnes, D-41 sitt read-only-unntak
ærlig oppfylt (samme mønster som Brave Search). **D-64-sjekk kjørt eksplisitt FØR bygging:** lest
`modules/location/src/types.ts` - Jarvis EIER den kanoniske lokasjons-/geofence-modellen, men det er
"hvor ER eieren over tid" - et HELT ANNET konsept enn stateless adresse↔koordinat-oppslag for en
vilkårlig tredjeparts-adresse. D-64-porten holder. Samme D-297-ærlighetsforbehold (trent kunnskap,
ikke denne-økten-bekreftet, nettverksegress blokkert). 6 nye tester, `pnpm -w typecheck`/`npx eslint`
rene. `GOOGLE_MAPS_LIVE_GATE=PENDING_CREDENTIALS`. Se D-298 i DECISIONS_AND_ASSUMPTIONS.md.

**Forrige milepæl (uendret): D-297: Sentry-
connectoren bygget fullt ut - SJETTE slice.** **Miljøfunn underveis:** dette øktens nettverksegress
blokkerer eksterne dokumentasjonsdomener (`WebFetch` mot `docs.tavily.com`/`api.search.brave.com`
begge `EGRESS_BLOCKED`) - live dokumentasjonsverifisering er derfor IKKE mulig i denne økten, og
D-292/D-294/D-295/D-296 sine "verifisert mot offisiell dokumentasjon"-påstander var i realiteten trent
kunnskap, aldri en denne-økten-bekreftet kilde. Sentry-connectoren er FØRSTE i rekken som sier dette
ÆRLIG i stedet for å gjenta den upresise formuleringen. `SentryTransport` (`list_projects`/
`list_issues`/`get_issue`/`update_issue` mot Sentry sitt organisasjonsscopede REST-API v0,
`Authorization: Bearer`) - `update_issue` er FØRSTE skrivehandling i rekken som er en ren
TILSTANDSENDRING (issue-status), ikke en utgående melding til en tredjepart - reversibel OG idempotent.
**D-64-sjekk kjørt eksplisitt** (en eldre `INTEGRATIONS.md`-advarsel sa Sentry burde vært en ren
evidenskilde bak Jarvis sin egen `incidents`-modell, ikke bygget) - lest `modules/incidents/src/
types.ts` FØRST: `Incident`/`IncidentEvidence` forblir UBERØRT, `sentry.update_issue` endrer kun
Sentry sitt EGET felt, samme "tynt API-gjennomtrekk"-rolle som Docker/D-105. 10 nye tester,
`pnpm -w typecheck`/`npx eslint` rene. `SENTRY_LIVE_GATE=PENDING_CREDENTIALS`. Se D-297 i
DECISIONS_AND_ASSUMPTIONS.md. PR #189 åpen, venter på CI.

**Forrige milepæl (uendret): D-296: Brave Search-
connectoren MERGET til `main`** (PR #188, to-forelder-merge `8f3423d`, under D-192 stående fullmakt).
FEMTE slice, FØRSTE rent lesende (klasse A-kun) connector i rekken. Todoist ble vurdert FØRST som
fjerde slice, men avdekket å være `backlog_d64_gate` - D-291 hadde allerede avgjort at en ekte
Todoist-integrasjon MÅ bygges som sync-adapter inn i `@jarvis/operations` sin kanoniske
`OperationsTask`, ikke en frittstående CRUD-flate - bevisst byttet til Brave Search i stedet for å
bygge noe som ville brutt D-64. `BraveSearchTransport` (`web_search`/`news_search` mot Brave Search
API, `X-Subscription-Token`-header) - STRUKTURELT ULIK Telegram/Slack/Discord/Twilio: INGEN
skrivehandling finnes, leverandøren tilbyr genuint bare lesing, D-41 sitt read-only-unntak ærlig
oppfylt. `web_search` selv brukes direkte som `live_test`. INGEN `ChannelSchema`-utvidelse (bevisst -
dette er et verktøy, ikke en samtalekanal). Underveis: én CI-flake (`embedded-postgres-port-lease.
test.ts`, 16-prosess portkapploep, 15/16 unike - strukturelt urelatert til diffen, rettet av én
rerun, dokumentert med stand-down-kommentar på PR-en per protokoll). 6 nye tester, `pnpm -w typecheck`/
`npx eslint` rene. `BRAVE_SEARCH_LIVE_GATE=PENDING_CREDENTIALS`. Se D-296 i DECISIONS_AND_ASSUMPTIONS.md.
Mønsteret er nå bevist ende-til-ende gjennom FIRE fulle PR/CI/merge-sykluser (Slack + Discord + Twilio
+ Brave Search).

**Forrige milepæl (uendret): D-295: Twilio-
connectoren (SMS) MERGET til `main`** (PR #187, to-forelder-merge `d7f405e`, under D-192 stående
fullmakt). `TwilioTransport` (`notify`/`get_account_info`/`read_messages` mot Twilio REST API,
`Basic`-autentisering AccountSid:AuthToken - strukturelt ULIK Slack/Discord: INGEN OAuth-scope-
konsept, AccountSid i URL-stien, OG et tredje påkrevd konfigurasjonsfelt (`From`-nummer) injisert
som resolver-closure). D-293 sin grep-FØRST-disiplin anvendt igjen - INGEN duplikat-id-regresjon.
Mønsteret er bevist ende-til-ende gjennom TRE fulle PR/CI/merge-sykluser (Slack + Discord + Twilio).
Se D-295 i DECISIONS_AND_ASSUMPTIONS.md.

**Forrige milepæl (uendret): D-294: Discord-connectoren
MERGET til `main`** (PR #186, to-forelder-merge `4e4430c`, under D-192 stående fullmakt). D-293 sin
Slack-CI-lærdom anvendt FØR koden ble skrevet (grep'et `connector-registry.ts` for en eksisterende
`"discord"`-id FØRST, oppdaterte D-232-plassholderen i place) - INGEN duplikat-id-regresjon, INGEN
CI-infrastrukturblokkering denne runden; begge kjøringer grønt på første forsøk (~19 min hver, ekte
runnere hele veien). `DiscordTransport` (`notify`/`get_bot_info`/`list_channels`/`read_channel_history`
mot Discord REST API v10, `Authorization: Bot <token>` - strukturelt ULIK Slack: INGEN `{ok,error}`-
konvolutt, `response.ok` alene er tilstrekkelig). Mønsteret er nå bevist ende-til-ende gjennom TO
fulle PR/CI/merge-sykluser (Slack + Discord). `DISCORD_LIVE_GATE=PENDING_CREDENTIALS`. Se D-294 i
DECISIONS_AND_ASSUMPTIONS.md.

**Forrige milepæl (uendret): D-292/D-293: Slack-connectoren MERGET til
`main`** (PR #185, to-forelder-merge `832d34b`, under D-192 stående fullmakt). Underveis: en
CI-regresjon (dupliserte `connector-registry.ts` sin `id: "slack"` - rettet ved å oppdatere den
eksisterende D-232-plassholderen i place), pluss en forbigående GitHub Actions-infrastruktur-
blokkering (jobber fikk `runner_id: 0`/`duration_ms: 0` i ~25 minutter - løste seg selv). Se D-293 i
DECISIONS_AND_ASSUMPTIONS.md for full lærdom.

**Forrige milepæl (uendret): D-292: Slack-connectoren
bygget fullt ut - FØRSTE konkrete slice av Tobias sin brede "bygg alt i planen"-ordre.** `SlackTransport`
(`notify`/`get_bot_info`/`list_channels`/`read_channel_history` - chat.postMessage/auth.test/
conversations.list/conversations.history, Slack sin egen offisielt dokumenterte API), `slack` lagt til
`ChannelSchema` (+ formalisert `desktop` sitt tidligere udokumenterte D-nummer-gap samtidig), wiret inn
i BÅDE `main.ts` og `worker-main.ts`, ny `connector-registry.ts`-oppføring, `JARVIS_SLACK_BOT_TOKEN` i
`.env.example`. 10 nye tester, `pnpm --filter tool-gateway/contracts/api typecheck` rene, `npx eslint`
rent, ingen regresjon på eksisterende posisjonelle array-indekstester. `SLACK_LIVE_GATE=
PENDING_CREDENTIALS` - koden er FIXED_SUITE_VERIFIED, venter på at Tobias limmer inn en ekte bot-token
for LIVE_VERIFIED. Se D-292 i DECISIONS_AND_ASSUMPTIONS.md. Mønsteret er nå etablert for resten av de
~44 ubygde connectorene - fortsetter systematisk, én/få om gangen.

**Forrige milepæl (uendret): D-291: to fabrikkerte
"gjenstår"-påstander funnet og rettet, som første skritt på Tobias sin brede ordre "jeg vil at alt i
planen skal bygges og fullføres".** (1) D-231 sin `D-64-PORT PÅKREVD`-flagg på HubSpot/Pipedrive/
Linear/Jira/Trello/Todoist var stale - Core-vs-Adapter-porten var ALLEREDE kjørt og avgjort for begge
kapabilitetskategoriene (CRM via Business OS/D-49, prosjektstyring/tickets via `@jarvis/operations`
sin `OperationsTask`/D-129) - retter til "klar for bygging som ordinær adapter" i `INTEGRATIONS.md`.
(2) `SOVEREIGN_GRADUATION_MATRIX.md` sin K2-rad påstod fortsatt "ingen kanonisk datakilde finnes" -
men K2 ble FAKTISK bygget som `@jarvis/governance` med dashboard fem dager tidligere (D-207/D-230).
Se D-291 i DECISIONS_AND_ASSUMPTIONS.md. Neste: full, verifisert master-plan for resten av D-231-
backlogen presenteres til Tobias, deretter start på første konkrete byggeslice.

**Forrige milepæl (uendret): D-290: Q-39 (Windows/
macOS) LUKKET** (Tobias direkte i chat: "Fiks Q-39 og gi meg svaret" - delegerte selve tolkningen i
stedet for å presisere intensjonen). Standardtolkning: BEGGE var allerede fullt dekket FØR D-231
listet dem - Windows av CLAUDE.md regel 9 (Jarvis kjører allerede lokalt på Tobias sin PC), macOS av
det eksisterende, uendrede D-36 Apple-runtime-sporet. Ingen ny connector, ingen ny kode. `OPEN_QUESTIONS.md`
(Q-39 flyttet til lukket tabell, tabellen er nå tom for "trenger svar"), `INTEGRATIONS.md` §4.15
oppdatert. **Eksplisitt IKKE dekket:** hvis Tobias faktisk mente NY skrivebords-/prosessautomatisering
PÅ Windows-PC-en (analogt Apple Shortcuts-punktet) - det er en egen, ennå ikke scopet funksjon han må
reise separat. Se D-290 i DECISIONS_AND_ASSUMPTIONS.md.

**Forrige milepæl (uendret, MERGET til `main` som PR #182): D-289: Tobias sitt
retningsvalg på D-288 ("Vil ha alt at han har full kontroll") LEVERT.** Charlie sin samtaleflate
(chat+tale) kan nå kalle ALLE registrerte `tool_id:action`-par (~28 tool_id-er), ikke lenger kun de 5
kuraterte `MESH_TOOLS`. Undersøkt FØR bygging: `ua1-p1a-dclass-mesh.test.ts` beviste ALLEREDE at et
klasse D-mesh-kall for den sovereign eieren kjører hele D-pipelinen (preflight/execute/readback/audit)
UTEN et eksplisitt godkjenningsobjekt (D-41: "ingen kunstig godkjenningssperre for eier") - en ny
to-turns bekreftelse for samtalen alene ville derfor vært et REGELBRUDD, ikke en sikkerhetsforbedring,
og er BEVISST IKKE bygget. Ny `ToolGateway.list()` + `allMeshTools(gateway)` (`mesh-bridge.ts`,
`zod-to-json-schema`-konvertert `input_schema`, `${tool_id}__${action}`-navn) - ingen ny
autorisasjonsmekanisme, kun bredden på LLM-verktøylisten endret. Wiret inn i BÅDE `main.ts` (chat/tale
OG BO-11.1 executive-jobbhandler) og `worker-main.ts` (samme handler i worker-prosessen), ÉN delt
`fullMeshTools`-liste per prosess. `ExecutiveService.getCapabilityStatus()` omskrevet til å GRUPPERE
per `tool_id` (unngår å sprenge 4000-tegns output-trimming med ~150+ enkelthandlinger). 18 nye/endrede
tester (6 nye generator-tester + 12 omskrevne capability-status-tester), `pnpm -w typecheck` (32/32),
`npx eslint` rent. Se D-289 i DECISIONS_AND_ASSUMPTIONS.md.

**Forrige milepæl (uendret, MERGET til `main` som PR #181/`b2c7aa1e`, CI grønt 2/2, under D-192):
D-287 (minnevekst-styring) OG D-288 (kritisk funn, samtaleflaten kunne kun kalle 5 verktøy) er på
`main`.** Underveis fanget CI (ekte embedded Postgres) en reell feil i min egen test C i
`retention-sweep.test.ts` - et kombinert flertema-søk ("Henrik sjokolade flytte") kan strukturelt
aldri treffe tre urelaterte enkelt-fakta-rader (FTS krever alle ord i samme rad, vektorsøket har en
likhetsterskel) - IKKE en produksjonskodefeil (338/339 testfiler, 5959/5960 tester grønt allerede FØR
fiksen). Rettet til tre separate ett-tema-søk, samme mønster som allerede brukt i test A/D i samme
fil. Se commit `caf5645`.

**Forrige milepæl (uendret): D-288, KRITISK FUNN
(Tobias direkte spørsmål: "hva med det at den ikke har tilgang til alt vi gir den tilgang til"):
Charlie sin samtaleflate (chat+tale) kan FAKTISK kun kalle 5 verktøy totalt (`mesh-bridge.ts` sin
`MESH_TOOLS`), mens `ToolGateway` har ~28 fullt registrerte `tool_id`-er med D-41-maks-kapabilitet
(email/calendar/github/telegram/vercel/business/support/contract/product/operations/growth/googleads/
finance×5/consent/docker/conversation_graph/drive/situations/executive/owner_controls/governance/
memory/self_modification) - ALLE reelt utførbare, men KUN via dashbordets HTTP-ruter, ALDRI ved å be
Charlie om det i samtale. INGEN sikkerhetslekkasje (samme Policy Gateway-håndhevelse begge veier) -
en ren, hittil aldri revidert LLM-verktøyliste-begrensning fra UA-1 P1A. Presentert for Tobias med tre
retningsvalg (utvid MESH_TOOLS kuratert / bygg en bredere eksplisitt allowlistet bro / la det stå).
INGEN kode endret ennå - avventer Tobias sitt retningsvalg. Se D-288 i DECISIONS_AND_ASSUMPTIONS.md.**

**Forrige milepæl (uendret): D-287 - **D-286 sine TRE
foreslåtte tilnærminger til ubegrenset minnevekst BYGGET SAMTIDIG** (Tobias direkte i chat: "alle").**
**(B)** `RuleBasedExtractor` krever nå et EKSPLISITT, navngitt signalord for HVER kandidat - den gamle
catch-all-en (ALT ble lagret som "semantic") er FJERNET; ny `RELATION`-kategori (bøyningstolerant
`hete?r?` osv.) fanger identitets-/relasjonsutsagn PRESIST der D-283→D-285 beviste minnet faktisk
virker. **(A+C)** ny `runMemoryRetentionSweepForAllTenants()` (`modules/memory/src/retention-sweep.ts`)
- SAMME `DailyScheduler`-mønster som location/health/vision - konsoliderer KUN gamle `episodic`
samtale-minner (60 dager) til dagssammendrag (`SummaryService.generateDaily()`, endelig faktisk
koblet inn) og MYKT invaliderer originalene (`MemoryWriter.invalidate()`, ALDRI hard DELETE).
`preference`/`decision`/`relation`/andre VARIGE typer røres ALDRI, uansett alder. 10 nye rene
enhetstester (`extraction.test.ts`) + 5 nye tester (`retention-sweep.test.ts`, ekte embedded Postgres,
samme "IKKE fakePool"-mønster som vision sin sweep-test). `pnpm -w typecheck` (32/32)/`npx eslint`
rent. `retention-sweep.test.ts` feiler på SAMME kjente embedded-Postgres-sandkasse-begrensning som
`memory.test.ts` selv - ikke en regresjon. Se D-287 i DECISIONS_AND_ASSUMPTIONS.md.**

**Forrige milepæl (uendret): D-286 - KRITISK FUNN: minnet hadde INGEN opprydning/cap - ubegrenset
vekst fra HVER samtaletur, ingen av `SummaryService`/`retention_rule`/`modules/erasure` faktisk koblet
inn. Se D-286 i DECISIONS_AND_ASSUMPTIONS.md.**

**Forrige milepæl (uendret): D-285 - MINNE-SKRIVING LIVE-BEKREFTET PÅ TVERS AV ØKTER OG ENHETER -
FØRSTE GANG NOENSINNE. Tobias fortalte Charlie "pappa heter Henrik" i én samtale, spurte DERETTER "hva
heter pappa" i en HELT NY, egen nettleser/enhet UTEN å nevne Henrik - Charlie svarte korrekt. Se D-285
i DECISIONS_AND_ASSUMPTIONS.md.**

**Forrige milepæl (uendret): D-284 - MINNE-SKRIVEVEIEN FRA D-283 FAKTISK KOBLET INN** (Tobias direkte i
chat: "ja bygg minne-skrivingen"). `apps/api/src/main.ts` konstruerer nå en `MemoryWriter` (delt
embedding med `memoryRetriever`, `RuleBasedExtractor` - den EKSISTERENDE, allerede testede
deterministiske fallback-uttrekkeren). `ConversationEngine.handle()` kaller `memory.ingest()`
FIRE-AND-FORGET med eierens RÅ ord, UAVHENGIG av rute - ALDRI assistentens genererte svar. `trust:
"trusted"` (eieren direkte til Jarvis, STRUKTURELT forskjellig fra §7 sin Ingestion Zone-karantene). 6
nye tester (`d283-memory-write-wiring.test.ts`). Se D-284 i DECISIONS_AND_ASSUMPTIONS.md.**

**Forrige milepæl (uendret): D-283 - KRITISK FUNN: minnet var en HELT PASSIV lesestruktur for ALLE
tenants (ikke bare Tobias) - `MemoryWriter`/`IngestionService` fantes og var enhetstestet, men ALDRI
instansiert i produksjonskode. Oppdaget FORDI tale (D-282) endelig fungerte og Tobias for første gang
kunne spørre Charlie live "hva har du lagret om meg". Se D-283 i DECISIONS_AND_ASSUMPTIONS.md.**

**Forrige milepæl (uendret): D-282 - TALE FUNGERER ENDELIG, LIVE-BEKREFTET PÅ NAS-EN. HELE
D-262→D-281-DIAGNOSTIKKSERIEN (20+ poster, flere dager) ER FAKTISK LØST, IKKE BARE KODEFIKSET. Flere
sammenhengende samtaleturer lyktes live på `/voice`, `voice_stt_result` viste KONSEKVENT ikke-null
`text_length` for FØRSTE gang noensinne i D-262-serien. **Sekundært operasjonelt funn, samme runde
(IKKE en kodefeil - et NAS-driftsmiljøfunn, ÅPENT/UFORKLART):** `docker compose` uten eksplisitt
`--env-file` sluttet plutselig å finne `.env` - løst med `--env-file ./.env`, anbefalt fast rutine
inntil rotårsaken er funnet. Se D-282 i DECISIONS_AND_ASSUMPTIONS.md.**

**Forrige milepæl (uendret): D-281 - DEN FAKTISKE ROOT CAUSE for HELE D-262→D-280-serien FUNNET OG
FIKSET I KODE (whisper.cpp sin `/dev/stdout`-gjenåpning upålitelig under Node.js sin pipe-baserte
`child_process.spawn()` - fikset ved `-of <midlertidig-fil>` + `readFile()`/`unlink()` i stedet for
stdout). Se D-281 i DECISIONS_AND_ASSUMPTIONS.md for full kildekode-verifisert detalj.**

**Forrige milepæl (uendret): D-280 - `JARVIS_VOICE_DEBUG_DUMP_DIR` nådde ALDRI containeren pga.
`docker compose` sin `environment:`-videresendingsbegrensning (kun eksplisitt navngitte variabler
krysser inn, ALDRI hele `.env` automatisk) - fikset ved å legge variabelen + et fast volum
(`./voice-debug-dumps:/voice-debug`) til `voice-gateway` sin `environment:`/`volumes:`-blokk. D-279 -
debug-audio-dump.ts bygget, enhetstestet korrekt i isolasjon. D-278 - HVER kildekode-testbar hypotese
individuelt utelukket (WAV/stdin/modell/VAD/noiseSuppression/NAS-miljø).**

**Forrige milepæl (uendret): D-275 - `EnergyVad` sin `hangoverMs` økt fra 300 til 700 (fragmentering
av sammenhengende tale) + Dockerfile-lagrekkefølge fikset (build-effektivitet). Strukturelt bekreftet
fungerende av D-276 sin live-test (ingen fragmentering lenger), men IKKE tilstrekkelig alene - se
D-276 over.**

**Forrige milepæl (uendret): D-274 - `jfk.wav`-sunnhetstesten LIVE på NAS-en lyktes + lokal
kildekode-verifisering beviste `pcm16ToWav()` byte-korrekt - HVER lag i kjeden bevist korrekt før
D-275 sitt VAD-funn. D-273 - disconfirmerte hypotese (b) (miljø/binær). D-272 - PR #177/`d4f6cb6a`,
merget under D-192-fullmakt, modellstørrelse-teorien alene var ikke tilstrekkelig.**

PR #176 (D-271) MERGET til `main` (`20ebcdd4`). Tobias sitt live-forsøk med D-271 sin `stdout_raw_length`-
diagnostikk deployert ga det DEFINITIVE svaret: `"stdout_raw_length":0` på begge loggede diagnostikk-
linjer, TIL TROSS for ekte, ikke-null dekodingsarbeid. Utelukker plumbing-hypotesen (b) fra D-271 - null
bytes ankom fordi whisper.cpp ALDRI SKREV noen. **Root cause funnet ved å lese whisper.cpp sin EGEN
kjerne-kildekode (`src/whisper.cpp`, IKKE cli.cpp denne gangen) helt inn i `whisper_full()` sin
avkodingssløyfe:** `is_no_speech`-vakten er bevist strukturelt ALLTID `false` nå (D-267 sin `-nth 1.01`
virker EKTE) - men selve segment-opprettelsen (`result_all.push_back(...)`, det `output_txt()` senere
itererer over) skjer KUN når en `text`-streng faktisk akkumulerer INNHOLD fra ordinære vokabular-token
FØR en tidsstempel-grense. **Konklusjon: whisper.cpp sin egen avkoding produserer for disse ytringene KUN
spesial-/tidsstempel-/EOT-token, ALDRI et ordinært vokabular-token** - en ekte modellbegrensning.
**Ytterligere bevis funnet i egen historikk:** Tobias sin tidligere, uavhengige Windows-verifisering
(D-223) brukte `ggml-small.bin` og bekreftet fungerende norsk tale - mens D-253 (NAS-imaget) BEVISST valgte
`ggml-base.bin` for CPU-hastighet, UTEN noensinne å teste talegjenkjenning med den mindre modellen. **Fiks:**
`infra/local/voice-gateway.Dockerfile` bytter fra `ggml-base.bin` (~142MB) til `ggml-small.bin` (~466MB,
SAMME modell som D-223 sin bevist-fungerende Windows-oppsett) - både nedlastings-URL og
`JARVIS_WHISPER_MODEL`. Ingen `.ts`-kildekode endret - D-267/D-270/D-271 sine fikser forblir fullt ut
korrekte, bare ikke tilstrekkelige alene. `d253-voice-gateway-local-stt-tts.test.ts` sine to
Dockerfile-innholds-påstander oppdatert (12/12 grønt), `d212-voice-gateway-compose-wiring.test.ts` uendret
6/6 grønt. Se D-272 i DECISIONS_AND_ASSUMPTIONS.md. **Ikke ennå bekreftet at `ggml-small.bin` faktisk
løser talegjenkjenningen** - krever en TYNGRE `voice-gateway`-Docker-rebuild (større nedlasting/mer RAM)
enn noen tidligere runde; avventer Tobias sin neste NAS-redeploy + live-test.

**Forrige milepæl (uendret, MERGET til `main` som del av PR #176/`20ebcdd4`): D-271 - `stdout_raw_length`-
diagnostikken selv (nå bekreftet nyttig - se D-272 over) beholdes uendret i koden. Se D-271 i
DECISIONS_AND_ASSUMPTIONS.md for full detalj om selve diagnostikk-tilføyelsen.

**Forrige milepæl (uendret, MERGET til `main` som del av PR #175/`0b963a3e`): D-270 - DEN FAKTISKE root
cause for `text_length: 0` gjennom HELE D-262→D-269-runden: whisper.cpp v1.9.4 sin EGEN kildekode
(`examples/cli/cli.cpp`, fersk `curl`-hentet fra pinnet tag) viste at `LocalWhisperStt.end()` sitt
`spawn()`-kall ALDRI hadde bedt whisper-cli om å faktisk SKRIVE resultatet noe sted - `-f -` (stdin) gjør
output-destinasjonen bokstavelig `"-"` når `-of` ikke er gitt, som gjør `is_stdout` sann og EKSPLISITT
deaktiverer segment-print-callback-en; `output_txt()` kalles kun ved `-otxt`, et flagg aldri sendt. Fiks:
`-otxt` lagt til `spawn()`-kallet. Se D-270 i DECISIONS_AND_ASSUMPTIONS.md for full detalj.

**Forrige milepæl (uendret, MERGET til `main` som del av PR #174/`52d4a6e9`): D-269 - D-269-hypotesen
(nettleseren koerser stille bort fra 16 kHz) ble AVKREFTET av Tobias sitt live-forsøk:
`captureCtx.sampleRate = 16000 (OK - direkte 16kHz, ingen interpolasjon)`. Diagnostikken selv (tech-logg-
linje i `voice.html`) beholdes uendret som permanent synlighet for fremtidige avvik. Se D-269 i
DECISIONS_AND_ASSUMPTIONS.md for full detalj om undersøkelsen (WAV-header strukturelt korrekt bevist,
ni-turers høy-energi-bevis mot "for stille/kort").

**Forrige milepæl (uendret, MERGET til `main` som del av PR #174/`52d4a6e9`): D-267 -
RETTELSE av D-266: `-nth 0.0` hadde retningen BAKVENDT. whisper.cpp (identisk med OpenAI Whisper sin
referanseimplementasjon) forkaster et segment når `no_speech_prob > no_speech_thold` - en LAV terskel
gjør det derfor LETTERE å overskride (nesten enhver ikke-null sannsynlighet), altså MER aggressiv
forkasting, IKKE mindre. Tobias sin live-test etter D-266 bekreftet dette PRESIST: flere forsøk viste
`decode time = 0.00 ms / 1 runs` - whisper.cpp forkastet FØR reell dekoding i det hele tatt startet,
enda raskere avvist enn med standardverdien 0,6. **Fiks:** `-nth 1.01` i stedet for `-nth 0.0` -
en gyldig sannsynlighet kan aldri overstige 1,0, så `no_speech_prob > no_speech_thold` blir ALDRI
sann, og vakten er dermed EKTE deaktivert (D-266 sin arkitektoniske begrunnelse - VAD-en eier
tale/stillhet-vedtaket alene - forblir uendret, kun selve verdien var feil). Fixturen
`mock-whisper-ok.sh` oppdatert til å kreve `1.01` i stedet for `0.0`. 113/113 tester grønt i full
`apps/voice-gateway`-suite. `pnpm --filter @jarvis/voice-gateway typecheck`/`npx eslint` rene. Se
D-267 i DECISIONS_AND_ASSUMPTIONS.md.

**Forrige milepæl (uendret, MERGET til `main` som del av PR #174/`52d4a6e9`): D-266 -
D-265 sin anti-alias-fiks LIVE på NAS-en (`git pull`, INGEN Docker-rebuild) ga IDENTISK symptom som
FØR fiksen: whisper.cpp brukte fortsatt ekte, lengde-proporsjonal encode-/decode-tid (opptil 1766ms)
på flere turer (0,6-0,8 sek reell tale) OG `fallbacks = 1 p / 0 h` (whisper.cpp sin egen temperatur-
refallback), men produserte likevel KONSEKVENT tomt resultat - utelukker anti-alias-forvrengning som
eneste/hovedårsak. **Root cause verifisert mot whisper.cpp v1.9.4 sin FAKTISKE kildekode (D-41-
disiplin, ikke gjettet):** `-nth`/`--no-speech-thold` (standard 0,6) sammen med `-et`/`--entropy-
thold` (2,40) og `-lpt`/`--logprob-thold` (-1,00) er whisper.cpp sin EGEN interne "er dette faktisk
tale"-vakt - forklarer PRESIST et ekte dekodeforsøk (ikke-null tid, en fallback-retry) som likevel
ender tomt. Denne vakten er STRUKTURELT REDUNDANT: `EnergyVad` har ALLEREDE avgjort at dette er tale
FØR STT-en kalles (en tur starter kun ved `speech_start`), men whisper.cpp sin egen, dårligere
kalibrerte (svakeste "base"-modell, norsk som ikke-engelsk) gjetning på SAMME spørsmål overstyrer i
praksis vår VAD sitt allerede tatte vedtak. **Fiks:** `LocalWhisperStt.end()` (`stt.ts`) sender nå
`-nth 0.0` til whisper-cli - deaktiverer whisper.cpp sin egen no-speech-terskel helt; VAD-en eier
tale/stillhet-vedtaket alene, whisper.cpp sin eneste jobb blir å transkribere det den får. Fixturen
`mock-whisper-ok.sh` utvidet til å KREVE `-nth 0.0` for å lykkes (samme implisitte verifiserings-
mønster som `-f -`/`-nt` allerede i filen) - enhver fremtidig fjerning av flagget feiler nå HELE
lykkes-banen (seksjon C + D-258 + seksjon E). 113/113 tester grønt i full `apps/voice-gateway`-suite
(unntatt kjente embedded-postgres-sandkasse-begrensning). `pnpm --filter @jarvis/voice-gateway
typecheck`/`npx eslint` rene. Se D-266 i DECISIONS_AND_ASSUMPTIONS.md. **Ikke ennå bekreftet at
`-nth 0.0` faktisk løser talegjenkjenningen** - avventer NAS-redeploy (voice-gateway-bygg denne
gangen, siden `stt.ts` er kompilert kode, IKKE en statisk fil som D-265) + en ny live-test.

**Forrige milepæl (uendret, MERGET, PR #173): D-265 -
D-264 sin utvidede `stderr_excerpt` LIVE på NAS-en ga ENDELIG whisper.cpp sin fulle prosesserings-
utskrift, over fem separate turer (0,1-1,6 sekund reell tale-energi hver). Mønster: whisper.cpp brukte
EKTE encode-/decode-tid (opptil 1730ms encode, proporsjonalt med lengden) på FLERE av dem, og
produserte likevel KONSEKVENT `text_length: 0` - INGEN eksplisitt "no speech detected"-advarsel for
de lengre turene (kun én kort 90ms-tur fikk en eksplisitt "for kort"-advarsel). Konklusjon: lyden NÅR
whisper.cpp sin encoder og har reell varighet/energi, men encoderen finner ingen gjenkjennbar tale i
innholdet - noe vår egen, rent energibaserte `EnergyVad` strukturelt ikke kan oppdage.** Root cause
identifisert: `voice.html` sin `downsampleTo16kMono()` gjorde REN lineær interpolasjon fra nettleserens
native mikrofonrate (44,1/48 kHz) ned til 16 kHz UTEN et anti-alias-lavpassfilter FØRST - en kjent,
veldokumentert kilde til nettopp denne typen forvrengning (høyfrekvent innhold foldes tilbake som støy,
ødelegger fonetisk informasjon en ASR-modell trenger, MENS ren lyd-energi forblir uendret). **Fiks:**
`startMicCapture()` oppretter nå `captureCtx` med `new AudioContext({ sampleRate: 16000 })` (samme
mønster som `ensurePlaybackCtx()` sin `{ sampleRate: 24000 }`) - nettleserens EGEN, korrekt anti-alias-
filtrerte resampler gjør jobben i stedet for vår hånd-rullede interpolasjon, som beholdes KUN som
forsvarsnett (`inRate === 16000`-tidligretur) for nettlesere som skulle ignorere hintet. 2 nye tester i
`voice-page-wiring.test.ts` (14/14 grønt i filen). `pnpm --filter @jarvis/api typecheck`/`npx eslint`
rene, `node --check` på inline-scriptet fortsatt gyldig. Se D-265 i DECISIONS_AND_ASSUMPTIONS.md.
**Ikke ennå bekreftet at dette faktisk løser talegjenkjenningen** - avventer NAS-redeploy (KUN
`voice.html`, statisk fil servert av `api`, INGEN Docker-rebuild nødvendig denne gangen) + en ny live-
test.

**Forrige milepæl (uendret, MERGET, PR #172): D-264 -
D-263 sin nye `stderr_excerpt` LIVE på NAS-en viste seg for smal: whisper.cpp sitt flerlinjers
modell-laste-banner (GPU-init/flash-attn/dtw-linjene, ALLTID skrevet FØRST) fylte hele det
opprinnelige 300-tegns budsjettet alene og kuttet av midt i banneret - selve "no speech"-forklaringen
lenger ned i stderr ble ALDRI nådd. **Fiks:** utdraget økt til 4000 tegn (rikelig for whisper.cpp sin
fulle stderr for én ytring, fortsatt trygt bundet). Fixturen `mock-whisper-blank-audio.sh` bygget om
til et REALISTISK, flerlinjers banner (samme struktur som live-funnet) FØR selve diagnostikklinjen,
og testen sjekker nå eksplisitt at utdraget er lengre enn den gamle 300-grensen - beviser regresjonen
ikke lenger kan skje. `pnpm --filter @jarvis/voice-gateway typecheck`/`npx eslint` rene, 13/13 tester
grønt. Se D-264 i DECISIONS_AND_ASSUMPTIONS.md. **Live-bekreftet (denne runden): fungerte, avslørte
D-265 sin root cause direkte** - se over.

**Forrige milepæl (uendret, MERGET, PR #171): D-263 -
D-262 sin nye logging LIVE på NAS-en (etter en lang redeploy-runde: `git`-mangel, port 5432-konflikt
med en NATIV vert-postgres, HTTPS/PAT-bytte pga. manglende SSH-nøkkel, `.git`-eierskap - alle
løst underveis, ingen kodeendring) ga et DEFINITIVT svar: HVER ENESTE tur (inkl. én med 2+ sekunder
sammenhengende tale-energi) logget `voice_vad_transition` BÅDE `speech_start` OG `end_of_turn`,
UMIDDELBART etterfulgt av `voice_stt_result` med `text_length: 0` - `voice_core_reply_sent` ALDRI
logget. Turen kjører altså KORREKT ende-til-ende på VAD-nivå; `whisper-cli` returnerer bare
konsekvent et tomt transkript, med kode 0 (INGEN `local_whisper_process_failed`).** Whisper.cpp sin
EGEN stderr-diagnostikk (modell-/decode-/"no speech"-info) ble likevel FØR denne posten kun brukt i
feilbanen (`code !== 0`) - på nøyaktig denne (suksess+tomt resultat) stien ble stderr innhentet, men
stille kastet bort, samme "et signal svelges stille"-mønster som D-254/D-261/D-262, nå ett lag dypere
inne i selve `LocalWhisperStt`. **Fiks:** `stt.ts` sin
`LocalWhisperStt.end()` logger nå `voice_stt_empty_result_diagnostic` (`wav_bytes` + et
`stderr_excerpt` fra whisper.cpp selv) NÅR (og KUN når) resultatet faktisk er tomt - aldri når en
transkripsjon finnes (samme §22-personvernsdisiplin, whisper.cpp skriver selve transkripsjonen KUN
til stdout, aldri stderr). **Live-bekreftet (denne runden): fungerte, MEN utdraget var for smalt** -
se D-264 over. Ny `mock-whisper-blank-audio.sh`-fixture (kode 0, tomt stdout, en ekte
whisper.cpp-lignende stderr-linje) + 2 nye tester i `local-whisper-stt.test.ts` (13/13 grønt i filen).
`pnpm --filter @jarvis/voice-gateway typecheck`/`npx eslint` rene. Se D-263 i
DECISIONS_AND_ASSUMPTIONS.md. **Ikke ennå bekreftet HVORFOR whisper.cpp ikke finner tale** - avventer
NAS-redeploy + en ny live-test; `stderr_excerpt` bør endelig avsløre den faktiske årsaken (feil
samplerate-tolkning, modellproblem, eller noe annet whisper.cpp selv rapporterer).

**Forrige milepæl (uendret, MERGET, PR #170): D-262 -
SELV MED D-261 sin nye heartbeat-logging LIVE på riktig NAS: ny samtaletest viste ekte, sunn tale-/
stillhetsmønster (RMS 0,17-0,52 under tale, nær 0 i pauser) over to fulle tilkoblingsøkter, og INGEN
feillogg noe sted (`voice_stt_error`/`voice_core_error`/`voice_message_error` alle fraværende) -
Tobias sitt svar på om han faktisk fikk et svar: "ingen svar".** Et NYTT, snevrere mysterium enn
D-261: lyd-/VAD-laget var nå BEVIST friskt, men to strukturelt umulig-å-skille-fra-hverandre spørsmål
gjensto FORTSATT usynlige: (1) D-261 sin heartbeat sampler kun ~1-av-24 rammer og kan ALDRI bekrefte
om `end_of_turn` faktisk fyrte mellom to målinger; (2) `finishTurn()` sin `if (!text) return`-gren var
- og VAR FORTSATT - fullstendig stille for et TOMT STT-transkript, intet logglinje noe sted.
`LocalWhisperStt` (whisper.cpp) er DOKUMENTERT kjent for å returnere tomt/whitespace-transkript for
reell, men for kort/svak tale - noe som ville reprodusert PRESIST det observerte bildet. **Fiks:**
`voice_vad_transition` (VED HVER faktiske `speech_start`/`end_of_turn`-overgang, aldri de hyppige
`speech`/`silence`-hendelsene mellom dem), `voice_stt_result` (KUN `text_length`, ALDRI selve
transkriptet - §22-personvernsdisiplin), `voice_core_reply_sent` (`reply_chars`/`routed`/`cancelled`
rett etter `onReply()`). Sammen skiller de nå PRESIST "turen kjørte aldri" / "STT hørte ingenting" /
"turen fullførte, svaret nådde bare ikke klienten" (peker da mot `voice.html`, ikke `voice-gateway`).
Ny `d262-turn-lifecycle-logging.test.ts` (3 tester) - 11/11 grønt sammen med d258/d261-suitene.
`pnpm --filter @jarvis/voice-gateway typecheck`/`npx eslint` rene. Se D-262 i
DECISIONS_AND_ASSUMPTIONS.md. **Live-bekreftet (denne runden):** turen kjører ende-til-ende, men
STT returnerer konsekvent tomt - se D-263 over for neste lag.

**Forrige milepæl (uendret, MERGET, PR #169): D-261 -
SELV MED D-260 sin klikkbare lenke fortsatte `enrollment_ticket_invalid` - rot-årsak: `srby.tail1234.ts.net`
(URL-en brukt GJENNOM HELE D-253→D-260-runden) er Tobias sin WINDOWS-PC, ALDRI selve Ugreen-NAS-en.
Bekreftet via `tailscale status` på NAS-en: NAS-ens eget navn er `jarvis-nas-2`. Server-side kommandoer
traff alltid riktig maskin (samme SSH-terminal); kun nettleser-URL-en (tatt fra en tidligere skjermdump,
aldri verifisert) pekte feil. **Rettet (ingen kodeendring):** `.env`/lenken pekes nå til
`jarvis-nas-2.tail1234.ts.net`. Første ekte test mot FAKTISK NAS-kode lyktes umiddelbart: enrollment
OK, `SERVER_VERIFIED`-sesjon startet (Tailscale Serve viste seg allerede korrekt TLS-konfigurert for
BÅDE 443→3010 og 3020→3020). Deretter: NY stillhet - `{"type":"started",...}` fulgt av ren
`WebSocket lukket.` ~57s senere, INGEN state-endring, INGEN krasj i container-loggen, selv med bekreftet
tale inn i to ulike mikrofoner. **Root cause for stillheten fortsatt UKJENT** - eksisterende logging
kunne strukturelt ikke skille "ingen lydrammer ankommer" fra "lydrammer ankommer, men krysser aldri
VAD-terskelen". **Fiks (direkte svar på gjentatt "sett opp bedre logging"):** to nye,
throttlede diagnostikk-logglinjer i `VoiceSession.pushAudio()` - `voice_audio_first_frame` (én gang,
bekrefter lydkanalen fungerer) og `voice_audio_heartbeat` (maks hvert 2000ms, viser `rms_energy`+
`vad_event`). Ny `d261-audio-heartbeat-logging.test.ts` (3 tester, klokke-styrt via `atMs`, ingen ekte
ventetid) - 108/114 grønt i full `apps/voice-gateway`-suite (6 hoppet over, eneste feil den kjente
sandbox-Postgres-begrensningen). `pnpm --filter @jarvis/voice-gateway typecheck`/`npx eslint` rene. Se
D-261 i DECISIONS_AND_ASSUMPTIONS.md. Avslørte D-262 sitt neste mysterium på FØRSTE live-forsøk etter
redeploy.

**Forrige milepæl (uendret, MERGET, PR #168): D-260 -
etter D-258/D-259-merge: gjentatt `enrollment_ticket_invalid` på tvers av FLERE separate, ferske,
korrekt genererte billetter, selv etter å ha metodisk utelukket utløp/allerede-brukt/tenant-person-
mismatch direkte mot databasen OG en separat, uavhengig funnet+fikset bug (`api`-containeren kjørte
fra en Docker-build-cache flere-ukers-gammel kode, FØR D-252 - tvunget `--no-cache`-rebuild av
`api`/`migrate`/`worker` løste det, bekreftet via `grep -c` mot BÅDE vert og container). Eksplisitt,
frustrert tilbakemelding: "slutt å be meg gjøre ting og finn ut av det".** Tobias sitt svar på
direkte spørsmål ("skrev feil") bekreftet den gjenværende forklaringen: ren kopier/lim-inn-
korrupsjon av den 44-tegns base64url-billett-strengen (`-`/`_` tolkes ofte som ordgrenser ved
dobbelttrykk-for-å-velge på mobil/SSH-klienter). **Fiks (fjerner selve kopisteget):**
`apps/web/voice.html` sin nye `tryAutoEnrollFromUrl()` leser billetten fra en `?enroll=`-URL-
parameter og innrullerer automatisk ved sidelasting (delt `submitEnrollment()` med det uendrede
manuelle skjemaet); `apps/api/src/enroll-ticket-main.ts` skriver nå, når `JARVIS_PUBLIC_VOICE_BASE_URL`
er satt i `.env` (dokumentert i `.env.example`), en FULLSTENDIG, KLIKKBAR lenke direkte i terminal-
output - de fleste SSH-klienter gjør en `https://`-URL klikkbar, null manuell tekstseleksjon. Usatt
variabel: uendret oppførsel (kun den bare billett-strengen, som før). 16 nye/utvidede tester
(`voice-page-wiring.test.ts` + ny `d260-enroll-ticket-clickable-url.test.ts`) grønt.
`pnpm --filter @jarvis/api typecheck`/`npx eslint` rene. Se D-260 i DECISIONS_AND_ASSUMPTIONS.md.
**Ikke ennå bekreftet fungerende live** - krever NAS-redeploy (`api`, `--no-cache` inntil videre) +
at Tobias setter `JARVIS_PUBLIC_VOICE_BASE_URL` og klikker den nye lenken.

**Forrige milepæl (uendret, MERGET, PR #167): D-259 - rett etter D-258-merge, mens Tobias fortsatt
testet på D-257 (før NAS-redeploy): "jeg sa bare hei Charlie så kommer alt dette tøyset" - en
skjermdump av `/voice` sin transkript-panel viste en lang, urelatert samtale om undertekster/
AI-Media han ikke hadde sagt noe om i denne økten.** Root cause: `voice.html` sin `appendTurn()`
legger ALLTID til nederst i `transcriptEl`, men INGENTING tømmer den mellom samtaler - i en
nettleserfane holdt åpen over flere test-økter (vanlig gjennom en hel D-25x-runde) hoper alle
tidligere samtaler seg opp i samme panel; en NY samtale starter stille nederst i en lang, urelatert
logg. Ren VISUELL sammenblanding - ALDRI selve WebSocket-sesjonen/backend-turene. **Fiks:**
`startConversation()` tømmer nå `transcriptEl` til tom-tilstand FØR mikrofontilgang/WebSocket-
oppkobling - hvert "Start samtale"-klikk gir et rent panel. Ny beskrivelse i
`voice-page-wiring.test.ts` (8/8 grønt, var 6). Se D-259 i DECISIONS_AND_ASSUMPTIONS.md.

**Forrige milepæl (uendret, MERGET, PR #166): D-258 - D-257 sin første live-test på NAS-en:
talegjenkjenning/-svar fungerte ENDELIG ("Hallo?" -> ekte
modellsvar fra Charlie), men klienten logget "ugyldig melding fra server" gjentatte ganger per tur
og lyden var brutt/uteble - opplevd av Tobias som "ingen respons", og direkte fulgt av eksplisitt
tilbakemelding om for mye manuell feilsøking hver gang noe feiler.** Root cause funnet UTEN en ny
SSH-/docker-logs-runde - Tobias sin ene limte tekniske logg var nok: `apps/web/voice.html` sin
`playTtsFrame()` bygger `new Int16Array(bytes.buffer)` per `tts_frame`-melding, som KREVER en
partall byte-lengde eller kaster `RangeError` - `session.ts` videresendte tidligere hver rå chunk
fra TTS-adapterens `playback.frames` direkte som én melding, og for `LocalPiperTts` (D-253) kommer
disse rett fra `proc.stdout`, UTEN garanti for sample-justerte grenser (samme strukturelle
sårbarhet fantes latent i `OpenAiTts`, men ble aldri utøvd før D-253). **Fiks:** ny
`alignPcm16Frames()` i `session.ts`, satt FØR `onTtsFrame()` i avspillingsløkken (sentralt - enhver
fremtidig TTS-adapter arver beskyttelsen automatisk) - bufrer en evt. overskytende siste byte til
neste chunk, ingen lyddata tapt. Samtidig: `voice.html` sin generiske feil-catch inkluderer nå
`err.message` + rå-meldingsstart i teknisk logg (direkte svar på "sett opp bedre logging").
Avklart at "Charlie" (modellens svar) er Jarvis sin TILTENKTE persona (Task #116), ikke en bug. Ny
`d258-tts-frame-byte-alignment.test.ts` (9 tester: 4 på funksjonen isolert + 1 på hele
`VoiceSession`-turen via ekte VAD-bane med en fake adapter som reproduserer nøyaktig samme
byte-mismatch-mønster). `pnpm --filter @jarvis/voice-gateway typecheck`/`npx eslint` rene. Full
`apps/voice-gateway`-suite 105/111 grønt (6 hoppet over, eneste feil den kjente, uendrede
`initdb: Permission denied`-sandbox-begrensningen). Se D-258 i DECISIONS_AND_ASSUMPTIONS.md.
**Ikke ennå bekreftet fungerende live** - krever NAS-redeploy (ingen Dockerfile-/binær-endring
denne gangen) + en faktisk `/voice`-test.

**Forrige milepæl (uendret, MERGET): D-257 - D-256 sin første live-test på NAS-en: INGEN krasj
denne gangen (D-254/D-256 fungerte EKSAKT som tiltenkt), men fortsatt `stt_error` - den nå faktisk
synlige feilen viste `local_whisper_process_failed:127: .../whisper-cli: error while loading
shared libraries: libwhisper.so.1: cannot open shared object file`.** Root cause: `cmake`-
standardbygget lenker `whisper-cli` DYNAMISK mot `.so`-filer, MED en ABSOLUTT RUNPATH bakt inn som
peker på byggestegets EGEN build-katalog - runtime-steget kopierer kun selve den kjørbare filen,
aldri den katalogen. **Fiks:** `-DBUILD_SHARED_LIBS=OFF` - whisper-cli lenkes nå STATISK, kun
ordinære systembibliotek-avhengigheter igjen. `libgomp1` lagt eksplisitt til `apt-get install` i
runtime-steget. Verifisert GENUINT isolert (kildetreet slettet før re-kjøring). Faktisk rebygget og
kjørende på NAS-en, avslørte D-258 på FØRSTE forsøk etter redeploy. Se D-257 i
DECISIONS_AND_ASSUMPTIONS.md.

**Forrige milepæl (uendret, MERGET): D-256 - D-255 sin første live-test på NAS-en: "den bare lukker
seg" - INGEN `voice_stt_error` denne gangen, men containeren restartet på HVER taleytring.** Full
loggutskrift viste den ekte årsaken: `Unhandled 'error' event ... Error: write EPIPE ... at
Object.end (stt.ts:228:20)` etterfulgt av en NY oppstartslinje - HELE Node-prosessen krasjet, ikke
bare én mislykket tur. **Root cause:** `LocalWhisperStt.end()` kaller `proc.stdin.end(wav)` uten en
`"error"`-lytter på selve `proc.stdin`-understrømmen - avslutter whisper-cli FØR Node er ferdig med
å skrive, feiler skrivingen med EPIPE, en uhåndtert `"error"`-hendelse på en Node-strøm tar ned
hele prosessen. Samme mønster funnet OG rettet i søsken-filen `tts.ts`. **Fiks:** begge metodene
legger nå til `proc.stdin.on("error", ...)` FØR `.end(...)`-kallet. Faktisk rebygget og kjørende på
NAS-en, avslørte D-257 (ekte, ikke-krasjende feilmelding) på FØRSTE forsøk etter redeploy. Se D-256
i DECISIONS_AND_ASSUMPTIONS.md.

**Forrige milepæl (uendret, MERGET): D-255 - D-254 sin nye `voice_stt_error`-logging avslørte den
EKTE feilen umiddelbart etter NAS-redeploy: `local_whisper_process_failed:1:`, exit-kode 1, HELT TOM
stderr.** Tom stderr på en normal exit var mistenkelig nok til å undersøke selve binæren i stedet
for å anta modell-/lyd-feil. Bygget den EKSAKT pinnede whisper.cpp-taggen (`v1.9.4`) lokalt og leste
kildekoden direkte: whisper.cpp bygger BEVISST en "utdatert navn"-advarselsstubb (kun `fprintf` +
`EXIT_FAILURE`) til FLERE binærnavn samtidig, deriblant literally `main` - mens den EKTE CLI-en
bygges under et helt annet CMake-target, `whisper-cli`. D-253 sin Dockerfile bygde HELE prosjektet
og lokaliserte binæren med `find ... \( -name "whisper-cli" -o -name "main" \)`, som traff BEGGE og
kopierte begge til samme mål - stubben vant på den faktiske NAS-builden. **Fiks:** Dockerfile bygger
nå eksplisitt `--target whisper-cli` (aldri en full prosjektbygg), `find` matcher nå KUN
`-name "whisper-cli"`, pluss `&& test -x` som byggetids-vaktpost. Faktisk rebygget og kjørende på
NAS-en, avslørte D-256 på FØRSTE forsøk etter redeploy. Se D-255 i DECISIONS_AND_ASSUMPTIONS.md.

**Forrige milepæl (uendret, MERGET): D-254 - D-253 sin første live-test på NAS-en feilet stille:
`/voice` ga kun `{"type":"error","error":"stt_error"}`, INGEN teknisk detalj noe sted for faktisk
diagnose.** Lest kildekoden (`session.ts` `finishTurn()`) FØR flere runder live-gjetting: den ekte
`stt.end()`-feilen ble kun lagret i `VoiceHealth` sitt in-memory `last_error`-felt - ALDRI logget (i
motsetning til søsken-katch-blokkene `voice_core_error`/`voice_message_error` i SAMME fil), og
`/status` eksponerte aldri `last_error` i det hele tatt. Samme "silently swallowed error"-klasse som
D-251/D-227, nå i tale-STT-banen. **Fiks:** `session.ts` logger nå `voice_stt_error` (samme mønster
som naboene); `health.ts` sin `snapshot()` inkluderer nå faktisk `last_error` per komponent -
`/status` viser nå siste feil uten ny redeploy for hver diagnoserunde. Faktisk rebygget og kjørende
på NAS-en, og fungerte EKSAKT som tiltenkt: avslørte D-255 sin rotårsak på FØRSTE forsøk etter
redeploy. Se D-254 i DECISIONS_AND_ASSUMPTIONS.md.

**Forrige milepæl (uendret, MERGET): D-253 - tale har ALDRI produsert ekte tale, verken på PC-en
eller NAS-en.** Rett etter D-251/D-252 testet Tobias voice-gateway direkte på NAS-en: "chat fungerer
ikke vopice". Oppstartsloggen viste `{"stt":"marker-test","tts":"fake-tts"}` -
`OPENAI_API_KEY` i `.env` var en nesten tom plassholderverdi (lengde bekreftet trygt, ALDRI selve
verdien i chat), og INGEN lokal whisper.cpp/piper var noensinne konfigurert, så `main.ts` sin
fallback-kjede landet alltid på rene testadaptere ("ingen lyd forlater maskinen") - forklarer trolig
mye av tidligere "skurrelyder"-rapporter gjennom økten. Tobias sitt svar på OpenAI-vs-lokalt valg:
"alle" (begge). **Levert:** ny `infra/local/voice-gateway.Dockerfile` (EGET image, atskilt fra det
delte api.Dockerfile - bygger whisper.cpp fra kildekode, henter Piper sin offisielle Linux-binær +
norsk stemme `no_NO-talesyntese-medium`, alle kilder verifisert mot offisiell dokumentasjon), setter
`JARVIS_WHISPER_BIN`/`_MODEL`/`JARVIS_PIPER_BIN`/`_MODEL` de eksisterende adapterne allerede leser.
Tobias legger selv inn en ekte `OPENAI_API_KEY` i `.env` på NAS-en (aldri i chat) som parallell vei.
Faktisk rebygget og kjørende på NAS-en (`"stt":"local-whisper","tts":"local-piper"` bekreftet i
oppstartsloggen), men første live `/voice`-test feilet på `stt_error` - se D-254 over. Se D-253 i
DECISIONS_AND_ASSUMPTIONS.md for full detalj.

**Forrige milepæl (uendret, MERGET): D-252 -
`device_id` var en literal delt av ALLE nettlesere, funnet rett etter D-251-fiksen samme
NAS-migreringsøkt.** Tobias, etter en tilsynelatende vellykket innrullering: "dette kan ikke komme
hver gang" (gjentatt "Autorisering feilet: enhet ikke innrullert"). Root cause funnet ved å spørre
databasen direkte i stedet for å gjette: `apps/web/index.html`/`dashboard.html`/`voice.html` brukte
ALLE samme hardkodede `device_id: "dev-web"` - innrullering fra ÉN nettleser (PC-en, brukt til
D-251-feilsøking) roterte STILLE nøkkelen bort fra enhver ANNEN allerede-innrullert nettleser
(telefonen), siden nøkkelrotasjon bevisst dreper utestående grants (D-131). **Fiks:** `device_id` er
nå en per-nettleser, tilfeldig generert OG `localStorage`-persistert verdi i alle tre sidene (samme
delte nøkkelnavn på tvers av dem - dashbord/tale/webchat på SAMME fysiske nettleser deler fortsatt
bevisst identitet, men FORSKJELLIGE nettlesere kolliderer aldri mer). Ny regresjonstest
(`d252-per-browser-device-id.test.ts`) beviser fiksen; alle tre sidene re-verifisert syntaktisk
gyldig. Hver allerede-innrullert nettleser må innrulleres på nytt ÉN gang (permanent enhetsidentitet
fra da av). Se D-252 i DECISIONS_AND_ASSUMPTIONS.md for full detalj.

**Forrige milepæl (uendret, PR #160 pending): D-251 -
`/chat` sin SSE-strøm kunne dø helt stille etter at headers var sendt, funnet live under NAS-
migreringen.** Tobias, etter innrullering mot den nye NAS-URL-en: "enrolla den men jarvis
responderer ikke" - tom svar-boble, ingen feilmelding, tomme API-logger. Root cause: den ytre
feilhåndteringen i `createApiServer()` gjorde `res.end()` uten logging når headers allerede var
sendt (nøyaktig SSE-grenen til `/chat`) - en feil fra `ConversationEngine.handle()` etter det
punktet var derfor usynlig for BÅDE klient og server-logg. **Fiks:** `/chat` sin SSE-gren fanger nå
`handle()` i egen try/catch (logger + sender et `error`-SSE-event FØR streamen lukkes), den ytre
catch-all-en logger nå alltid, `index.html` viser nå `error`-eventet, voice-gateway sin
`HttpCoreClient` bruker nå eventets konkrete melding. Ny DB-uavhengig regresjonstest
(`d251-chat-sse-error-event.test.ts`) beviser fiksen. Se D-251 i DECISIONS_AND_ASSUMPTIONS.md for
full detalj, inkl. Tobias sin direkte tilbakemelding om å lese koden FØR mer live-feilsøking.

**Forrige milepæl (uendret, PR pending): D-249 - live ende-til-ende webchat OG tale over Tailscale
bekreftet fungerende, samme økt.** Etter at Tailscale
`serve` (satt opp direkte i chat, ikke en kodeendring) løste selve tilkoblings-/TLS-laget for
`https://srby.<tailnet>.ts.net/` og `:3020`, meldte Tobias tre reelle taleproblemer i første
ende-til-ende `/voice`-test: "det kommer skurrelyder han leser ikke opp alt han hører meg dårlig kan
ikke avbryte han i en setning". Root cause 1: `getUserMedia({ audio: true })` ba ikke om
ekkokansellering - telefonens mikrofon plukket opp Jarvis sin egen TTS-lyd fra høyttaleren, og den
rent volumbaserte `EnergyVad` tolket dette som brukeren som snakker (selvutløst barge-in midt i
setningen + forgiftet STT). Root cause 2: TTS-lydrammer ble spilt av med harde kanter mellom
buffere (klikk-artefakt). **Fiks:** `getUserMedia` ber nå om `echoCancellation`/`noiseSuppression`/
`autoGainControl`; `playTtsFrame()` ruter nå gjennom en `GainNode` med kort fade inn/ut per ramme.
Begge isolerte, lavrisiko klient-side endringer i `apps/web/voice.html`. `voice-page-wiring.test.ts`
(7 tester) re-kjørt uendret grønt, inline-script syntaktisk verifisert (`node --check`). Se D-249 i
DECISIONS_AND_ASSUMPTIONS.md for full detalj. Nettverksjitter over Tailscale kan fortsatt gi hørbar
forsinkelse under dårlige forhold - IKKE løst av denne fiksen, dokumentert som gjenstående.

**Forrige milepæl (uendret, MERGET): D-250 - Jarvis flyttet fra dev-PC til UGREEN-NAS-en (Trinn 1),
Tobias direkte i chat: "det skal ligge på u green jobbe på pc og skal ha direkte tilgagn til
jarvis".** Presist `DEPLOYMENT_STRATEGY.md` §2 sitt allerede planlagte "Trinn 1", ikke en ny
arkitekturbeslutning - kildekode-gjennomgang bekreftet FØR utførelse at portabilitetsløftet holder
(ingen PC-spesifikke stier i compose/Dockerfile/migrasjoner). `docs/runbooks/D250_NAS_MIGRATION.md`
- trinnvis oppskrift (full `pg_dumpall`-backup FØR noe røres, `.env`/backup direkte mellom Tobias
sine egne maskiner, gjenoppretting og radantall-verifisering på NAS-en FØR PC-stacken stoppes,
eksplisitt rollback-vei). **Live utførelse gjennomført av Tobias selv via SSH samme dag** (PC → NAS
`.env`/backup-overføring via PuTTY `pscp`, `git`/Postgres-restore på NAS-en via en engangs
`alpine/git`-container og en dedikert read-only SSH deploy-key) - flere reelle infrastrukturproblemer
løst underveis (manglende SSH-klient på PC-en, NAS-ens SFTP-delsystem sandboxet til `/docker` - løst
med legacy SCP-protokoll, `Jarvis`-brukeren manglet hjemmekatalog/`docker`-gruppemedlemskap, NAS-ens
EGEN native Postgres okkuperte port 5432 - løst med `JARVIS_DB_PORT=5433`). **Bekreftet 2026-09-28
(direkte Tobias i chat: "den kjører på nas-en nå") - Jarvis kjører produksjon på UGREEN-NAS-en,
PC-en er tilbake til utviklings-/GPU-maskin (DEPLOYMENT_STRATEGY.md §2 Trinn 1 fullført).** Se D-250
i DECISIONS_AND_ASSUMPTIONS.md for full detalj.

**Forrige milepæl (uendret, MERGET): D-242 (PR #154, `27e523d`)** - merget under D-192 (CI grønt,
ingen åpne review-tråder). PR #155 (D-243)/PR #156 (D-244) fikk ny merge-konflikt mot oppdatert
`main` (samme docs-filer som #154 rørte) - løst (D-24x kronologisk rekkefølge: 240/241/242/243/245/
246/247/248), typecheck rent på berørte pakker, begge pushet på nytt for fersk CI. To uavhengige,
kjente flaky race-condition-tester (`ops/claude-worker/test/task-admission.test.mjs` PROOF 4 for
#155, `modules/core/test/embedded-postgres-port-lease.test.ts` for #156 - INGEN av dem rørt av disse
PR-enes docs-only-diff) feilet først, re-kjørt via `rerun_failed_jobs` for å bekrefte flake før
videre merge under D-192.

**Forrige milepæl (uendret, MERGET):** Vercel (D-248) og GitHub begge "tilkobling OK" på Tobias sin
host (se forrige milepæl for Vercel-detaljene). **Gmail bekreftet fortsatt live** ("tilkobling OK") -
IKKE en ny fiks denne runden, men en nyttig korreksjon: Gmail har ALLEREDE et eget, dedikert
reauth-script (`modules/core/scripts/google-email-reauth.ts`, bevisst SEPARAT fra
`google-drive-reauth.ts` - eget scope-sett `gmail.readonly`/`gmail.send`, samme persisterte
Desktop-OAuth-klient) som ble host-verifisert i D-47 (2026-08-17, `run_id 0f43f39d`,
`p1b_gmail_list_messages_live=PASS`) - `JARVIS_EMAIL_TOKEN` fra DEN kjøringen er fortsatt gyldig.
En tidligere feilaktig antakelse denne økten (fra en utdatert `.env.example`-kommentar alene, uten å
sjekke D-45/D-46/D-47/det eksisterende scriptet) foreslo å slå sammen Drive- og Gmail-reauth til
ett script - korrigert FØR noe ble bygget: det ville vært feil retning, stikk i strid med et bevisst
designvalg (egen fil, egen scope, rører aldri Drive/Calendar sin credential). Telegram (D-247) ikke
eksplisitt re-testet live ennå av Tobias denne runden. **GitHub Actions-betalingsblokkeringen ser ut
til å være løst** (rerun av det gamle, feilede run #999 på `main` fullførte i `in_progress`/reelle
steg, ikke lenger umiddelbar `startup_failure`) - men PR #154-#157 sine egne branch-commits har
FORTSATT aldri hatt en eneste sjekk-kjøring (`total_count: 0`), siden GitHub kun trigger CI på et nytt
push/pull_request-event, ikke retroaktivt. Denne commiten er delvis en test av om #157 nå faktisk får
en ekte CI-kjøring.

**Forrige milepæl (uendret): D-247/D-248:
"ALLE SKAL FUNGERE ABSOLUTT ALLE"-SYSTEMATISK GJENNOMGANG AV DE 6 GJENVÆRENDE CONNECTORENE** (Tobias
direkte i chat: "men alle skal fungere absolutt alle begynn på det") - github/google_calendar/gmail/
google_drive VERIFISERT TRYGGE (token kommer via standard Infisical-aware `ToolGateway.execute()`,
ingen bypass-lukking). **D-247 (Telegram):** `TelegramTransport.chatId` var frosset fra
`process.env` ved konstruksjon - SAMME Infisical-bypass-bug-klasse som D-246, pluss manglende
`JARVIS_TELEGRAM_CHAT_ID` i `credential_refs` (D-245-klasse). Fikset: konstruktøren tar nå en
resolver-funksjon mot `readSecretProvider`/`toolSecretProvider`, slått opp PÅ NYTT ved hvert
`notify`-kall. **D-248 (Vercel), STØRRE FUNN:** `VercelTransport` fantes ALDRI noe sted i
kodebasen - `transport("vercel")` falt ALLTID tilbake til `UnconfiguredHttpTransport`
(`vercel_not_configured`), uansett credential. Den tidligere antatte "Vercel fungerer nå etter
Docker-rebuild"-konklusjonen (forrige milepæl) var FEIL/prematur - rebuilden løste kun en separat
stale-image-årsak, aldri denne strukturelle mangelen. Bygget en ekte `VercelTransport` mot Vercel
sin offisielle REST API v6 (`GET /v6/deployments`), wiret inn i begge prosesser. 88 relevante
DB-uavhengige tester grønne (inkl. 5 nye for Vercel), typecheck/lint rene. Se D-247/D-248 i
DECISIONS_AND_ASSUMPTIONS.md for full detalj.

**Forrige milepæl (uendret, IKKE MERGET): D-246 - STØRRE STRUKTURELL BUG FUNNET OG FIKSET,
LIVE-DEBUGGET SAMMEN MED TOBIAS** - Neonomics feilet FORTSATT
etter D-245 (alle tre felt ✓ i dashbordet), Tobias: "når vi må kjøre det hver gang fungerer jo ikke
dash". Root cause: `stripeCredentialsProvider`/`vippsCredentialsProvider`/
`neonomicsCredentialsProvider`/`wallesterCredentialsProvider`/`fikenCredentialsProvider` sine
`getCredentials()`-lukkinger i `main.ts`/`worker-main.ts` leste rå `process.env[...]`, HELT UTENOM
den Infisical-primære `readSecretProvider`/`toolSecretProvider`-kjeden dashbordets "lim inn
ny verdi" (D-213) faktisk skriver til - en verdi lagret KUN i Infisical var derfor strukturelt
usynlig for selve finans-tjenestene, uansett hva dashbordets ✓ viste. Fikset i alle fem, begge
prosesser. **Samtidig funnet, samme runde:** `credential_refs` manglet `JARVIS_VIPPS_MSN` (vipps) og
`JARVIS_WALLESTER_API_BASE_URL`/`_ACCOUNT_ID` (wallester) - samme bug-klasse som D-245. 50 tester
re-kjørt grønt, typecheck/lint rene. Se D-246 i DECISIONS_AND_ASSUMPTIONS.md for full detalj.

**Forrige milepæl (uendret, IKKE MERGET): D-245 (PR #157) - Neonomics manglet DEVICE_ID i
`credential_refs`** - Tobias, rett etter at Vercel ble bekreftet fungerende (D-242, lokal
branch-kjøring): "feilet: tool_failed:neonomics_credentials_unavailable:tenant-personal" på Neonomics
sin "Test tilkobling", til tross for at både CLIENT_ID og CLIENT_SECRET viste ✓ som lagret.
Root cause: `neonomicsCredentialsProvider.getCredentials()` (`main.ts`) har siden D-111 krevd et
TREDJE felt, `JARVIS_NEONOMICS_DEVICE_ID` (en Jarvis-generert, stabil enhets-UUID), men
`connector-registry.ts` sin `neonomics`-oppføring listet kun de to første i `credential_refs` -
dashbordets "lim inn ny verdi"-felt for DEVICE_ID ble derfor ALDRI vist, og testknappen kunne
STRUKTURELT aldri lykkes uansett credentials. Fikset (DEVICE_ID lagt til i `credential_refs`), 30
eksisterende tester (`connector-registry.test.ts`/`d213-connector-credentials.test.ts`) re-kjørt
uendret grønt. Samme funn-klasse som D-236 og finance-sliceen i D-244s full-prosjekt-revisjon (Fiken
sin tilsvarende company-slug-gap). Se D-245 i DECISIONS_AND_ASSUMPTIONS.md for full detalj.

**Forrige milepæl (uendret, IKKE MERGET): D-244 (PR #156) - full-prosjekt-revisjon**, D-243 (PR #155)
- `.env`-parser CRLF-fiks, D-242 (PR #154) - connector-helsesjekk (Vercel/Fiken/Stripe/Vipps
`live_test`), alle tre fortsatt blokkert på GitHub Actions-betaling (ingen CI-kjøring i det hele
tatt, samme kontobrede fantom-`BuildFailed`-feil som rammer FERSKE pushes til `main` også). Merges
under D-192 så snart CI faktisk kan kjøre og blir grønt. **Bekreftet av Tobias, live på egen host:**
Vercel-fiksen (D-242) fungerer etter en lokal `git checkout claude/fase-d242-connector-health-sweep`
+ `docker compose ... up -d --build api worker` (MERK: `--force-recreate` alene bygger IKKE et nytt
image fra endret kildekode - `--build` er påkrevd), UTEN å vente på selve CI/merge.

**Forrige milepæl (uendret, MERGET): D-240 (PR #152, `19e8538`) - EKTE INFRA-BUG FUNNET
OG FIKSET** - Tobias fikk `403 tool_denied: tool_failed:fetch failed` FØRSTE gang han faktisk prøvde
D-213s "lim inn nøkkel"-skriving live (rett etter D-239-merge). Sporet PRESIST via
`docker compose logs infisical` til `DatabaseError: database "infisical" does not exist` -
`infra/local/docker-compose.yml` sin `postgres`-tjeneste oppretter KUN `jarvis`-databasen
(`POSTGRES_DB`, offisiell Postgres-image-begrensning); INGENTING opprettet noensinne de separate
`infisical`/`langfuse`-databasene begge containerne kobler til. Hullet lå skjult siden D-35s BO-07
(2026-08-13, databasen må ha eksistert fra en manuell, aldri kodifisert handling den gangen) helt til
D-213s skrive-sti (bygget en måned senere) faktisk traff `InfisicalSecretProvider.set()` for FØRSTE
gang i dag. **Umiddelbar unblocking gitt til Tobias** (`CREATE DATABASE infisical;` + `restart
infisical`, live i chat) FØR selve kodefiksen: ny `db-bootstrap`-engangstjeneste (SAMME
`pgvector/pgvector:pg16`-image som `postgres`) kjører `infra/local/bootstrap-databases.sql`
(idempotent `CREATE DATABASE ... WHERE NOT EXISTS ...\gexec`) FØR `infisical`/`langfuse` startes.
**Verifisert, ikke antatt:** `docker compose config` (ekte v5.1.1-binær) validerte hele filen
syntaktisk; SQL-logikken kjørt DIREKTE mot en ekte lokal PostgreSQL 16 (denne sandboxens
`postgresql-16`-pakke som `postgres`-systembrukeren) TO GANGER - første kjøring opprettet begge
databasene, andre kjøring (begge allerede eksisterende, SAMME situasjon som Tobias sitt
`jarvis-pgdata`-volum etter fiksen) var et REELT no-op, exit 0. 8 nye strukturelle wiring-tester
(`modules/core/test/d240-db-bootstrap-compose-wiring.test.ts`), 29 eksisterende compose-wiring-tester
re-kjørt uendret grønt. Se D-240 i DECISIONS_AND_ASSUMPTIONS.md for full detalj.

**Forrige milepæl (uendret, MERGET): D-239 (PR #151, `7105b85`) - RENT kosmetisk dashbord-restyling**,
Tobias direkte i chat: "forbedre dashbordet til og se moderne og jarvis ut".
`apps/web/dashboard.html` sin HELE `<style>`-blokk skrevet om til et mørkt/cyan "HUD"-tema med CSS
custom properties (`--bg`/`--panel`/`--accent`/`--success-*`/`--warn-*`/`--danger-*`/`--info-*`)
i stedet for hardkodede heksfarger - HVER selector (ID/klasse) UENDRET, INGEN HTML-struktur/JS/
datamodell-endring. Nytt: sticky/blurred header med pulserende statusprikk (rent CSS ::before,
ingen HTML-endring), cyan-aksentert typografi med gradient-skillelinjer, panel-skygger+hover-kant,
ensartede fokusringer, tilpasset scrollbar - INGEN ekstern font-/CDN-avhengighet (regel 9). Verifisert
FØR endringen at ingen test søker etter spesifikke fargeverdier/klassenavn/eksakt header-markup (null
testrisiko for en ren egenskapsverdi-endring), OG visuelt (samme fetch()-mock+headless Chromium-
metode som D-238, gjennom HELE den ekte enhets-/grant-/lasteflyten med syntetiske data for alle
seksjoner inkl. de 64 connectorene i fem kategorier) - kontrast, fokus/hover, pulserende prikk og
D-238s kollapsbare connector-grupper fungerer alle som før, kun med nytt utseende. De fire dashbord-
relaterte wiring-testsuitene (connector-credentials/governance/executive-mutations/voice-page, 48
tester) grønt uendret etter endringen. Se D-239 i DECISIONS_AND_ASSUMPTIONS.md for full detalj.

**Forrige milepæl (uendret): D-237+D-238 (PR #150, MERGET, `1b8d8f0`) - EKTE KODEFIKS + UX-forbedring**,
samme Tobias-melding ("gjør dash mer kult ... viktig at han vet om alt han kan gjøre og har tilgang
til"):
- **D-237 (selv-bevissthet):** `check_my_capabilities`/`executive.get_capability_status` sin
  `chat_accessible_tools` viste FØR bare om et mesh-verktøy STRUKTURELT fantes, aldri om det
  underliggende credential-referansen faktisk var konfigurert - Charlie kunne dermed liste
  `read_recent_email` som "tilgjengelig" selv om `JARVIS_EMAIL_TOKEN` var tomt. Ny
  `meshToolBindings()`-eksport (`@jarvis/tool-gateway`) + `gateway.hasSecret()`-oppslag per binding i
  `ExecutiveService.getCapabilityStatus()` gir nå et `configured: boolean`-felt per verktøy. 10
  tester i `capability-status.test.ts` (opp fra 8), 2 nye som beviser BÅDE positiv/negativ
  `configured`-status og fail-closed for en ikke-registrert binding.
- **D-238 (dashbord-UX):** "Integrasjoner"-seksjonen (64 connectorer i én flat liste) fikk
  kategorisert/kollapsbar gruppering (`<details>`/`<summary>`, "X/Y konfigurert" per gruppe), et
  samlet "N av M konfigurert" og et klientside-søkefelt (navn/kategori, ingen nytt nettverkskall).
  RENT presentasjon - `ConnectorStatusReport`-API-et uendret. Verifisert visuelt med en
  fetch()-mock + headless Chromium-skjermbilde gjennom HELE den ekte enhets-/grant-/lasteflyten
  (siden denne sandboxen ikke har Docker/Postgres) - gruppering/telling/åpen-lukket-standard
  fungerte eksakt som beskrevet. Fant OG rettet, FØR commit, en vacuous test-regresjon jeg selv
  introduserte (`dashboard-connector-credentials-wiring.test.ts` sitt eksakte
  `"function renderConnectors(data)"`-strengsøk sluttet å matche etter signaturendringen, ga
  `idx=-1` og en TOM `block` som gjorde `not.toMatch(...)` sann av feil grunn - rettet til et åpent
  prefiks-søk PLUSS eksplisitte lengde-/indeks-vakter).

Se D-237/D-238 i DECISIONS_AND_ASSUMPTIONS.md for full detalj.

**Forrige milepæl (uendret): D-236 (PR #149, MERGET, `1a73ab4`).** `EnvSecretProvider.get()`
(`modules/tool-gateway/src/gateway.ts`) behandlet en tom-men-satt `.env`-linje (f.eks.
`JARVIS_VIPPS_CLIENT_ID=`) som en "verdi" (kun `process.env[ref] ?? null`, som ALDRI fanger tom
streng) - dashbordets "Integrasjoner"-seksjon viste derfor connectorer som Vipps som `konfigurert`
selv om Tobias aldri hadde limt inn ekte credentials. Funnet av Tobias SELV, live på sin egen ferske
Docker-kjøring ("VIPPS ER IKKE INTEGRERT Å DET STÅR DET ER DET"), rotårsak sporet til kildekoden
(ikke gjettet), fikset til `return value ? value : null`. 5 nye tester
(`env-secret-provider-empty-value.test.ts`), eksisterende `connector-registry.test.ts`/
`d213-writable-secret-provider.test.ts` re-kjørt uendret grønt. Se D-236 i
DECISIONS_AND_ASSUMPTIONS.md for full detalj.

**Forrige milepæl (uendret): branch `claude/fase-status-update-post-d235` (PR #148, MERGET, `b1d4257`),
ren dokumentasjonsøkt.** `PROJECT_STATUS.md` hadde blitt stående med "ÅPEN SOM DRAFT"/"IKKE
MERGET"-merkinger for PR-er som en tidligere økt faktisk fulgte opp og merget rett etterpå (samme
D-192-fullmakt, PR-monitorering+merge er en egen, senere handling enn selve kode-PR-en). Den
oppdateringen rettet dét, uten å endre den historiske hendelsesbeskrivelsen.

**Alle PR-er t.o.m. #147 er MERGET til `main`.** Siden forrige `PROJECT_STATUS.md`-skriving har
følgende blitt fulgt opp og merget, alle under direkte D-192(-tillegg)-fullmakt i chat, CI grønt,
ingen åpne review-tråder, eksakt HEAD-/base-guard rett før hver merge:
- **PR #141 (D-228, Stripe host-akseptanse) → MERGET** (`c34732e`). `STRIPE_LIVE_GATE` sin kode-side
  er dermed FERDIG - kun uavhengig gjennomgang av selve host-bevisdet (eller Tobias sitt eget
  direkte akseptvedtak, se "Blokkeringer") gjenstår før `PASS_PENDING_ARCHITECT_REVIEW` blir et
  ubetinget `PASS`.
- **PR #142 (D-231, kuratert integrasjons-backlog registrert i `INTEGRATIONS.md`) → MERGET** (`406412a`).
- **PR #143 (D-230, K2-styringsdashbord `POST /governance/query`/`/mutate` + UI) → MERGET** (`34bcac9`,
  krevde manuell konfliktløsning i `DECISIONS_AND_ASSUMPTIONS.md` mot D-231, begge D-ID-radene
  beholdt i rekkefølge).
- **PR #144 (D-232, 50 backlog-connectorer synlige i dashbordet) → MERGET** (`80f5b2d`).
- **PR #145 (D-233, Q-36 Supabase lukket - kun Postgres-hosting, ingen connector) → MERGET** (`8d060d4`).
- **PR #146 (D-234, Q-37/Q-38 Neo4j+1Password droppet fra backlogen) → MERGET** (`2403577`).
- **PR #147 (D-235, D-35 Infisical host-akseptansescript LEVERT, IKKE host-kjørt) → MERGET** (`c06286c`).

**Netto resultat av D-231→D-235-rekken:** Tobias sin kuraterte ~73-punkts integrasjonsliste er nå
FULLT registrert - 16 var allerede bygget, 2 allerede dekket, 50 lagt til som synlig-men-ikke-
konfigurert backlog i dashbordet (6 av dem krever i tillegg en egen D-64 Core-vs-Adapter-port før de
kan bygges), 2 er ikke connectorer (Windows/macOS). Av D-231 sine fem flaggede avklaringspunkter er
FIRE lukket (Q-36 Supabase, Q-37 Neo4j, Q-38 1Password, pluss D-64-gaten selv registrert eksplisitt)
- **kun Q-39 (Windows/macOS) står fortsatt åpen**, se `OPEN_QUESTIONS.md`.

**Ingen kjent, byggbar-uten-Tobias kode gjenstår akkurat nå.** Det som står igjen er enten (a) noe
kun Tobias kan gjøre (host-kjøre D-235s Infisical-script, kredential-oppsett for de 50 nye backlog-
connectorene, Apple/HA/Google Ads-kontoer osv.), (b) en avklaring fra Tobias (Q-39), eller (c)
målingsbaserte spørsmål som venter på reell bruksdata (Q-03/Q-06/Q-09/Q-10/Q-11/Q-12/Q-19). Se
"Neste oppgave" for full liste.

**Historikk før PR #141-147 (uendret, fortsatt gjeldende på `main`): D-228** - Tobias sin FØRSTE
faktiske host-kjøring av Stripe-akseptansescriptet (D-225) er GRØNN. Fem reelle kodefeil funnet og
rettet underveis (feil ToolGateway-`tool_id`, en `??=`-sentinel som ikke overskrev en tom streng, et
ikke-eksisterende Stripe CLI-flagg, en webhook-seksjon som ventet på en allerede-tapt hendelse,
manglende CLI-autentisering) - `STRIPE_LIVE_GATE=PASS_PENDING_ARCHITECT_REVIEW` (alle tre navngitte
kriterier PASS med ekte Stripe-bevis, IKKE et ubetinget `PASS` før uavhengig arkitektgjennomgang,
samme presedens som W1 watchdog opprinnelig fulgte). **PR #97 (W1 watchdog) LUKKET UTEN MERGE** -
funnet ved forsøk på merge under D-192-tillegg at feature-en allerede var implementert (MER
gjennomarbeidet, fem ekstra bugfikser) og merget via en parallell PR #96 tilbake i 2026-09-19; se
"Andre åpne PR" under for full historikk. Tobias bekreftet direkte at issue #68 sin
ChatGPT-arkitektgjennomgang ikke lenger er en aktiv sti - rutine-PR-er avgjøres videre under direkte
D-192(-tillegg)-fullmakt i chat, ikke via issue #68.

> Denne filen er den ENESTE status-/handoff-filen (CLAUDE.md) og overskrives ved hver økt - full
> historikk finnes i git-commits/diff/PR-beskrivelser/DECISIONS_AND_ASSUMPTIONS.md, ikke her.

## ARBEIDSFORM-ENDRING (D-192, 2026-09-19) - GJELDENDE VIDERE

Tobias har DIREKTE (i interaktiv chat, ikke via issue #68 `ARCHITECT_TASK`) bedt om å bygge resten av
planen sammen med Claude uten ChatGPT-arkitekten som mellomledd, helt til punktet der videre fremgang
faktisk krever credentials/kontoer/MCP-koblinger - IKKE start ny scope utover masterplanen. issue #68
BEHOLDES som logg. Claude har STÅENDE FULLMAKT til å merge rutinemessige PR-er når CI er grønt/tester
består/ingen åpne funn. D-201 presiserer sluttmålet: hele masterplanen bygget/fungerende, ALLE eksterne
integrasjoner unntatt `Fiken`/`Walley` (permanent ekskludert), en helt autonom agent, drift på
UGREEN-NAS-en + Tobias sin PC (`gemma_local`) som tilleggskraft inntil dedikert maskin. Se
D-192/D-201 i DECISIONS_AND_ASSUMPTIONS.md og `CLAUDE.md` §Merge-autoritet.

**VIKTIG PRESEDENS (D-208, 2026-09-20):** D-192s delegering er IKKE ubegrenset - den gjelder rutine-
implementasjonsvalg INNENFOR eksisterende arkitektur/CLAUDE.md sine Ufravikelige regler, ALDRI en
fullmakt til å fjerne selve håndhevingsmekanismen en ufravikelig regel krever skal eksistere. Samme
grense bekreftet igjen for tale (D-212, Q-32 punkt 1) og for selvendring (D-208→D-214): eieren avslo
full ugjennomgått selvpatching TO GANGER etter eksplisitt risikogjennomgang - den vedtatte retningen
var et to-lags-kompromiss, ikke en full fullmakt.

**LÆRDOM (D-218→D-222, 2026-09-21):** "lokalt kodbart arbeid oppbrukt" er IKKE en selv-uttalt
konklusjon som skal stå uimotsagt - Tobias sitt "Fortsatt å bygg"/"fortsett å bygg" (FEM separate
ganger samme dag) etter nøyaktig en slik påstand utløste fem runder som alle fant en reell, ubestridt
bug av SAMME anti-mønster-klasse (`.catch(() => undefined)`/bar `catch {}` som svelger feil sporløst).
D-220 ble tatt av CI for en feil DB-atferds-antakelse i egen test; D-221 anvendte den lærdommen
PROAKTIVT (dokumenterte/verifiserte `.catch()`-kjeding krever avviste løfter, ikke synkrone kast, OG at
en simulert ROLLBACK-feil likevel må utføre en EKTE ROLLBACK for å ikke korrumpere senere tester FØR
push) - CI grønt på FØRSTE forsøk. D-221s egen metode-lærdom: D-220s editering av to filer etterlot
tre søsken i SAMME filer - et grep bør derfor lete etter BÅDE `.catch(() => undefined)` OG et bart
`catch { }` uten fanget feil-variabel (sistnevnte er et STERKERE signal - ingen mulighet til å logge
originalfeilen uten en kodeendring). D-222s egen metode-lærdom: da D-221 sin egen "ingen kjent uløst
kandidat gjenstår"-konklusjon (korrekt, INGEN navngitt kandidat var glemt) møtte en ny "fortsett å
bygg", var riktig neste steg et HELT FRISKT, BREDT søk på tvers av HELE `apps/`/`modules/` (ikke bare
filene forrige runde rørte ved) - fant fire helt nye forekomster i TRE andre moduler
(`tool-gateway`/`situations`/`apps/api`), utenfor erasure-domenet D-218→D-221 hadde fokusert på.
Praktisk konklusjon for neste runde: sjekk FØRST om forrige runde selv la igjen en navngitt, uløst
kandidat; er den listen tom, kjør et helt friskt bredt søk FØR "oppbrukt" konkluderes igjen.

## Hvor `main` står nå

- **D-235 (2026-09-22, egen isolert worktree/branch `claude/fase-d235-infisical-host-acceptance`,
  PR #147 MERGET, `c06286c`):** Reproduserbart host-akseptansescript levert for D-35 sin 10-punkts
  Infisical-produksjonsport - `modules/owner-controls/scripts/infisical-live.ts`+
  `infisical-live-host-run.ts` (samme mønster som `stripe-real-payment-acceptance.ts`/
  `k1-owner-control-authority-host-run.ts`, plassert i `owner-controls` for å unngå en sirkulær
  pakkeavhengighet mot `tool-gateway`). Dekker alle 10 punkter, inkl. TRE reelt NYE (punkt 8
  rotasjon/tilbakekalling via Infisical sin egen `DELETE /api/v3/secrets/raw/:secretName`, verifisert
  mot Infisical sin egen backend-kildekode; punkt 10 hvelv-spesifikk `pg_dump`/restore-backup for
  `infisical`-databasen; D-213 sin skrive-sti `owner_controls.set_connector_credential`
  ende-til-ende). Punkt 4 (TLS) dokumentert `N/A_DOCUMENTED` med forbehold, ikke fabrikkert.
  `.env.example` fikk de seks manglende `INFISICAL_*`-variablene. 26 nye DB-uavhengige strukturtester.
  `pnpm -w typecheck`/`npx eslint .` rene, begge CI-jobber grønne. **KODE LEVERT, IKKE HOST-KJØRT** -
  `D-35=PRODUCTION_VERIFIED` gjenstår til Tobias faktisk kjører scriptet mot sin ekte
  Docker-Infisical-instans. Se D-235 i DECISIONS_AND_ASSUMPTIONS.md for full detalj.
- **D-234 (2026-09-22, PR #146 MERGET, `2403577`):** Q-37 (Neo4j) og Q-38 (1Password) LUKKET - BEGGE
  DROPPET fra backlogen ("Hvis vi ikke trenger neo4j eller 1passord så dropper vi de" - Tobias,
  direkte chat). Business Graph (UA-3) dekker Neo4j-behovet, Infisical dekker 1Password-behovet -
  begge allerede produksjonsverifiserte/wired. Kun Q-39 (Windows/macOS) står igjen åpen av D-231 sine
  fem flaggede punkter.
- **D-233 (2026-09-22, PR #145 MERGET, `8d060d4`):** Q-36 (Supabase) LUKKET - Tobias bekreftet
  direkte at Supabase på D-231-listen betyr kun Postgres-hosting, ikke Supabase-spesifikke API-er.
  Ingen konflikt med regel 9, ingen ny connector, ingen kode.
- **D-232 (2026-09-22, egen isolert worktree/branch `claude/fase-d232-backlog-connectors-visible`,
  PR #144 MERGET, `80f5b2d`):** 50 nye backlog-connector-oppføringer i
  `modules/tool-gateway/src/connector-registry.ts` (64 totalt, opp fra 14), synlige i dashbordets
  "Integrasjoner"-seksjon som "ikke konfigurert" (ingen `live_test`, ingen credential satt). To nye
  `category`-verdier (`backlog`/`backlog_d64_gate`). `.env.example` fikk 50 nye tomme placeholder-
  linjer. 10 nye DB-uavhengige tester. `pnpm -w typecheck` (32/32)/`npx eslint .` rene. RENT
  SYNLIGHET - ingen D-64-port kjørt, ingen kode for noen faktisk leverandør-integrasjon. Se D-232 i
  DECISIONS_AND_ASSUMPTIONS.md.
- **D-231 (2026-09-22, egen isolert docs-only worktree/branch `claude/fase-d231-integration-backlog-plan`,
  parallelt med D-230/K2-dashboard-agenten på en ANNEN branch):** Tobias sin kuraterte 73-punkts
  integrasjonsliste registrert som backlog i `INTEGRATIONS.md` §4 (16 `ALLEREDE_BYGGET`/2
  `ALLEREDE_DEKKET`/53 `NY_BACKLOG`/2 `IKKE EN CONNECTOR`), fire nye åpne spørsmål lagt til
  (Q-36 Supabase, Q-37 Neo4j, Q-38 1Password, Q-39 Windows/macOS - se `OPEN_QUESTIONS.md`). REN
  DOKUMENTASJON - ingen kode, ingen credentials, `EXTERNAL_CREDENTIAL_SETUP_POLICY` (D-108) uendret.
- **PR #106-#140 MERGET.** Gemma-first-sagaen, UA-11 Executive Mode "K2" (D-207), HELE "Charlie"-linjen
  (personlighet D-208/selv-bevissthet D-209/minneverifisering D-210, PR #117-#119), Infisical-wiring +
  integrasjons-dashboard lese-del (D-211, PR #120), voice-gateway daglig-bruk-overflate (D-212, PR #121),
  connector credential-skriving + utvidet live_test (D-213, PR #122), trygg selvendring - to-lags-
  modellen (D-214, PR #123), selvendring - EKTE requires_approval-produsent for vilkårlig kode + merge-
  koblingen (D-215, PR #125), UA-11 executive dashboard mutasjons-delen (D-216, PR #126), lokal
  whisper.cpp/piper STT/TTS - EKTE subprosess-implementasjon (D-217, PR #128), FEM uavhengige "silent
  error swallowing"-fikser (D-218 scheduler/D-219 policy-avslag-audit/D-220 erasure-fail-status-persist/
  D-221 erasure-rollback-stier/D-222 telegram+advisory-lock+device-registry, PR #130+#132+#133+#134+#135)
  - se git-historikk/DECISIONS_AND_ASSUMPTIONS.md, ikke gjentatt her.
- **D-223 (2026-09-22, PR #136 MERGET, `78ca6c1` - ren dokumentasjons-/statusoppdatering, INGEN
  kodeendring):** Q-32 punkt 3 (lokal whisper.cpp/piper) er nå FULLSTENDIG lukket, ikke bare kode.
  Tobias lastet ned og installerte `whisper-cli.exe`+`ggml-small.bin` (whisper.cpp, fra `b5130`
  nightly-CI-releasen, IKKE hovedreleasen som kun har kildekode) og `piper.exe`+
  `no_NO-talesyntese-medium.onnx` (piper, norsk stemme fra `rhasspy/piper-voices`) på sin egen
  Windows-maskin, satte alle fire `JARVIS_WHISPER_*`/`JARVIS_PIPER_*`-miljøvariabler, og bekreftet EKTE
  norsk tale-syntese (`piper.exe` produserte en reell `.wav`-fil fra norsk tekst, avspilt og bekreftet
  å faktisk høres ut som norsk). D-217 sine `UNVERIFIED`-CLI-flagg-antakelser er nå bevist korrekte mot
  ekte binærer. Se D-223 i DECISIONS_AND_ASSUMPTIONS.md for full detalj.
- **D-224 (2026-09-22, PR #137 MERGET - ren dokumentasjons-/statusoppdatering, INGEN kodeendring):**
  Stripe - ekte credentials konfigurert OG faktisk API-tilkobling bevist. Tobias opprettet en
  Stripe-konto, satte `JARVIS_STRIPE_SECRET_KEY` (`rk_live_...` restricted key)/
  `JARVIS_STRIPE_WEBHOOK_SECRET` (via `stripe listen --all-snapshot
  --live`)/`JARVIS_STRIPE_TENANT_ID` i `.env`, og et direkte `curl` mot `api.stripe.com/v1/balance`
  returnerte et ekte autentisert svar (`livemode:true`, `nok`). **PRESIST: dette er IKKE
  `STRIPE_LIVE_GATE=PASS`** - ingen eksisterende kodesti øvde faktisk `stripe_payment_execution`/
  `stripe_refund_execution`/`stripe_webhook_reachability` mot disse credentialene på dette tidspunktet (
  `stripe-live.ts`/`stripe-live-host-run.ts` bruker bevisst en fake transport-factory uansett ekte
  nøkler). Gate oppdatert fra `PENDING_CREDENTIALS` til
  `CREDENTIALS_CONFIGURED_AWAITING_LIVE_ACCEPTANCE_SCRIPT`. Se D-224 i DECISIONS_AND_ASSUMPTIONS.md,
  `docs/RUNTIME_GATES.md`, `docs/SOVEREIGN_GRADUATION_MATRIX.md` for full detalj.
- **D-225 (2026-09-22, PR #138 MERGET - EKTE KODE, ikke docs):** "gå videre med Stripe-
  akseptanseskriptet" - bygget `modules/finance/scripts/stripe-real-payment-acceptance.ts`+
  `-host-run.ts`, som lukker DEN NØYAKTIGE mangelen D-224 flagget - et akseptanseskript som faktisk
  gjør EKTE Stripe-API-kall (gjenbruker den allerede ferdigbygde `StripeTransport`, INGEN ny
  produksjonstransportkode) mot en Stripe TEST-modus-nøkkel (ny env-var `JARVIS_STRIPE_TEST_SECRET_KEY`,
  ALDRI den ekte live D-224-nøkkelen - tre uavhengige D-41-blast-radius-lag). Beviser, NÅR faktisk
  host-kjørt: `stripe_payment_execution` (ekte create+bekreft-med-test-kort+refresh),
  `stripe_refund_execution` (ekte refusjon), `stripe_webhook_reachability` (spawner ekte `stripe
  listen`, fanger dens ferske `whsec_`, lar Stripe sin EGEN ekte webhook-hendelse ankomme den kjørende
  serveren - ingen håndlaget fake-signatur denne gangen). `pnpm -w typecheck` (32/32)/`npx eslint .`
  rene. **IKKE ENNÅ HOST-KJØRT** - `STRIPE_LIVE_GATE` forblir UENDRET
  `CREDENTIALS_CONFIGURED_AWAITING_LIVE_ACCEPTANCE_SCRIPT` inntil Tobias faktisk henter en gratis Stripe
  TEST-nøkkel og kjører scriptet. Se D-225 i DECISIONS_AND_ASSUMPTIONS.md for full detalj.
- **D-226 (2026-09-22, PR #139 MERGET - EKTE KODE, ikke docs):** Q-32 punkt 1 (OpenAI som
  taleprosessor) FULLSTENDIG lukket - Tobias verifiserte selv, live i chat, alle fire
  matrise-regel-3-felt (region=EU, DPA godkjent, trening-på-data korrigert fra en feilaktig "av"-
  antakelse til faktisk AV funnet PÅ og deretter DEAKTIVERT av Tobias, retensjon inntil 30 dager/ZDR
  tilgjengelig). `OpenAiStt`/`OpenAiTts` sin `processor_terms_status` flippet fra `"NOT_VERIFIED"` til
  `"VERIFIED"` i produksjonskode - OpenAI STT/TTS er nå `ALLOWED_EXTERNAL_PROCESSOR` for alle memory
  spaces UNNTATT `health` (D-23, uendret) og `CLIENT_ASSERTED`-autoritet (D-123, uendret). Alle berørte
  tester oppdatert. Se D-226 i DECISIONS_AND_ASSUMPTIONS.md for full detalj.
- **D-227 (2026-09-22, PR #140 MERGET):** TOLV nye `catch {}`-steder som svelget feil helt sporløst i periodiske per-tenant
  sveipjobber - SAMME anti-mønster-klasse som D-218→D-222, denne runden ALVORLIGERE fordi en reell
  per-tenant-feil var UMULIG å skille fra legitim null-aktivitet i det returnerte sveipresultatet. Ni
  sveipfiler (`modules/finance/src/{neonomics,vipps,stripe,spend,wallester}-sweep.ts`,
  `modules/business/src/{open-loop,scoring}-sweep.ts`, `modules/business/src/business-event-sync.ts`,
  `modules/growth/src/action-recommendation-sweep.ts`) PLUSS tre søsken-steder i de underliggende
  `syncPending{Stripe,Vipps,Neonomics}Payments()`-metodene i `modules/finance/src/service.ts` (samme
  kallkjede, samme usynlighetsproblem). Fiks: strukturert `console.error` per steg, isolasjon/
  `failed`-tellere/retur-kontrakter UENDRET i alle 12 steder. Eksplisitt vurdert og UTELATT (dokumentert
  begrunnelse): `modules/knowledge/src/filesystem-source.ts` (forventet filsystem-churn, korrekt stille
  ved design), `modules/knowledge/src/sync.ts` (allerede har et synlig `report.failed`-signal til én
  direkte kaller, egen lavere-prioritert post), `service.ts` sine tre `catch { throw new Error(...) }`
  webhook-envelope-steder (IKKE stille - kaster synkront videre til HTTP-kalleren, tap av detalj er et
  separat, mindre problem). `pnpm -w typecheck` (32/32)/`npx eslint .` på alle 10 endrede filer rene.
  Kjørbare tester grønne (0 `AssertionError` i hele testkjøringen); alle 30 feilende testfiler feiler
  UTELUKKENDE på kjent sandbox-begrensning (`initdb: Permission denied`), ikke regresjon. CI (GitHub
  Actions) grønt på ALLE tre jobber (`gitleaks`/`build-test`/`windows-git-auth`). Se D-227 i
  DECISIONS_AND_ASSUMPTIONS.md for full detalj.
- **D-228 (2026-09-22, PR #141 MERGET, `c34732e` - EKTE KODE, fire iterative fiks-commits):** Tobias sin FØRSTE
  faktiske host-kjøring av D-225 sitt Stripe-akseptansescript. Fem reelle kodefeil funnet og rettet
  UNDERVEIS, live sammen med Tobias via skjermdeling: (1) `submit_payment_intent` kalt via feil
  ToolGateway-`tool_id` (`finance_stripe` i stedet for `finance`) - `unknown_tool`; (2) en
  `JARVIS_FIKEN_REFRESH_TOKEN`-sentinel som brukte `??=`, som IKKE overskriver en allerede TOM streng
  arvet fra `.env.example` - `credential_unavailable`; (3) `--all-snapshot` er IKKE et ekte Stripe
  CLI-flagg (verifisert mot Tobias sin FAKTISKE `stripe listen --help`, D-41 - aldri gjettet) - fjernet;
  (4) webhook-seksjonen ventet på en `payment_intent.succeeded`-hendelse som allerede var sendt/tapt
  FØR `stripe listen`-tunnelen koblet til (CLI-en er en LIVE tunnel, ALDRI en hendelses-omspilling) -
  rettet ved å trigge en FERSK betaling INNE i seksjonen, etter tilkobling; (5) CLI-en krevde separat
  interaktiv `stripe login` - rettet ved å sende test-nøkkelen direkte via `--api-key`. **Sluttresultat,
  FAKTISK host-kjørt og grønt** (`run_id=f3f70055`, `hard_fail=false`): ALLE tre navngitte kriterier
  PASS med ekte Stripe-bevis (en ekte PaymentIntent-ID/en ekte refusjons-ID/
  en ekte webhook-hendelses-ID), pluss `secret_redaction`/`cleanup` PASS.
  **`STRIPE_LIVE_GATE=PASS_PENDING_ARCHITECT_REVIEW`** (scriptets egen presise status - IKKE et
  ubetinget `PASS`, venter på uavhengig arkitektgjennomgang, samme presedens som W1 watchdog).
  `pnpm -w typecheck`/`npx eslint` rene for alle fire delfikser. Se D-228 i DECISIONS_AND_ASSUMPTIONS.md
  for full detalj.

- **D-230 (2026-09-22, branch `claude/fase-d230-k2-governance-dashboard`, PR #143 MERGET, `34bcac9`
  - krevde manuell konfliktløsning i `DECISIONS_AND_ASSUMPTIONS.md` mot D-231, begge D-ID-rader
  beholdt i rekkefølge, `pnpm -w typecheck` re-verifisert etter merge):** K2-dashboardet -
  `@jarvis/governance` (D-207) fikk sin første HTTP-rute/UI-flate.
  `apps/api/src/server.ts`: `GOVERNANCE_QUERY_ACTIONS`/`GOVERNANCE_MUTATE_ACTIONS` bak nye
  `POST /governance/query`/`POST /governance/mutate` (SAMME `deps.executive.gateway`-instans,
  `tool_id: "governance"`, ingen ny `ApiDeps`-nøkkel); `get_delegation_board` lagt til den
  eksisterende `EXECUTIVE_QUERY_ACTIONS` (nå fire, ikke tre, medlemmer). `apps/web/dashboard.html`:
  ny "Styring (K2)"-seksjon (beslutningslogg/scenarier/risikoregister/mål-OKR/delegeringstavle),
  ingen bekreftelsesmodal for governance-skriving (alle handlinger klasse A/B). 37 nye DB-uavhengige
  tester (`governance-query-mutate-wiring.test.ts`: 16, `dashboard-governance-wiring.test.ts`: 21) +
  `executive-query-wiring.test.ts`/`executive-mutate-wiring.test.ts` oppdatert for det fjerde
  `EXECUTIVE_QUERY_ACTIONS`-medlemmet - alle 57 relevante tester kjørt DIREKTE og grønne lokalt.
  `pnpm -w typecheck` (32/32)/`npx eslint .` rene. Full `pnpm -w test` i bakgrunnen: 856 linjer output
  over store deler av workspacet FØR verktøyets egen bakgrunnstidsavgrensning avsluttet prosessen (IKKE
  et eksplisitt sluttresultat denne økten) - eksplisitt grep for `FAIL`/`AssertionError`/`✗` i alle 856
  linjene ga NULL treff utenom kjent `initdb: Permission denied`-sandbox-begrensning (D-193→D-229).
  Verifiseres fullstendig av CI. Se D-230 i DECISIONS_AND_ASSUMPTIONS.md for full detalj.

## Andre åpne PR (utenfor denne øktens D-192-scope)

Ingen - **PR #97 LUKKET 2026-09-22, IKKE merget, ingen kode tatt inn.** Tobias bekreftet direkte i
chat at issue #68 sin ChatGPT-arkitektgjennomgang ikke lenger er en aktiv sti, og ga direkte fullmakt
(D-192-tillegg) til å avgjøre PR #97 selv. Ved forsøk på å merge (`mergeable_state=dirty`, 123 commits
bak `main`) ble konflikten undersøkt og avdekket at **PR #96** - opprettet ETT MINUTT etter PR #97,
samme dag (2026-09-19) - implementerte NØYAKTIG samme W1-watchdog-feature, gikk gjennom FEM
ytterligere reelle bugfikser (D-181 BLOCKER B1 t.o.m. D-193 BLOCKER B5, inkludert D-191 BLOCKER B4 -
kostnadssikringsmekanismen kunne strukturelt ALDRI utløses i produksjon under ekte RLS-håndhevet
runtime-rolle før den fiksen), besto host-akseptanse (16/16 markører, `run_id=28c2059a`), og ble
**merget** samme dag under DIREKTE D-192-fullmakt. `main` har derfor lenge hatt den komplette,
mer gjennomarbeidede watchdog-implementasjonen - PR #97 sin egen host-akseptanse (`run_id=2e40685c`,
2026-09-21) testet en allerede-utdatert kodeversjon som PASSET korrekt for det den faktisk inneholdt,
men manglet minst fem kjente, rettede feil. Å merge PR #97 ville stille re-introdusert allerede
rettede kritiske feil. Dette var en bokføringsglipp fra en tidligere økt (to parallelle branches for
samme oppgave, kun én fulgt opp til lukking) - lukket med forklarende kommentar, ingen ny kode.

## Blokkeringer

Ingen kjente kode-blokkeringer akkurat nå - **all lokalt kodbar arbeid er FERDIG t.o.m. PR #147.**
`EXTERNAL_RUNTIME_EVIDENCE_BLOCKERS` (D-170) - dekker resten av masterplanen: Growth-stack
live-evidens, iPhone/Watch/Home/Personal/Health LIVE, off-site backup/monitoring. Se
`docs/SOVEREIGN_GRADUATION_MATRIX.md`. `SOVEREIGN_COMPLETE=false` FORBLIR.

**Q-32 er FULLSTENDIG LUKKET på alle tre punkter, EKTE på `main`** (D-226, PR #139 MERGET) - ingen
gjenstående handling for denne kapabiliteten, se `docs/OPEN_QUESTIONS.md`.

**Stripe (D-224/D-225/D-228): FAKTISK HOST-KJØRT OG GRØNT, PR #141 MERGET.**
`STRIPE_LIVE_GATE=PASS_PENDING_ARCHITECT_REVIEW` er nå det ENESTE gjenstående - siden issue #68 sin
ChatGPT-arkitektgjennomgang ikke lenger er en aktiv sti (Tobias bekreftet direkte), er dette et
Tobias-avgjørelsespunkt: enten en uavhengig gjennomgang av selve host-bevisdet et annet sted, eller
et direkte Tobias-akseptvedtak i chat om at den allerede leverte host-evidensen (`run_id=f3f70055`)
er tilstrekkelig til å kalle gaten et ubetinget `PASS`. Ingen ytterligere kode gjenstår.

**PR #97 (W1 watchdog) LUKKET uten merge, se "Andre åpne PR" over** - main har allerede en mer
gjennomarbeidet, allerede-merget watchdog-implementasjon (PR #96).

**D-35s 10-punkts host-produksjonsport for Infisical: reproduserbart akseptansescript LEVERT OG
MERGET (D-235, PR #147), MEN FORTSATT IKKE runtime-verifisert** - Tobias må selv kjøre
`infisical-live-host-run.ts` før `D-35=PRODUCTION_VERIFIED` kan erklæres.

**Q-39 (Windows/macOS) står åpen** - trenger en presisering fra Tobias om hva han faktisk mener med
disse to som egne "integrasjoner" før noe klassifiseres som byggbar backlog, se `OPEN_QUESTIONS.md`.

**De 50 nye backlog-connectorene (D-232) er RENT SYNLIGHET** - ingen credentials, ingen `live_test`,
ingen faktisk API-kode for noen av dem. Faktisk oppkobling venter på D-108
(`EXTERNAL_CREDENTIAL_SETUP_POLICY=DEFER_UNTIL_FINAL_INTEGRATION_PHASE`) - en samlet fremtidig fase,
ikke noe som bør startes stykkevis uten at Tobias ber om det. Seks av dem
(HubSpot/Pipedrive/Linear/Jira/Trello/Todoist, `category:"backlog_d64_gate"`) krever i tillegg en
egen D-64 Core-vs-Adapter-beslutningsport FØR noen kode skrives for dem.

Embedded-Postgres DB-avhengige tester (`initdb: Permission denied`) kan fortsatt ikke kjøres i DENNE
sandbox-økten - kjent, uendret begrensning; CI (GitHub Actions) kjører dem derimot uten problemer.

## Neste oppgave

**PRIORITERT (Tobias, 2026-09-25, i chat mens D-268-redeploy pågikk): Charlie sin FAKTISKE
verktøytilgang i live chat/voice er sterkt begrenset - undersøk RETT ETTER at talebugen (D-262→D-268)
er bekreftet løst live.** Tobias sin ekte `/voice`-samtale (sesjon `sess-813b9d85-...`) viste at Charlie,
spurt direkte "hva er alt du kan gjøre" og "kan du søke på nettet"/"kan du se din egen kode"/"kan du
forbedre deg selv", KUN rapporterte 5 verktøy: lese e-post, lese kalender, lese GitHub-issues, søke i
minnet, og sjekke egne kapabiliteter - INGEN skriving (ikke minne-skriving, ikke e-post/kalender/GitHub-
skriving), ingen Vercel (Tobias spurte eksplisitt - "ingen Vercel-connector i lista"), intet nettsøk. Han
sa eksplisitt: "dette her er noe du må lagre og se på med en gang vi har fikset voice siden den ser
ingenting vet ingenting den er jo helt dum." Dette står i sterk kontrast til hva som er MERGET/bygget i
repoet (Task #118 owner-facing memory verification/skriving, #117 chat-facing tool/connector self-
awareness, #121/#123 self-modification, #124 executive dashboard mutations, D-248 Vercel
`read_deployments`, full GitHub-kontrollplan D-64-vurdert osv.) - undersøk om dette er (a) en bevisst,
fortsatt-gjeldende kapabilitetsgrense i selve chat-/voice-system-prompten (ikke alt bygget er nødvendigvis
eksponert der), (b) en reell wiring-regresjon der nyere verktøy sluttet å nå `chat()`/`chatStream()` sin
tool-liste, eller (c) noe annet - LES KODEN direkte (system-prompt-bygging i modules/core, ToolGateway sin
faktiske tool-eksponering til chat-turen) FØR noe konkluderes eller fikses, samme D-41-disiplin som resten
av denne økten. IKKE start denne undersøkelsen midt i en pågående D-26x-redeploy/live-test-runde - fullfør
talebug-verifiseringen først.

**D-242 (denne PR-en) venter på CI/merge - når den er merget er det, per samme repo-gjennomgang som
fant D-242, IGJEN ingen kjent "byggbar uten Tobias"-kode.** Gjenstående punkter under er ellers enten
Tobias-handlinger, en Tobias-avklaring, eller målingsbaserte spørsmål som venter på reell bruksdata:

1. **D-35 Infisical (D-235, PR #147 MERGET) - Tobias kjører scriptet.** `node --env-file=.env
   --experimental-transform-types modules/owner-controls/scripts/infisical-live-host-run.ts` mot sin
   ekte Docker-Infisical-instans. Krever de seks `INFISICAL_*`-variablene satt i `.env` (se
   `.env.example`) OG at et Infisical-prosjekt/maskinidentitet allerede er opprettet
   (BO-07-prosedyren, `docs/RUNTIME_GATES.md`). Output limes inn for gjennomgang FØR
   `D-35=PRODUCTION_VERIFIED` kan erklæres.
2. **Stripe (D-228, PR #141 MERGET) - Tobias-avgjørelsespunkt.** `STRIPE_LIVE_GATE` er kode-messig
   FERDIG og host-kjørt grønt. Siden issue #68 ikke lenger er en aktiv sti, må Tobias selv bestemme om
   den allerede leverte host-evidensen holder til et ubetinget `PASS`, eller om han vil ha en ekstra
   uavhengig gjennomgang.
3. **Q-39 (Windows/macOS) - avklaring fra Tobias.** Mener han lokal skrivebordsautomatisering på
   Windows-PC-en (analogt Apple Shortcuts-punktet), noe knyttet til det eksisterende
   Apple/macOS-D-36-sporet, eller noe annet? Se `OPEN_QUESTIONS.md`.
4. **50 backlog-connectorer (D-232) - venter på samlet credential-fase.** Synlige i dashbordet, ingen
   kode/credentials ennå (D-108). Seks av dem (HubSpot/Pipedrive/Linear/Jira/Trello/Todoist) krever i
   tillegg en egen D-64-port før koding starter. Ikke noe å starte stykkevis uten Tobias sin
   prioritering av hvilken connector som er først.
5. **Fersk, BREDT kode-nivå gap-søk** (grep etter BÅDE `.catch(() => undefined)` OG et bart
   `catch { }` uten fanget feil-variabel, HELE `apps/`/`modules/`) hvis bedt om å fortsette å bygge -
   ingen kjent, allerede-registrert uløst kandidat gjenstår fra DENNE anti-mønster-klassen akkurat nå
   (D-227 lukket alle kjente sveip-relaterte funn).
6. **OpenAI-taleprosessoren (Q-32 punkt 1, D-226 MERGET) - valgfritt neste skritt.** Verifisere
   ende-til-ende at en ekte OpenAI STT/TTS-samtale faktisk fungerer i praksis (host-akseptanse, som
   D-223 gjorde for lokal tale) - ikke eksplisitt bedt om av Tobias ennå.
7. **Anthropic/OpenAI/Gemini connector-helsesjekk (D-242 - eksplisitt avgrenset, ikke bygget) -
   valgfritt neste skritt hvis Tobias ber om det.** De tre modell-leverandørene forblir
   `presence_only` i dashbordet - de går via `ModelGateway`, ikke `ToolGateway` (intet
   `tool_id`/`action` finnes for dem), så `ConnectorHealthSweep`/`live_test`-mønsteret dekker dem
   IKKE. En egen probe (lett, autentisert kall mot hver leverandørs modell-liste-endepunkt) er mulig,
   men krever egen design - ikke gjettet frem i D-242.
8. **`EXTERNAL_RUNTIME_EVIDENCE_BLOCKERS` (D-170) - alle krever Tobias-kontoer/maskinvare/tilgang:**
   iPhone/Watch/Home/Personal/Health LIVE-bevis, Growth-stack live-evidens, off-site backup/monitoring,
   Apple Developer-konto/HA-instans, Google Ads-konto, Gemini-nøkler.
9. **Måles/avgjøres senere, ikke diskuteres nå:** Q-03 (STT/TTS-leverandør), Q-06 (WSL2 vs VM),
   Q-09 (kø-motstack), Q-10 (grafdatabase-behov), Q-11 (lokal GPU-økonomi), Q-12
   (satellitt-maskinvare), Q-19 (tale-latens-herding).
10. Merk: Tobias sin `rk_live_...` Stripe-nøkkel og en fersk `sk_test_...`-nøkkel ble begge limt inn
   direkte i chat (D-224 og en senere test-nøkkel) - han er selv klar over dette og har bekreftet at
   han roterer den live-nøkkelen senere; ingen handling påkrevd fra Claude nå utover å ikke glemme å
   nevne rotering om anledningen byr seg.

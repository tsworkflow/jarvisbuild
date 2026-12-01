# WP-PGA: programindeksen (PG1), programportene og ORL (PG3) og feilkode-registeret (DX0)

**Status:** BUILT_UNWIRED. Ingen kjøretidskode importerer programmodulen (testen `program-index-repo.test.ts` vokter det), ingen migrasjon, ingen nye pakker, ingen endringer under `.github/`.
Vakten står i modus **report** (funn skrives ut, men feiler ikke bygget). Å slå på håndhevelse er én verdi (§5). HF6 §24 er **ikke adoptert** som styrende (ADR-001, Q-43): indeksen er et
nytt, separat dokument og endrer ikke `docs/CANONICAL_SPEC.md`. Alt er `NOT VERIFIED` mot NAS og live; ingen port eller nivå står som PASS.

**Fiks-runde 1 (review-funn M1-M6 og L1-L8):** låsen ved registrering (§6), strengere krav til evidens (§6), live kontraktstaleness (§6), SQL-leseren i tekstrekkefølge med dynamisk DDL og kvitteringskrav (§4, §9),
frosne minimumsregler og flertallsmønstre i manifestet (§5), feilkodenes gjentakbarhet (§7). Byggerens egne beslutningsforslag heter `PGA-D-01..` (planens `D-PROG-01..11` er et annet navnerom).

## 1. Hva dette er (og ikke er)

- En **maskinlesbar indeks over programmets komponenter** (hvem eier hvilken tabell, migrasjon, kontraktfil, hendelsestype, compose-tjeneste og katalog), en **skanner** som finner dobbelt eierskap,
  uavhengige duplikater og utdaterte påstander, og en **modus-bryter** som lar eieren innføre håndhevelse uten ny kode.
- **Programportene** (17 stk.) og **Operational Readiness Levels** (ORL0-ORL5) som data: alle står `OPEN` i dag. En port kan bare stå `PASS` med gjenverifiserbar evidens fra en kommando som lyktes, og
  den regnes som `OPEN` igjen så snart en bundet komponents kontraktfiler er endret etter evidensen (fingeravtrykket regnes live fra filene: det venter ikke på `fingerprint --write`). «Åpnes igjen» betyr at den
  EFFEKTIVE statusen i rapporten er `OPEN`; selve port-filen står uendret som `PASS` til noen registrerer en gjenåpning (§6).
- **Feilkode-registeret** (DX0): stabile koder `NAVNEROM.NAVN` i `packages/contracts/src/error-codes.ts`, med mapping fra eksisterende årsaksstrenger.
- Det er **ikke** en kjøretidstjeneste, ikke et styringsvedtak og ikke en erstatning for beslutningsloggen. Indeksen sier hva som finnes; den bestemmer ingenting.

## 2. Filene

| Sti | Innhold |
| --- | --- |
| `config/program/manifest.json` | Planversjoner og adopsjonsstatus, dekningsroter, modus (`guard.mode`), eksklusive navn, reserverte prefikser, regelen mot ACTIVE-tilstand i læringstabeller. |
| `config/program/components/<id>.json` | **Én fil per komponent** (sharding: parallelle pakker berører ulike filer, ingen delt JSON å konflikte i). |
| `config/program/gates/G01.json ... G17.json`, `config/program/orl/ORL0.json ... ORL5.json` | Portene og nivåene (tittel, eget bestå-kriterium, bundne komponenter, status, evidens, historikk). |
| `config/program/baseline.json` | Kjente brudd. Kan bare krympe (§5). Tom i dag. |
| `config/program/.<ID>.lock` | Midlertidig, eksklusiv lås mens en port eller en komponentskjerv skrives (`wx`; foreldet etter 60 s). Ligger utenfor `gates/`, `orl/` og `components/`, så lasteren aldri ser den. Ryddes når registreringen er ferdig, også ved feil; en drept prosess kan etterlate den (overtas da etter 60 s). Står **ikke** i `.gitignore` (delt fil, ikke endret her; se §11): en etterlatt låsfil skal aldri legges i en commit. |
| `packages/contracts/src/program/*` | Skjema (Zod), SQL-lesing, skanner, baseline, porter, lasting, verktøy. **Ikke** eksportert fra `@jarvis/contracts`. |
| `packages/contracts/scripts/program-index.ts` | Kommandolinjen (§3). |
| `ops/acceptance/record-gate-evidence.mjs` | Inngang for porteregistrering (§6), samme mønster som `record-evidence.mjs`. |

Skjemaet (`schema.ts`) er `.strict()`: et ukjent felt er en feil. Eier er alltid en **rolle** (`owner` eller `platform_operator`), aldri et personnavn; dette er et offentlig repo.

## 3. Kommandoer

Kjøres fra repo-roten (`node --experimental-transform-types`, som øvrige skript):

```
node --experimental-transform-types packages/contracts/scripts/program-index.ts report [--json] [--max <n>]
node --experimental-transform-types packages/contracts/scripts/program-index.ts index
node --experimental-transform-types packages/contracts/scripts/program-index.ts fingerprint [<id>...] [--write] [--bump patch|minor|major]
node ops/acceptance/record-gate-evidence.mjs <G01..G17|ORL0..ORL5> <PASS|FAIL|OPEN> --reason "tekst" --by <owner|platform_operator> [--evidence docs/evidence/<fil>.md] [--verified-at <ISO>] [--write]
```

`report` gir exit 1 ved rød dom. `fingerprint` er en tørrkjøring uten `--write` (exit 1 ved avvik). `gate` er en tørrkjøring uten `--write`. Felles valg: `--root <mappe>`.

**Porteregistrering skal gå via `ops/acceptance/record-gate-evidence.mjs`**: den slipper kun `gate` igjennom og kjører uten skall. `--reason` screenes for hemmelighetsformer og kontroll-, bredde-null- og retningstegn
(bidi) med samme `reasonProblemOf` både i inngangen og i `program-index.ts gate` direkte (exit 2; verdien gjengis aldri): begrunnelsen havner i en committet fil i et offentlig repo. `recordGate` fjerner dessuten
retningstegn og usynlige tegn fra begrunnelsen før den lagres. `--by` er en **selvrapportert rolle-etikett**, ikke autentisert (CLI og rapporten sier det).

## 4. Slik legger du til eller endrer en komponent

1. Lag/rediger `config/program/components/<komponent-id>.json` (id på formen `familie.navn`, filnavnet må være `<id>.json`). Bruk en eksisterende skjerv som mal.
2. **Én eier per tabell.** Ny tabell: legg den i `state_store.tables` hos nøyaktig én komponent, og kreve migrasjonsfilen i `state_store.migrations`. En migrasjon som endrer en annen komponents tabell
   må også kvitteres av den komponenten (en kontraktendring uten indeksendring er et funn).
3. **Kontrakt:** `contract.files` er filene hvis innhold definerer kontrakten (for en modul: `src/index.ts`). Etter en endring: `fingerprint <id> --write [--bump minor]`, som oppdaterer
   fingeravtrykk og `changed_at`, og en kontraktendring øker `contract.version`.
4. **Planlagt arbeid** står som `runtime_state: "planned"` uten tabeller/migrasjoner; tabeller som ikke finnes ennå står i `planned_tables`. Pågående pakker føres i `pending_work` uten antatte detaljer.
5. Kjør `report`. Funn er konkrete (regel og emne) og peker på hva som må rettes.

Skannerreglene (`SCAN_RULES`, 35): `plan_unknown`, `plan_active_conflict`, `decision_ref_missing`, `path_missing`, `table_orphan`, `table_multi_owner`, `table_unknown`, `planned_table_exists`,
`planned_table_multi_owner`, `runtime_table_conflict` (også planlagt mot runtime), `migration_duplicate_create`, `dir_uncovered`, `code_path_too_broad`, `service_orphan`, `service_multi_owner`, `service_unknown`,
`migration_unclaimed`, `migration_unknown`, `migration_not_acknowledged` (ALTER, CREATE INDEX, CREATE POLICY, CREATE TRIGGER ... ON og INSERT INTO mot en annen eiers tabell), `migration_dynamic_ddl`,
`contract_file_unclaimed`, `contract_fingerprint_mismatch`, `file_multi_owner`, `event_multi_owner`, `event_name_variant`, `event_consumer_unknown`, `dependency_unknown`, `dependency_unsatisfied`,
`dependency_on_planned`, `dependency_cycle`, `workspace_dependency_undeclared`, `exclusive_name_violation`, `reserved_prefix_violation`, `active_state_in_learning_table`, `evidence_invalid`.
Portregler (`GATE_RULES`, 7): `gate_set_incomplete`, `gate_unknown_component`, `gate_stale`, `gate_evidence_invalid`, `gate_prerequisite_violation`, `gate_weak_evidence`, `gate_bound_untracked_component`.
Lastingen gir `data_invalid`, `stray_file`, `shard_filename_mismatch` (og kaster `compose_invalid` når compose-filen ikke kan leses, se §9). Funn-id er `<regel>:<emne>`.

SQL-lesingen prosesserer setningene i tekstrekkefølge (`DROP TABLE IF EXISTS x; CREATE TABLE x ...` gir x). En migrasjon som lager en indeks, policy eller trigger på, eller setter inn rader i, en tabell en annen
komponent eier må kvitteres av eieren i `state_store.migrations` (som en ALTER). Dynamisk tabell-DDL (`EXECUTE` mot en streng med CREATE/ALTER/DROP TABLE) gir `migration_dynamic_ddl` per fil, bortsett fra RLS-hjelperne
(`EXECUTE format('ALTER TABLE %I ENABLE|FORCE ROW LEVEL SECURITY', t)`, unntatt som eksakt mønster) og ni eksisterende, begrunnede migrasjoner i en frosset allowlist (`frozen-rules.ts`).

## 5. Modus og baseline (rapport først, så håndhevelse)

- `guard.mode` i `manifest.json` er `report` (standard) eller `enforce`. Miljøvariabelen `PROGRAM_INDEX_MODE` kan **bare stramme inn**: `enforce` vinner alltid, `report` kan aldri svekke et
  `enforce`-manifest. En ugyldig verdi (typo, annen casing, blanke) er et brudd (exit 1), aldri en stille `report`.
- **Report:** nye funn skrives ut og feiler ikke. **Enforce:** funn utenfor baselinen feiler bygget.
- **Rød i begge moduser:** ugyldige/løse/feilnavngitte datafiler, ufullstendig portsett, **baseline-vekst** (en oppføring som ikke står i den frosne `BASELINE_ORIGIN` i `src/program/baseline-origin.ts`) og
  **foreldede baseline-oppføringer** (bruddet er rettet, men oppføringen står igjen). Baselinen kan derfor bare krympe, og vekst krever en bevisst endring i to filer med en navngitt beslutning.
- Å slå på håndhevelse: sett `guard.mode` til `enforce` (én verdi), evt. kun lokalt `PROGRAM_INDEX_MODE=enforce`.
- **Minimumsregler (fiks 1, M5):** `MANIFEST_MINIMUMS` i `src/program/frozen-rules.ts` er et frosset gulv for manifestet: de to eksklusive navnene (med mønstrene som tåler entall og flertall), de syv reserverte prefiksene,
  ACTIVE-regelen i læringstabeller og dekningsrotene. `manifestWeakenings` (kjørt av repo-testen) gir en melding for alt som svekker gulvet (regel fjernet eller mønster endret, flere tillatte eiere, et nytt unntak,
  krympet rot); å stramme inn er fritt. `ACTIVE` på en plan krever en `D-nnn` som finnes som rad i `docs/DECISIONS_AND_ASSUMPTIONS.md` (skjemaet nekter et dokument eller en plan-intern id).
  Det ene eksisterende unntaket er `commitments` hos `core.memory` (se §9).
- **Eierskapsgulv (fiks 1, M5/D8):** `program-index-repo.test.ts` har gulv for EIDE tabeller (182), krevde migrasjoner (121), eide compose-tjenester (10) og dekkede kataloger (37) fra første fyll. En eier som fjernes fra en
  skjerv feller testen også i report-modus (ellers ville `table_orphan` bare vært et nytt funn som ikke feiler), mens nye, uføre tabeller fra parallelle pakker ikke gjør det (de øker bare totalen). Øker tallene bevisst, løftes gulvene i samme commit.
- **CI-kobling er en eierhandling** (ingen `.github/`-endring i denne pakken): legg `node --experimental-transform-types packages/contracts/scripts/program-index.ts report` til som steg, og
  `PROGRAM_INDEX_MODE=enforce` når eieren har besluttet håndhevelse. Testene `program-index-*.test.ts` kjører allerede med den vanlige vitest-kjøringen.

## 6. Porter og ORL

- Status: `OPEN`, `PASS`, `FAIL`. **PASS krever en `evidence_ref`:** sti under `docs/evidence/`, sha256 av filen, git-SHA koden stod på, tidspunktet evidensen ble til (`verified_at` og kilden
  `evidence_header`/`flag`/`registration_time`) og et øyeblikksbilde av de bundne komponentenes kontraktfingeravtrykk. Evidensfilen lages med `ops/acceptance/record-evidence.mjs`.
- **Hva en PASS krever av evidensen (fiks 1, M2).** Registreringen leser bare den faste toppteksten (før «## Utdata»): en PASS nektes mot evidens der kommandoen avsluttet med exit ≠ 0 eller ble drept
  (`evidence_exit_not_zero`), uten en entydig `Exit:`-linje (`evidence_exit_unknown`) eller pipet inn med `--stdin`, hvor opptakeren ikke kjørte noe (`evidence_from_stdin`). FAIL og OPEN er uberørt: en feilet
  kjøring ER evidens for FAIL. `--verified-at` kan aldri være senere enn tidspunktet i evidensens topptekst og aldri i fremtiden (`verified_at_after_evidence`/`evidence_in_future`); den kan bare gjøre evidensen eldre.
  En `external: true`-port (16 av 17 porter og 5 av 6 ORL-nivåer) krever en markør for ekstern kilde eller dokumentert eier-bekreftelse i evidensens merknad
  (`record-evidence.mjs --note "ekstern-kilde: NAS-kjøring ..."` eller `--note "eier-bekreftet: ..."`; `external_confirmation_required`).
- **Evidensstyrke og `gate_weak_evidence`.** Skanningen leser toppteksten på nytt og flagger en PASS uten sterk evidens (exit ≠ 0, innlimt, uten tidspunkt eller git-SHA, uren arbeidstre, `verified_at` senere enn
  toppteksten, manglende ekstern-markør, ulesbar fil) som `gate_weak_evidence` (rød i enforce). Rapporten viser `Evidens for PASS: <n> sterk, <m> svak`. En håndskrevet port-fil med en håndskrevet evidensfil gir dermed
  et funn, men **vakten er en sikring mot slurv, ikke mot forfalskning**: en som skriver hele evidensfilen i opptakerens form kommer forbi den, og `verified_at_source` i dataene stoles ikke på ved lesing.
  `--by`/`owner` i historikken er en uautentisert etikett: sporbarheten er git-historikken og denne vakten, ikke en signatur.
- **Foreldelse (staleness):** den effektive statusen er `OPEN` igjen hvis evidensfilen mangler eller har endret hash, en bundet komponents `changed_at` er **senere** enn `verified_at`, dens lagrede fingeravtrykk
  avviker fra øyeblikksbildet, **dens kontraktfiler nå gir et annet fingeravtrykk enn øyeblikksbildet (også uten `fingerprint --write`; en slettet eller ulesbar fil teller som foreldet)**, eller et øyeblikksbilde mangler.
  Skanneren melder `gate_stale` / `gate_evidence_invalid`; tellingene i rapporten bruker den effektive statusen. Staleness er blind for bygde komponenter uten `contract.files`: derfor er en port bundet til en slik
  komponent et funn (`gate_bound_untracked_component`), og de fem gate-bundne uten (`core.identity`, `core.ledgers`, `ev.evolution-gates`, `ev.eval-lab`, `ev.self-model`) har nå kontraktfiler.
- **Registrering:** `record-gate-evidence.mjs ... --write` legger til én `OperationalGateChanged`-nyttelast i `history` (append-only, ubrutt kjede) og setter `status`/`evidence_ref` i den ene filen
  (atomisk skriving). Den nekter blant annet: uendret status, evidens utenfor `docs/evidence/`, en symlenke i noen del av evidensstien (også en symlenket mellomkatalog, enten den peker ut av repoet eller til en annen katalog inni det: R06b), fil over 1 MB, evidens **eldre enn en bundet
  komponents siste kontraktendring**, kontraktfiler som er endret uten oppdatert fingeravtrykk, og ORL-PASS der en forutsetning ikke står som PASS nå. Evidensfilens innhold er ubetrodd: kun den faste toppteksten leses.
- **Samtidige registreringer (fiks 1, M1):** registreringen tar en eksklusiv lås per port (`config/program/.G01.lock`, `wx`) og leser port-filen på nytt rett før rename. En samtidig registrering av samme port nektes
  (`concurrent_registration`: lås tatt, midlertidig fil finnes, eller filen ble endret av en annen), aldri en stille tapt oppdatering. En lås eldre enn 60 s regnes som en avbrutt registrering og kan overtas (med en
  advarsel). `fingerprint --write` har samme lås per komponent. Låsen er beste innsats og ikke en distribuert lås (se §9).
- **Foreldet PASS:** gjenåpne først (`... OPEN --reason "foreldet etter kontraktendring" --write`), ta ny evidens, og registrer `PASS` på nytt: to forståelige overganger i historikken.
- ORL-nivåene er kumulative (`requires_orl`, `requires_gates`). Hendelsen `OperationalGateChanged` er kun en **typekontrakt** (`contract_only`): ingen produsent eller konsument finnes ennå.
- 16 av 17 porter og 5 av 6 ORL-nivåer har `external: true`: de krever NAS-kjøring, pilot eller eier-signoff som ikke kan kodes i repoet. Disse står `OPEN` til evidens finnes.

## 7. Feilkode-registeret (DX0)

- Koder har formen `NAVNEROM.NAVN` i elleve navnerom (`AUTH_TENANT`, `SECRET_IDENTITY`, `MODEL_ROUTING`, `TOOL_CONNECTOR`, `DB_DATA`, `WORKER_INFRA`, `MEMORY_RETRIEVAL_EXPERT`, `LEARNING_EVAL`,
  `VOICE_DEVICE_UI`, `FINANCE_SIDE_EFFECT`, `SECURITY`). Hver kode har eier (en komponent-id i indeksen), alvorlighet, gjentakbarhet og status. En kode endres eller fjernes aldri; den utfases
  (`deprecated` med `replaced_by`).
- `legacy` kobler eksisterende årsaksstrenger (policy-journal, verifisereren, migratoren m.fl.) til kodene. Testen `error-codes.test.ts` har en fastlåst snapshot (stabilitet), en lint (format, duplikater,
  de 59 eksemplene fra planen) og en **driftvakt** som leter etter at hver kartlagt streng fortsatt finnes i kilden; den følger samme modus som resten (report skriver ut, enforce feiler).
- Legge til en kode: legg den til i `error-codes.ts`, kartlegg evt. eksisterende årsaksstrenger, oppdater snapshotet bevisst i samme commit.
- **Gjentakbarhet (fiks 1, M6):** `readback_first` betyr «aldri blind retry: les tilstanden hos leverandøren først». En kode hvis beskrivelse sier at utfallet er `UKJENT` eller må leses tilbake er derfor `readback_first`
  (`TOOL_CONNECTOR.API_SERVER_ERROR` og `WORKER_INFRA.NETWORK_FAILURE` var `retry_with_backoff` og er rettet); en lint-test håndhever det for alle koder. Gjentakbarheten til ALLE koder er festet i en tabell i
  `error-codes.test.ts` (en ny kode må legges dit bevisst), så en endring av f.eks. `AUTH_TENANT.APPROVAL_REPLAYED` fra `never` til retry feller testen i begge moduser.

## 8. Sikkerhet og flater

- **Lesing:** `fs-loader.ts` er den eneste modulen som leser filsystemet (kun vanlige filer, ingen symlenker, 1 MB-tak for JSON og 8 MB for hashede filer, kun repo-relative stier).
- **Skriving:** kun `fingerprint-tool.ts` (komponentskjerver) og `gate-recorder.ts` (port-/nivåfiler): én fil per endring, validert mot skjemaet først, atomisk (midlertidig fil med `wx` + rename), under en eksklusiv lås
  og med en re-lesing rett før rename (`file-lock.ts`). Port-id-en valideres mot `G01-G17`/`ORL0-ORL5` før den brukes i en sti. Evidens og kontraktfiler leses og hashes bare når hele stien er uten symlenker (`realpath` av filen er lik `realpath` av roten pluss den repo-relative stien; selve roten kan ligge bak en symlenke). Repoet har ingen sporede symlenker.
- Ingen nettverk, ingen databasetilgang, ingen hemmeligheter, ingen runtime-flagg. Ingen personnavn eller selskapsnavn i dataene (offentlig repo); eier er en rolle.

## 9. Kjente grenser og DEFERRED

- **Dynamisk SQL.** `EXECUTE` mot en streng med `CREATE/ALTER/DROP TABLE` flagges (`migration_dynamic_ddl`), men selve tabellen/endringen ses ikke. To former: (a) enkeltapostrofstrenger
  (`EXECUTE 'CREATE TABLE x ...'`, `EXECUTE format('ALTER TABLE %I ...', t)`) blankes og er usynlige for den statiske lesingen, så en tabell opprettet slik blir IKKE registrert; (b) dollar-siterte strenger
  (`EXECUTE $q$CREATE TABLE x ...$q$`) leses som kode, så tabellen ses OG flagges. SQL bygd i en variabel og kjørt med `EXECUTE v` ses ikke. RLS-hjelperne (50 setninger i 25 migrasjoner) er unntatt som eksakt
  mønster; ni eksisterende migrasjoner står i allowlisten (`DYNAMIC_DDL_ALLOWLIST`: 078, 086, 090, 102, 117, 128, 135, 137, 142) med begrunnelse. Allowlisten er frosset i kode og testen krever at hver oppføring faktisk har
  dynamisk DDL. Kjent blindsone: `102_governance_provenance.sql` legger kolonner på tabeller hos flere eiere uten at eierne har kvittert.
- **DEFERRED (SQL):** UPDATE/DELETE/TRUNCATE mot en annen eiers tabell teller ikke som endring (kun INSERT, indeks, policy og trigger); funksjonskropper (dollar-sitert) leses som kode, så en INSERT eller CREATE TABLE
  i en funksjon som aldri kjøres teller likevel; `SELECT ... INTO ny_tabell`, `CREATE FOREIGN TABLE` og `CREATE MATERIALIZED VIEW` ses ikke som tabeller (ingen migrasjon i repoet bruker dem til å lage tabeller: `SELECT ... INTO` er der PL/pgSQL-variabeltilordning, og de 182 tabellene stemmer med en ekte Postgres); `RENAME COLUMN`,
  `CREATE DOMAIN` og sammensatte literaler (`'ACT' || 'IVE'`) ses ikke av ACTIVE-vakten; skjemaprefiks ignoreres.
- **DEFERRED (dekning):** `contract_roots` leser `.ts/.mts/.cts/.tsx` rett under roten, ikke undermapper (`packages/contracts/src/program/` er implementasjon, ikke flate kontraktfiler; en rekursiv lesing ville krevd at hele
  modulen ble ført som kontraktfiler). Ikke modellert: eierskap til ruter og flagg, hendelsestyper som ikke er deklarert i en skjerv (28 er deklarert), og `ops/remediation/phantom-cost/02-apply.sql` (to tabeller utenfor
  migrasjonene).
- **Eksklusive navn og reserverte prefikser er navnebaserte** (prefiks, hele navn, entall og flertall), ikke semantiske, og gjelder tabellnavn: kolonnenavn sjekkes ikke (et `*_id`-felt er en referanse til sannhetskilden).
  Tre eksisterende tabeller har ordet «commitment» i navnet: `commitments` (core.memory) er et eksplisitt, eierbundet unntak i manifestet; `comms_meeting_commitments` og `finance_recurring_commitments` matcher ikke
  mønsteret (ikke prefiks). Forholdet til den planlagte forpliktelseskomponenten må avklares med en navngitt beslutning før den bygges (notat på `jx.commitments`).
- **Evidensstyrken er en vakt mot slurv, ikke mot forfalskning** (§6). `by` er en uautentisert etikett.
- **Låsen er beste innsats:** to samtidige overtakere av samme foreldede lås er teoretisk mulig (re-lesingen rett før rename er sikkerhetsnettet, men det finnes et vindu på mikrosekunder), og en ORL-PASS sjekker
  forutsetningene (andre port-filer) uten å låse dem.
- **Compose:** `parseComposeServiceNames` leser vilkårlig innrykk, siterte navn og flow-stil på tjenestekroppen, og kaster `compose_invalid` (DATAFEIL, exit 1) for tab-innrykk, flow-stil på `services:`, inkonsistent innrykk og
  innhold som ikke er nøkler. En compose-fil uten `services:` gir fortsatt ingen tjenester (og dermed `service_unknown` for alt komponenter krever).
- **Report-modus og en fjernet eier:** fjerner noen eieren av en tabell fra en skjerv, gir det `table_orphan`, som er rødt i enforce men ikke i report (report-først: nye funn feiler ikke bygget). Det er bevisst.
- Hemmelighetssjekken av `--reason` er et mønsterfilter (som evidens-opptakeren): en hemmelighet uten kjent form og uten nøkkelord fanges ikke. Les begrunnelsen før den committes.
- Kontraktfingeravtrykk dekker bare filene som er listet i `contract.files`. Endringer andre steder (f.eks. en delt hjelper) fanges ikke.
- Pakker under bygging (S1, T1, MC8a, SEC2, OPS2a) er ført som `planned`/`pending_work` uten antatte detaljer; indeksen oppdateres når de er flettet.

## 10. Verifisering

```
pnpm exec vitest run packages/contracts/test/error-codes.test.ts packages/contracts/test/program-index-*.test.ts ops/acceptance/test/record-gate-evidence.test.mjs ops/acceptance/test/record-evidence.test.mjs
PROGRAM_INDEX_MODE=enforce pnpm exec vitest run packages/contracts/test/program-index-repo.test.ts packages/contracts/test/error-codes.test.ts
node --experimental-transform-types packages/contracts/scripts/program-index.ts report
```

## 11. Eierhandlinger og forslag (ikke utført her)

1. Beslutte når `guard.mode` skal bli `enforce`, og legge `report` inn som CI-steg.
2. Forslag til tillegg i `docs/remediation/ADR-001-dokumenthierarki.md` og en D-tekst: programindeksen som eget, ikke-styrende dokument inntil HF6 §24 er adoptert.
3. Forslag (ikke utført): legg `config/program/` til i selvmodifikasjonens forbudte stier, slik at selvendring ikke kan skrive til indeksen.
4. Avklare de tre «commitment»-tabellene (§9) før den planlagte forpliktelseskomponenten bygges.
5. Forslag (ikke utført, `.gitignore` er en delt fil): legg `config/program/.*.lock` i `.gitignore`, så en låsfil etter en drept registrering aldri kan havne i en commit.
6. Avgjøre om en PASS på en `external`-port skal kreve en signert eierbekreftelse (i dag: en markør i evidensens merknad og en uautentisert `--by`-etikett; sporbarheten er git-historikken og `gate_weak_evidence`, se §6).

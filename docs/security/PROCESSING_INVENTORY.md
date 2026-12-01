# Jarvis – behandlingsoversikt og DPIA-trigger-matrise (UA0-PRIVACY)

**Status: UTKAST (D-420, 2026-10-06). IKKE juridisk gjennomgått og IKKE godkjent av eier.** Dette er den samlede
behandlingsoversikten som UA0-PRIVACY-porten manglet: hvilke data Jarvis lagrer, hvorfor, hvem som kan se dem, hvor lenge,
og hvilken DPIA som dekker dem. Den erstatter ikke de enkelte DPIA-ene (`docs/UA2_KNOWLEDGE_DPIA.md`, `UA3_BUSINESS_DPIA.md`,
`UA7_COMMUNICATIONS_DPIA.md`, `UA8_PERSONAL_TWIN_DPIA.md`, `UA9_VISION_DPIA.md`, `docs/security/DPIA_DRAFT.md`,
`docs/security/DPIA_VOICE.md`), men peker til dem. Behandlerstatus er ærlig: «IKKE VERIFISERT» betyr at region,
databehandleravtale, treningsvilkår og leverandør-retensjon ikke er kontrollert (krever eier/juridisk handling, jf. Q-32) - det er
aldri det samme som «godkjent».

**Vakt:** `modules/core/test/d420-processing-inventory.test.ts` feiler CI hvis (1) en tabell i migrasjonene mangler her, (2) en connector
i `CONNECTOR_REGISTRY` mangler her, (3) en modellleverandør i `capability-registry.ts` mangler her eller en skyleverandør står som verifisert
uten at det er gjort, eller (4) en DPIA-henvisning peker på en fil som ikke finnes. Ny tabell/connector/leverandør uten rad her = rød CI.

## 1. Datakategorier og tabeller

### Identitet, enheter og tilgang

- **Formål:** Hvem eieren er og hvilke enheter/sesjoner som har tilgang
- **Memory space/tenant:** personal/system (alle tabeller tenant-skopet med FORCE RLS unntatt dokumenterte globale: `scheduler_state`, `capabilities`, `evolution_change_ledger`, `self_modification_requests`, `github_rate_limit_state`, `telegram_poll_state`)
- **Datakategori:** Personopplysninger (navn, enhets-ID, offentlige nøkler)
- **Retensjon:** Utløpte/revokerte sesjoner, godkjenninger og påmeldingsbilletter slettes automatisk etter karens (≥ 7 dager, standard 30; migrasjon 073). Resten: så lenge kontoen finnes.
- **Eksterne mottakere:** Ingen (kun eget system)
- **Tabeller:** `action_confirmations`, `approvals`, `device_enrollment_tickets`, `devices`, `finance_kill_switch`, `organizations`, `owner_control_state`, `people`, `person_tenants`, `revoked_device_keys`, `session_grants`, `sessions`, `tenants`

### Samtaler og minne

- **Formål:** Samtalehistorikk, langtidsminne, kunnskapsgrafen og vektorer
- **Memory space/tenant:** personal/business/project/home/shared (health isolert; guest) (alle tabeller tenant-skopet med FORCE RLS unntatt dokumenterte globale: `scheduler_state`, `capabilities`, `evolution_change_ledger`, `self_modification_requests`, `github_rate_limit_state`, `telegram_poll_state`)
- **Datakategori:** Fritekst fra eieren, avledede fakta, embeddings (kan inneholde særlige kategorier)
- **Retensjon:** messages: ingen automatisk sletting ennå (prune-funksjonen i 073 rører ikke samtaler). Minne: bitemporalt (`valid_to`), versjoner beholdes; sletting/eksport via `docs/DATA_ERASURE.md` (erasure-inngang ikke koblet i produksjon, JARVIS-060).
- **Eksterne mottakere:** LLM-leverandører ser utdrag per tur etter sensitivitetsregelen (se behandlere); embeddings lokalt (bge-m3 via Ollama) når konfigurert
- **Tabeller:** `artifacts`, `brief_seen`, `commitments`, `deadlines`, `decisions`, `embeddings`, `entities`, `events`, `memory_episodes`, `memory_item_entities`, `memory_items`, `memory_links`, `memory_profiles`, `memory_sources`, `memory_spaces`, `memory_vectors`, `memory_versions`, `messages`, `relations`, `summaries`

### Kunnskapslag (dokumenter, entitetsgraf, påstandsverifisering)

- **Formål:** Indekserte dokumenter fra tilkoblede kilder (Drive inkl. Docs/Sheets/Slides, Obsidian, filsystem, GitHub, e-postvedlegg, møtetranskripter), en deterministisk entitetsgraf («hvilke dokumenter nevner X», «hva henger sammen med Y») og påstandsverifisering (Q-26: hvilke uavhengige kilder støtter en påstand)
- **Memory space/tenant:** per kilde/space (nøkkelen er (tenant, space, kilde, instans, ekstern id) - samme dokument kan finnes i flere rom, aldri på tvers av dem) (alle tabeller tenant-skopet med FORCE RLS unntatt dokumenterte globale: `scheduler_state`, `capabilities`, `evolution_change_ledger`, `self_modification_requests`, `github_rate_limit_state`, `telegram_poll_state`)
- **Datakategori:** Dokumentinnhold og chunk-embeddings fra eierens egne kilder, med strukturert sensitivitetsmerke (`normal`/`sensitive`/`special`, standard `sensitive`) og tillitsnivå (standard `untrusted`). Møtetranskripter lagres med deltakernavn/referanse, aldri e-postadresser (maskeres ved lesing). Entitetsgrafen lagrer navn på kjente entiteter, domener, repo-navn og prosjektnøkler; e-postadresser lagres KUN som sha256-nøkkel + maskert visning. Påstandsverifisering lagrer påstandsteksten (≤ 1000 tegn), kildehenvisninger og korte utdrag (≤ 500 tegn).
- **Retensjon:** Tombstones ved sletting i kilden; kilder med `retention_days` (transkripter m.fl.) fjernes fysisk etter fristen; ellers så lenge kilden er koblet (UA2-DPIA). Entitets- og lenkeradene følger dokumentet (slettes sammen med det, også ved erasure); påstander og evidens beholdes til eieren sletter dem eller tenant/rom slettes (erasure).
- **Eksterne mottakere:** Kilden (f.eks. Drive) + embedding lokalt. Treff i `knowledge.search` og påstandsstatus i `knowledge.get_claim_status` går til en skymodell KUN når treffet er merket `normal`/`sensitive` og passerer skyskjermen (D-449/D-451); `special` forlater aldri lokal modell. Valgfritt modellassistert entitetsuttrekk er AV som standard og kjører aldri i sky for `special`-dokumenter.
- **Tabeller:** `claim_evidence`, `claim_verifications`, `knowledge_documents`, `knowledge_embeddings`, `knowledge_entities`, `knowledge_links`

### Jobber, verktøy og revisjon

- **Formål:** Bevis på hva Jarvis har gjort, og durable jobbkø
- **Memory space/tenant:** system (alle tabeller tenant-skopet med FORCE RLS unntatt dokumenterte globale: `scheduler_state`, `capabilities`, `evolution_change_ledger`, `self_modification_requests`, `github_rate_limit_state`, `telegram_poll_state`)
- **Datakategori:** Parametere/utfall for verktøykall (hemmeligheter fjernes før lagring), jobbkontrakter og resultater
- **Retensjon:** tool_executions: ferdige rader slettes etter ≥ 30 dager (standard 180; `unverified`/`reserved` slettes aldri automatisk). audit_events/events/memory_versions er append-only og beholdes (oppbevaringspolicy er eierbeslutning). tasks: ingen automatisk sletting. `policy_decisions` (WP-K, migrasjon 108; PÅ kun med `JARVIS_POLICY_AUDIT_SINK=db`, ellers tom): append-only journal over policy-avgjørelser (person/sesjon/verktøy/handling/risikoklasse/avgjørelse/grunnkode + oppgave-/spor-ID - aldri parametre, prompts eller godkjenningsinnhold). Kun FRITEKST (`reason`/grunnkoden) skannes og redigeres for hemmeligheter før lagring; id-er (person/sesjon/verktøy/handling/oppgave/spor/avgjørelse) skannes ALDRI - de kuttes til maks lengde og tegnsett-valideres (utrygge tegn blir `_`), og en tenant-id som ikke består kontrollen skrives ikke. Slettes av `prune_policy_decisions()` etter 90 dager (`JARVIS_POLICY_AUDIT_RETENTION_DAYS`, gulv 30 dager i databasen) - `audit_events` er fortsatt den varige revisjonen. **Erasure dekker IKKE `policy_decisions`** (gjeldsregister i `d395-erasure-coverage.test.ts`, ikke en løsning): tabellen slettes ikke av noen erasure-plan og ikke av en kaskade (FK mot `tenants` uten `ON DELETE CASCADE`), og `person_id` ligger i KLARTEKST (ikke pseudonymisert) til oppbevaringsrydden har fjernet raden (standard 90 dager, konfigurerbart 30-3650; rydden kjører kun når journalen er på, i api-prosessen). Pseudonymisering ved erasure er en åpen eierbeslutning sammen med `audit_events` (JARVIS-030/074).
- **Eksterne mottakere:** Ingen
- **Tabeller:** `audit_events`, `capabilities`, `deployments`, `evolution_change_ledger`, `github_rate_limit_state`, `policy_decisions`, `scheduler_state`, `self_modification_requests`, `tasks`, `telegram_poll_state`, `tool_executions`

### Kostnad og modellbruk

- **Formål:** Run-rate og modellkostnad; vedlikeholdstid per connector (`connector_maintenance_log`, append-only, kun metadata)
- **Memory space/tenant:** system (alle tabeller tenant-skopet med FORCE RLS unntatt dokumenterte globale: `scheduler_state`, `capabilities`, `evolution_change_ledger`, `self_modification_requests`, `github_rate_limit_state`, `telegram_poll_state`)
- **Datakategori:** Antall tokens, tidsbruk, leverandør, kostnad (ikke innhold)
- **Retensjon:** Ingen automatisk sletting ennå (egen indeks i 073; aggregeres til run-rate).
- **Eksterne mottakere:** Ingen
- **Tabeller:** `connector_maintenance_log`, `cost_events`

### Forretning (CRM, support, avtaler, drift)

- **Formål:** Kunder, leads, saker, avtaler og åpne forpliktelser
- **Memory space/tenant:** business (alle tabeller tenant-skopet med FORCE RLS unntatt dokumenterte globale: `scheduler_state`, `capabilities`, `evolution_change_ledger`, `self_modification_requests`, `github_rate_limit_state`, `telegram_poll_state`)
- **Datakategori:** Personopplysninger om kunder/kontakter (UA3-DPIA)
- **Retensjon:** Følger kundeforholdet; sletting via erasure-flyten (ikke koblet i produksjon).
- **Eksterne mottakere:** Gmail/Calendar m.fl. som kilder; ingen sending uten bekreftelse
- **Tabeller:** `business_activities`, `business_change_log`, `business_companies`, `business_contacts`, `business_followups`, `business_leads`, `business_open_loops`, `business_opportunities`, `business_scores`, `contract_events`, `contract_obligations`, `contract_versions`, `contracts`, `conversation_channel_links`, `conversation_identities`, `conversation_identity_merges`, `decision_log`, `goal_key_results`, `goals`, `operations_runbooks`, `operations_task_events`, `operations_tasks`, `operations_vendors`, `product_item_events`, `product_items`, `projects`, `risks`, `scenarios`, `support_ticket_events`, `support_tickets`
- **Merknad (WP-H1, migrasjon 102, JARVIS-087 del 2):** styringsjournalen (`decision_log`, `scenarios`, `risks`, `goals`, `goal_key_results`) får nullbare `prov_*`-kolonner (kanal, sesjons-/jobb-id, opphav `owner_direct`/`model`/`unspecified`, tidspunkt) - kun metadata, aldri innhold, og skrevet kun med `JARVIS_GOVERNANCE_PROVENANCE=on` (AV som standard; eldre rader bakdateres aldri). Kontrollsentrene (Finans, Minne, Agenter) leser disse og øvrige tabeller kun som antall/kategorier/tidsstempler - de lagrer ingenting selv.

### Kommunikasjon: utgående policy, mottakeres avmelding, journal og innkommende hendelser (UA-7, WP-G1, migrasjon 118)

- **Formål:** (a) eierens allowlist over hvilke kontoer Jarvis får sende fra, (b) mottakeres egen avmelding (STOP) så den ikke kan omgås, (c) bevis for hva som faktisk ble forsøkt sendt (journal med innholds-HASH, regelutfall og mottakerbevis - aldri teksten), (d) verifiserte innkommende meldinger som grunnlag for kundeservicevinduer, avmelding og tidslinje
- **Memory space/tenant:** business/personal/project/shared (aldri health/home/guest; `JARVIS_COMMS_MEMORY_SPACE=health` stopper oppstarten); alle tabeller tenant-skopet med FORCE RLS (tenant + RESTRICTIVE memory space), tenant-sammensatte FK-er
- **Datakategori:** Mottakere (telefonnummer, Slack-/Discord-/Meta-id) lagres KUN som pseudonym (SHA-256 med tenant+kanal i saltet) pluss en maskert visning (`+47•••••000`) i avmelding og journal - pseudonymisering er IKKE anonymisering (et telefonnummer kan brute-force-hashes). Innholdet i utgående meldinger lagres ikke (kun hash og lengde). Innkommende hendelser er UBETRODDE data: kun signaturverifiserte, med et begrenset (≤ 2000 tegn), kontrolltegn-renset og hemmelighetsskannet tekstutdrag og en avsender-pseudonym; `trust_level` er låst til `untrusted` av CHECK. Se «UA-7 resterende deler (WP-G1)» i `docs/UA7_COMMUNICATIONS_DPIA.md`
- **Retensjon:** innkommende hendelser 30 dager (`JARVIS_COMMS_INBOUND_RETENTION_DAYS`, 1-365; sveip sletter utløpte rader), utgående journal 400 dager (`JARVIS_COMMS_LOG_RETENTION_DAYS`, 30-1825), avmeldinger og konto-allowlist beholdes til de oppheves/tilbakekalles (en avmelding er et rettighetsvern og slettes ikke av retensjonssveipet). Full tenant-/rom-sletting via erasure-flyten (ikke koblet i produksjon, JARVIS-060) tar alle ni comms-tabellene (konto-allowlist, avmeldinger, journal, innkommende hendelser, første-mottak-kvitteringer, kontaktkonflikter og de tre møtetabellene). Det finnes INGEN innsyns- eller slettevei per MOTTAKER (kun rom-/tenantsletting): én enkelt mottakers avmelding, hendelser og journalrader kan i dag ikke eksporteres eller slettes isolert (egen Q, WP-G1c fiks-runde 1)
- **Eksterne mottakere:** Selve utsendelsen går til leverandøren for kanalen (Slack, Discord, Meta/WhatsApp, Twilio, Telnyx, Microsoft) og videre til mottakeren - hver er en behandler/transport uten verifiserte vilkår (se «2b. Connectors» og `docs/security/PROCESSOR_REGION_MATRIX.md`). Innkommende hendelser kommer fra de samme leverandørene via signerte webhooks. Ingen modellflate har `comms.*`-verktøy (eier-kun), og ingen av disse tabellene sendes automatisk til en modell; oppfølgingen for en ubesvart melding (`business_followups`) har kun en fast tittel med kanal og maskert avsender, aldri meldingsteksten. Avmeldingen er tenant-bred (SHA-256 over tenant + navnerom + identifikator; én rad per kanal og kilde), mottaker-pseudonymene er et USALTET SHA-256 og reversible for norske nummer (ca. 10^7-10^8 kandidater; den maskerte visningen `recipient_hint` gir i tillegg første og siste tre tegn; DEFERRED, se «Kjente begrensninger» i runbook med skisse til dobbeltlesing), mens innholds-hashen i journalen er en HMAC-SHA256 med pepper siden WP-G1c (aktivering `BLOCKED_EXTERNAL`; kun gamle rader fra før 142 har den usaltede SHA-256). Se «UA-7 resterende deler» i DPIA-en
- **Merknad (WP-G1c, migrasjon 141, JARVIS-112 b/c/f):** `comms_inbound_receipts` (første mottak av en opt-in-/opt-out-hendelse: hendelsesnøkkel, en monoton plattformsekvens og databasens tidspunkt - ingen rå mottaker-id og ingen tekst; for WhatsApp er nøkkelen alltid en SHA-256 av meldings-id-en, fordi en `wamid` KAN (UVERIFISERT mot en ekte id) kode avsenderens telefonnummer og derfor aldri lagres rått - samme gjelder `comms_inbound_events.event_key` og `comms_recipient_opt_outs.evidence_ref`; for Slack, Twilio og Telnyx er nøkkelen leverandørens egen hendelses-id; retensjon 1825 d, slettes av sveipet først når fristen er ute) gir STOP/START en deterministisk rekkefølge uavhengig av leverandørens tid. `comms_recipient_opt_outs` får nullbare spor for eierens angre av en feilregistrert STOP (begrunnelse ≤ 200 tegn skrevet av eieren, hvem, sesjon, oppgave) og en registreringssekvens; sletting av avmeldinger er bare mulig i en erasure-transaksjon (trigger).
- **Merknad (WP-G1c, migrasjon 143, JARVIS-112 f1):** `comms_contact_conflicts` lagrer konflikter `contacts_sync` finner (en kontakts identifikatorer eies av en annen kontakt, eller peker på flere identiteter) som FORSLAG eieren godtar eller avviser: kun Googles ugjennomsiktige ressursnavn (`people/c...`), art, et konfliktsett (ressursnavn), teller og tidspunkter, og eierens avgjørelse (person, sesjon, tidspunkt). Aldri telefon, e-post eller navn. Beholdes til erasure (en godtatt konflikt styrer fremtidige synker); databasetriggeren avviser all annen sletting.
- **Tabeller:** `comms_authorized_accounts`, `comms_contact_conflicts`, `comms_inbound_events`, `comms_inbound_receipts`, `comms_outbound_log`, `comms_recipient_opt_outs`

### Møtetranskripsjon: møter, deltakere og foreslåtte forpliktelser (UA-7, WP-G1 P2g, migrasjon 119)

- **Formål:** Gjøre eksisterende møtetranskripter (tekst fra UA-2/Meet/Teams, eller lyd via en tale-adapter) om til (a) en idempotent møteoversikt, (b) deltakere (koblet til identitet kun ved eksakt treff eller eierens bekreftelse), (c) FORESLÅTTE forpliktelser funnet av deterministiske mønstre som blir en åpen oppfølging først når eieren godtar dem. DORMANT (`JARVIS_COMMS_MEETINGS`, AV som standard), NOT VERIFIED
- **Memory space/tenant:** business/personal/project/shared (aldri health/home/guest); tenant-skopet med FORCE RLS (tenant + RESTRICTIVE memory space), tenant-sammensatte FK-er
- **Datakategori:** Selve transkripsjonsteksten lagres IKKE (kun innholds-hash, antall segmenter, tittel, tidspunkt). Deltakernavn (≤ 80 tegn, e-postadresser redigeres bort av parseren) og korte, rensede forpliktelses-utdrag (≤ 300 tegn) er personopplysninger om møtedeltakere. Rettslig grunnlag avgjøres ALDRI av Jarvis (D-122): eieren attesterer eksplisitt per møte (CHECK `legal_basis_attested`) - dette er et revisjonsspor, ikke en juridisk konklusjon, og krever juridisk gjennomgang (UTKAST). Lyd (kun tjenestemetode, ingen filsti-flate): rutingsporten `evaluateSpeechRouting` kreves; ekstern talebehandler er avvist inntil verifiserte databehandlervilkår og betrodd space-autoritet finnes (D-122/Q-32). Se «UA-7 resterende deler (WP-G1)» i `docs/UA7_COMMUNICATIONS_DPIA.md`
- **Retensjon:** `JARVIS_COMMS_MEETING_RETENTION_DAYS` (standard 180, 30-1825; sveip sletter utløpte møter og deres deltakere/forpliktelser via CASCADE). En godtatt forpliktelse blir en `business_followups`-rad som følger oppfølgingens egen retensjon. Full tenant-/rom-sletting via erasure-flyten (ikke koblet i produksjon, JARVIS-060) tar alle tre tabellene
- **Eksterne mottakere:** Ingen for tekstkilder. Lyd: ingen ekstern behandler er tillatt i dag (porten avviser); en lokal talebehandler forlater aldri maskinen. Modellkontekst (B-M4, DELVIS): selve transkriptet og forslagene sendes ikke til en modell, men et GODTATT forslag kopierer et utdrag (≤ 300 tegn, innrammet som ubetrodd sitat) inn i en `business_followups`-rad som brief/chat leser som internt data, og en kontaktsynk (Google Contacts, eierens egen kontaktbok, kun navn/e-post/telefon/organisasjon) skriver visningsnavnet til identiteten i Conversation Graph; ingen av dem har et proveniensfelt (DEFERRED)
- **Tabeller:** `comms_meetings`, `comms_meeting_commitments`, `comms_meeting_participants`

### Produktbruk og churn (kundekonti, WP-D2)

- **Formål:** Deterministisk churn-risiko på KUNDEKONTO-nivå (inaktivitet, fall i bruk, åpne supportsaker, forfalte fakturaer) som forslag/opplysning til eieren - aldri person-profilering og aldri en automatisk handling
- **Memory space/tenant:** business (kun bedrifts-tenant; alle tabeller tenant-skopet med FORCE RLS)
- **Datakategori:** Pseudonyme konto-/bruker-referanser (avsenderen hasher selv), funksjonsnøkkel, tidspunkt og antall. Ingen navn, e-post, telefon, IP eller fritekst - kolonner og CHECK-er (090) forbyr det; `user_ref` leses av ingen regel. Se «Produktbruk og churn» i `docs/UA3_BUSINESS_DPIA.md`
- **Retensjon:** Rå hendelser slettes automatisk etter 400 dager (churn-sveipet; eldre avvises ved innhenting). Vurderinger overskrives ved hver kjøring. «Glem bruker» nuller `user_ref`. Sletting av memory space `business` via erasure-flyten (ikke koblet i produksjon, JARVIS-060)
- **Eksterne mottakere:** Ingen. Hendelsene kommer inn fra eierens egne produkter (signert webhook, CSV/JSONL); ingenting sendes ut
- **Tabeller:** `business_churn_assessments`, `product_usage_accounts`, `product_usage_events`

### Open-loop-kalibrering og svarfrist (WP-D2, 091)

- **Formål:** Confidence på åpne loops fra flere signaler, og en kalibreringsrapport (forutsagt mot utfall) som lar eieren justere terskler; svarfrist for supportsaker utledet fra faktiske kundemeldinger
- **Memory space/tenant:** business (nye kolonner `resolution_outcome`, `confidence_basis`, `closure_history` på `business_open_loops` - ingen ny tabell; samme FORCE RLS)
- **Datakategori:** Ingen persondata i de nye kolonnene - utfallskategori (`acted`/`dismissed`/`condition_cleared`), tall (confidence, justeringer) og tidspunkt. Svarfristen leser eksisterende `support_ticket_events` (hendelsestype og tidspunkt) og lagrer kun en frist på loopen. Se «Confidence-kalibrering og svarfrist» i `docs/UA3_BUSINESS_DPIA.md`
- **Retensjon:** Følger loopen (som dens øvrige felt); `closure_history` er begrenset til de 100 nyeste merkede lukkingene per loop. Sletting via memory space-sletting (erasure-flyten, ikke koblet i produksjon, JARVIS-060)
- **Eksterne mottakere:** Ingen
- **Tabeller:** (ingen nye - `business_open_loops`, `support_ticket_events` er oppført under «Forretning»)

### Vekst og markedsføring

- **Formål:** Kampanjer, attribusjon og samtykke
- **Memory space/tenant:** business (alle tabeller tenant-skopet med FORCE RLS unntatt dokumenterte globale: `scheduler_state`, `capabilities`, `evolution_change_ledger`, `self_modification_requests`, `github_rate_limit_state`, `telegram_poll_state`)
- **Datakategori:** Kampanjedata, UTM/click-id (pseudonym), samtykkevalg
- **Retensjon:** Følger kampanjens levetid; samtykke er egen policy (consent-modulen).
- **Eksterne mottakere:** Annonseplattformer (Google Ads/Meta) kun når credentials er satt
- **Tabeller:** `consent_decisions`, `consent_enforcement_events`, `consent_enforcement_policies`, `marketing_attributions`, `marketing_campaign_action_recommendations`, `marketing_campaign_events`, `marketing_campaign_execution_commands`, `marketing_campaign_observations`, `marketing_campaign_tracking_tags`, `marketing_campaigns`, `marketing_experiments`, `marketing_spend_events`

### Vekst: eksperimentregister og plattform-skrivejournal (WP-D3, D-459)

- **Formål:** Eksperimentregisteret (plan: metrikk/tidsvindu/terskler; varianter; daglige observasjoner; utfall) og Jarvis' egen journal over skrivinger mot annonse-/analyseplattformene (hva ble endret, hvorfor, med hvilket utfall - før/etter-tilstand). Se `docs/UA4_GROWTH_DPIA.md` og `docs/runbooks/WPD3_GROWTH_WRITES.md`.
- **Memory space/tenant:** business (alle tabeller tenant-skopet med FORCE RLS og memory-space-policy; komposittnøkler (tenant_id, id) mot kampanjer/eksperimenter/varianter)
- **Datakategori:** Forretningsdata: aggregerte tall per variant og dag (visninger, klikk, konverteringer, utgift og omsetning i øre) og annonsetekster eieren selv skriver. Ingen sluttbrukeridentifikatorer (ingen klikk-ID-er, cookies, IP-adresser eller enhets-ID-er lagres i disse tabellene). Journalens før-/etter-tilstand er redigerte plattformtilstander (budsjett, status, bud, navn) uten hemmeligheter. Omtaletekst og anmelders navn (Business Profile) lagres ALDRI her eller i gatewayens ledger/audit: skrivekjeden bruker kun omtale-id, stjerner, tidspunkt og en digest av eierens svar. Kampanjetidslinjen bærer kun id-er, statuser og tall. Proveniens på hver rad: person, kilde, `task_id`, `session_id`.
- **Retensjon:** Følger kampanjens/eksperimentets levetid; sletting via memory space-sletting (`modules/erasure/src/plan.ts`, registrert og testet). Utfall har kun SELECT/INSERT for runtime (ingen UPDATE; DELETE kun for erasure). Journalen er en tilstandsmaskin, IKKE append-only: INSERT `requested`, én UPDATE til terminal status; terminale rader og kjernekolonner er uforanderlige (databasetrigger; beskytter mot kodefeil, ikke mot en kompromittert app-rolle), DELETE kun for erasure. Ingen automatisk opprydding ennå (`DEFERRED`: retensjonstid for journalen er en eierbeslutning).
- **Eksterne mottakere:** Ingen fra disse tabellene. Skrivehandlingene som journalen beskriver går til leverandørene (Google Ads, Meta, Google Analytics/Search Console/Business Profile, YouTube, LinkedIn, TikTok) KUN når eieren har satt credentials, mål-liste og flagg (`JARVIS_GROWTH_WRITE_PLATFORMS`); se DPIA-en for behandlerstatus (IKKE VERIFISERT).
- **Tabeller:** `growth_write_journal`, `marketing_experiment_observations`, `marketing_experiment_outcomes`, `marketing_experiment_plans`, `marketing_experiment_variants`

### Økonomi og betaling

- **Formål:** Leverandører, forpliktelser, bank- og kortdata, samt deterministisk avstemming av pengebevegelser (WP-F1, D-462)
- **Memory space/tenant:** business/personal (alle tabeller tenant-skopet med FORCE RLS unntatt dokumenterte globale: `scheduler_state`, `capabilities`, `evolution_change_ledger`, `self_modification_requests`, `github_rate_limit_state`, `telegram_poll_state`)
- **Datakategori:** Finansdata (konto, transaksjoner, kort - særlig sensitivt; kun lokal modell, SECRET_RESTRICTED)
- **Retensjon:** Følger regnskapskrav (ikke avklart som sletteregel); webhook-hendelser: ingen automatisk sletting.
- **Eksterne mottakere:** Stripe, Vipps, Neonomics, Wallester, Fiken - kun etter eierens oppsett
- **Tabeller:** `bank_account_balances`, `bank_accounts`, `bank_consents`, `bank_transactions`, `card_authorizations`, `card_events`, `card_spend_policies`, `card_transactions`, `finance_procurement_items`, `finance_reconciliation_findings`, `finance_reconciliation_runs`, `finance_recurring_commitments`, `finance_spend_records`, `finance_spend_sync_cursors`, `finance_vendor_provider_bindings`, `finance_vendors`, `neonomics_webhook_events`, `payment_intent_events`, `payment_intents`, `provider_cards`, `stripe_refunds`, `stripe_webhook_events`, `vipps_captures`, `vipps_refunds`, `vipps_webhook_events`, `wallester_webhook_events`
- **Avstemming (`finance_reconciliation_findings`, `finance_reconciliation_runs`, migrasjon 100, WP-F1):** datakategori: REDIGERTE observasjoner (beløp, valuta, intensjons-/leverandør-id-er, tilstander, kontrollstatus per sjekk) - aldri kontonummer, KID, kortdata eller rå leverandørnyttelast. Formål: oppdage manglende/ekstra/uoverensstemmende beløp, ukjent utfall og mistenkt dobbeltbetaling mellom intensjon, leverandørutfall og Fiken-bilag (observasjon og varsel, aldri automatisk korreksjon). Retensjon: følger regnskapskravene som resten av økonomitabellene (løste funn og tidligere kjøringer beholdes som revisjonsspor; ingen automatisk sletting). Tilgang: tenant-policy + RESTRICTIVE space-policy med FORCE RLS; leses kun via `finance.get_reconciliation_status` (klasse A, eier-eksklusivt navnerom) og eierens `/finance/actions`. Sletting: registrert i erasure-planen (`modules/erasure/src/plan.ts`) før `payment_intents` (barn-FK før forelder). Leverandør: ingen ekstern prosessor - tabellene ligger i lokal Postgres; Fiken-lesing av bilag (kun med eierens credentials) lagrer ikke rå bilagsinnhold her.
- **Personlig lesing (WP-G2 P2f, `JARVIS_PERSONAL_FINANCE_READ`, AV):** `POST /personal/finance/read` leser KUN `bank_accounts`, `bank_account_balances` og `bank_transactions` i `personal`-rommet i eierens egen tenant og viser et normalisert utvalg (ingen leverandør-id-er, ingen avstemmingsdata); bankens fritekst er ubetrodd data. Ingen ny tabell, ingen skriving, ingen leverandørkall, ingen betaling; rute (ikke verktøy), eier + signert enhetsøkt, aldri til en modell, prompt eller samtale (SECRET_RESTRICTED, Q-64). Se `docs/runbooks/WPG2_PERSONAL.md` §7.

### Hendelser og infrastruktur

- **Formål:** Hendelser, diagnoser og infrastrukturkjøringer
- **Memory space/tenant:** system (alle tabeller tenant-skopet med FORCE RLS unntatt dokumenterte globale: `scheduler_state`, `capabilities`, `evolution_change_ledger`, `self_modification_requests`, `github_rate_limit_state`, `telegram_poll_state`)
- **Datakategori:** Tekniske data (logger, diagnoser); kan inneholde stedsnavn/IP
- **Retensjon:** Følger hendelsen; ingen automatisk sletting ennå. Overgangshistorikken (`incident_transitions`, WP-E1: hvem/når/hvorfor per statusendring, kun sanert kort årsak og pekere) er append-only og forsvinner kun sammen med hendelsen (erasure-kaskade). Produsent-helsen (`incident_producer_runs`) er driftsstatus per tenant uten innhold.
- **Eksterne mottakere:** Sentry/Grafana m.fl. kun hvis koblet; eierens EGEN overvåkingsmonitor via utgående heartbeat-ping (se 2c), kun når en heartbeat-URL er satt
- **Tabeller:** `incident_diagnoses`, `incident_diagnosis_evidence`, `incident_evidence`, `incident_producer_runs`, `incident_repair_tasks`, `incident_transitions`, `incidents`, `infra_executions`, `infra_recovery_actions`

### Situasjonsmotor og kontroll

- **Formål:** Prioriterte situasjoner og pauser. WP-G4 (D-466, UA-10): bak `JARVIS_SITUATION_SIGNALS` (AV) et samlet hendelsesabonnement - abonnementsregister (eierens eksplisitte valg av kilde, hendelsestype og filter), inntaksbuss, signallogg, modellassistert vurdering, tilbakemelding og regeltuning. Kilder: Home Assistant-tilstander (dør/port åpen for lenge, lekkasje, alarm, strøm), kamerahendelser, avvik fra eierens egen helse-baseline og hendelsesregisteret. Se `docs/UA10_SITUATION_ENGINE_DESIGN.md` §11 og `docs/runbooks/WPG4_SITUATION_BRIDGES.md`. WP-G4b (D-484): autonomi-bindingen kan skopes per regel eller kategori (`situation_autonomy_policies.scope_key`, migrasjon 148), bindbarhet til autonom ACT er default-deny per verktøydefinisjon (`autonomy_bindable`), kamerahendelser dedupes i et glidende vindu per (kamera, hendelsestype), og en nøytral morgenoppsummering sendes ved stille-timers slutt for nattlige kamerahendelser som aldri ble varslet
- **Memory space/tenant:** personal/business/home/health (alle tabeller tenant-skopet med FORCE RLS unntatt dokumenterte globale: `scheduler_state`, `capabilities`, `evolution_change_ledger`, `self_modification_requests`, `github_rate_limit_state`, `telegram_poll_state`). Begrensede kilder lagres i sitt eget rom (helse -> `health`, kamera -> `home`)
- **Datakategori:** Avledede situasjoner fra eierens egne data. WP-G4: signalloggen og vurderingene er AVLEDET og MINIMERT fra begrensede data (helse, kamera): kun lukkede kategorier og grove tall (retning, alvorlighet, antall dager, hendelsestype), aldri måleverdier, baselineverdier, bilder, objektetiketter, kamera-id-er i tekst eller fritekst fra kilden - låst av `assertMinimalFacts` (kode), en DB-CHECK på størrelse (2048 B, målt med direkte SQL) og vakttester. Signalloggen og vurderingene bærer personen (abonnementets eier; `person_id`, FK mot `person_tenants`) i tillegg til tenant, rom, kilde og `task_id`/`session_id`. Varselteksten for helse- og bildeutledede hendelser er innholdsfri og NØYTRAL (helse: «Avvik i helsedata fra din egen baseline - åpne Jarvis for detaljer», ikke engang kategorien; kamera: fast tekst). Modellens forklaring (ubetrodd) lagres kun i vurderingstabellen, aldri i situasjonens tekst eller varselet. WP-G4b: `scope_key` og `situations.rule_key` er LUKKEDE, avledede nøkler (regelregisteret og kategorisettet; ingen personopplysninger, ingen fritekst, CHECK i databasen); kameraets episodenøkkel (`vision:<type>:<kamera-id>:<anker-ms>`) bærer kamera-id og hendelsestid (som bøttenøkkelen gjorde før), aldri etikett, bilde eller identitet; morgenoppsummeringen er en KONSTANT tekst uten kamera- eller helseinnhold (ingen tall, tidspunkt, etikett eller kategori), leser kun en telling av holdte kamerasituasjoner (aldri begrunnelse, fakta eller nøkler) og skriver kun ToolGateway-ledgeren (`tool_executions`, idempotensnøkkel med tenant, rom og sluttidspunkt; samme oppbevaring som øvrige verktøykjøringer)
- **Retensjon:** Løste situasjoner beholdes for forklarbarhet, UNNTATT signalsituasjoner (nøkler `home:`/`vision:`/`health:` i domenene home/vision/health): åpne uclaimede løses etter 48 t uten observasjon, og alt eldre enn kildedataenes egen oppbevaring (min av kameraets/helsens oppbevaringspolicy og `JARVIS_SITUATION_LOG_RETENTION_DAYS`, standard 30 dager) slettes med kaskade til logg, vurderinger og tilbakemeldinger (en signalsituasjon overlever aldri kameraets/helsens rådata). Eneste avgrensede unntak: en situasjon som en av eierens beslutninger refererer (`decision_log.related_situation_id`, FK uten kaskade) slettes ikke før beslutningen er borte (eierens historikk; den løses likevel som vanlig). Signalloggen: daglig opprydding (standard 30 dager, `JARVIS_SITUATION_LOG_RETENTION_DAYS` 7-365), også uten aktive abonnementer og i alle rom en kilde kan bo i så lenge hovedbryteren er på (også når enkeltkilder er av); er hovedbryteren AV kjører ingenting (ingen løper), og radene består til den slås på igjen eller eieren sletter dem via erasure. En feilet opprydding er synlig i tikkresultatet og prøves igjen etter en time. Regeltuning følger rommet (Q-20-erasure: memory_space-/tenant-scope tar alle fem tabeller og situasjonene; person-scope tar personens signallogg, vurderinger, tilbakemeldinger og abonnementer i alle rom - regeltuning er rommets konfigurasjon og situasjoner er rommets avledede kø uten person-kolonne, og tas av rom-/tenant-scope). Abonnementer består til eieren fjerner dem
- **Eksterne mottakere:** Ingen for selve tilstanden. Varsler går til eierens egen Telegram-kanal (eksisterende `telegram.notify`; innholdsfri tekst for begrensede domener). Modellassistert vurdering (AV som standard) går kun via `ModelGateway`: begrensede domener (helse, kamera) sendes med `SECRET_RESTRICTED` til en LOKAL modell (ingen sky-fallback; er den lokale modellen nede uteblir vurderingen), svar fra en ikke-lokal leverandør forkastes, og inngangen er kun den lukkede fakta-mengden (regel, domene, prioritet, minimerte fakta). Hjemreglene er deterministiske og sendes aldri til en modell; kun hendelsesregelen (ikke begrenset, kun alvorlighet og status) kan vurderes uten lokal-kravet. Ingen ny leverandør. WP-G4b: morgenoppsummeringen går kun til eierens egen Telegram-kanal (`telegram.notify`) med konstant, innholdsfri tekst; lokal-URL-vakten for modellidentitetene `gemma_local`/`local_llm`/`ollama` (`JARVIS_LOCAL_MODEL_URL_GUARD`, AV som standard) er en sikkerhetskontroll som hindrer at begrensede data sendes til en offentlig vert: en ugyldig/offentlig URL gjør identiteten ikke-lokal, og loggen har kun identitetsnavn og årsakskode, aldri URL
- **Tabeller:** `situation_assessments`, `situation_autonomy_policies`, `situation_domain_pauses`, `situation_feedback`, `situation_notification_policies`, `situation_rule_tuning`, `situation_signal_log`, `situation_subscriptions`, `situations`

### Sted, helse, kontekst og rom

- **Formål:** Personlig digital tvilling (kun fake-kilder i dag). WP-G2 (D-464): bak `JARVIS_PERSONAL_HEALTH_INGEST` (AV) et enhetssignert inntak av en LUKKET liste på ti helsemetrikker fra personens egen iPhone/Watch (appen er `BLOCKED_EXTERNAL`; ingen ekte enhet har sendt noe).
- **Memory space/tenant:** health/home/personal (alle tabeller tenant-skopet med FORCE RLS unntatt dokumenterte globale: `scheduler_state`, `capabilities`, `evolution_change_ledger`, `self_modification_requests`, `github_rate_limit_state`, `telegram_poll_state`)
- **Datakategori:** Lokasjon og helsedata (særlige kategorier; helse alltid isolert og lokal behandling) - UA8-DPIA. Utvidet (migrasjon 128): hvilepuls, HRV (SDNN), oksygenmetning, respirasjonsfrekvens, aktiv energi og treningsminutter i tillegg til puls, skritt, søvn og vekt. Hver prøve bærer en ekstern prøve-id (HealthKits `uuid`, en pseudonym kilde-peker som gir idempotent inntak) og kilde-pekeren `apple_health` + enhet; aldri rå leverandørnyttelast.
- **Retensjon:** Retensjonspolicy-tabellene er fail-closed; ingen produsenter koblet i produksjon. Inntaket er fail-closed uten eier-konfigurert oppbevaringstid, tar ikke inn prøver som allerede er utløpt, og fjerner prøver appen melder slettet i HealthKit.
- **Eksterne mottakere:** Ingen (lokalt). Helsedata er begrenset (SECRET_RESTRICTED): ingen modell, prompt, logg eller verktøy ser dem; revisjonen av et inntak har kun antall og metrikktyper. Transportveien fra telefonen til API-et er eierens egen nettvei - en tredjeparts relé ville vært en databehandler og krever at DPIA-en oppdateres FØR bruk (åpent eierspørsmål).
- **Tabeller:** `context_observations`, `health_metric_observations`, `health_retention_policies`, `location_observations`, `location_retention_policies`, `location_zone_visits`, `location_zones`, `rooms`, `sites`

### Syn og fysisk verden

- **Formål:** Romscope, kameraregister med datapolicy (sone og rutingregel per kamera), strukturerte hendelser fra kamera (bevegelse, dørklokke, åpning, sikkerhetsalarm, gjenstand/person funnet), kortlevde øyeblikksbilder (ETT bilde per hendelse, aldri kontinuerlig video), objekt-/hendelsesvektorer, inventar per rom («hva står hvor nå») og «sist sett» (WP-G3, UA-9). Kilder er Home Assistant (poll av eierens sensorer og `camera_proxy`) og iPhone på forespørsel (kun serverkontrakten; appen er BLOCKED_EXTERNAL)
- **Memory space/tenant:** home/personal (multi-space: eierens egne rom; arbeidsplass- og delte soner lagrer aldri bilder) (alle tabeller tenant-skopet med FORCE RLS unntatt dokumenterte globale: `scheduler_state`, `capabilities`, `evolution_change_ledger`, `self_modification_requests`, `github_rate_limit_state`, `telegram_poll_state`)
- **Datakategori:** Kamerabilder og hendelser fra kamera (UA9-DPIA): BEGRENSET data (strengeste regel). Bildebytes ligger KUN i lokal lagring bak `StorageAdapter` (aldri i databasen, aldri i logg, aldri i sky); databasen har metadata (sha256, størrelse, nøkkel), strukturerte hendelser og et normalisert objektnavn. INGEN biometri (ingen ansiktsgjenkjenning, ingen identitet, ingen demografi) - låst av vakttest
- **Retensjon:** Hendelser: eier-konfigurert vindu per (tenant, space), standard 30 dager. Øyeblikksbilder: eget, kortere vindu (standard 7 dager, aldri lengre enn hendelsene) - slettet av sveip og av erasure via gravsteiner (`vision_snapshot_tombstones`: kun lagringsnøkler, slettes først når bildeobjektet er bekreftet borte). Inventar: utløper (`expires_at`) og forfaller i confidence (halveringstid). Opptaksforespørsler: korte (maks 15 min) og ryddes. Vektorer følger hendelsen (trigger). Q-20-erasure dekker alle tabellene unntatt gravsteinene (arbeidskø uten personopplysninger). Kamera-fjerning (typet bekreftelse) sletter kameraets bilder; kameraets hendelser, inventar og vektorer beholdes til sin egen retensjon (30 dager) eller til erasure. Vinduene settes av eieren via `POST /vision/retention/set` (grant, eier, step-up, revisjonsrad uten innhold; hendelser 1-365 d, bilder 1-90 d; typet bekreftelse ved forkorting) og gjelder rader som skrives etter endringen (utløpet er forankret ved skriving); avledede signalsituasjoner i domenet `vision` ryddes mot `min(JARVIS_SITUATION_LOG_RETENTION_DAYS, hendelsesvinduet)` ved sveipet (G4, kun med `JARVIS_SITUATION_SIGNALS=on`), så en forkorting kan fjerne eksisterende avledede situasjoner (også åpne og sikkerhetsvarsler) - derfor typet bekreftelse
- **Eksterne mottakere:** Ingen. Kamerabilder sendes kun til en LOKAL visjonsmodell (`local_vision`, eierens eget nett); skyvisjon for kamerabilder er forbudt i kode (ruter, utførelseslås, adapter) og test. Home Assistant er en kilde i eierens eget nett (token via hvelv), ikke en mottaker
- **Tabeller:** `vision_cameras`, `vision_capture_requests`, `vision_event_observations`, `vision_inventory_items`, `vision_retention_policies`, `vision_rooms`, `vision_snapshot_tombstones`, `vision_snapshots`

### Personlig tvilling: handlingsjournal for hjem og bil (WP-G2, D-464)

- **Formål:** Jarvis' egen journal over kritiske fysiske handlinger i hjemmet og bilen (lås, alarm, garasjeport, ventil, bryter, scene/skript, klima-modus; bil-handlinger bak `CarAdapter`): hvem ba om hva, hvilket mål, tilstanden før og det readback viste etterpå, utfall (utført / feil sluttilstand / ukjent / avvist). Se `docs/UA8_PERSONAL_TWIN_DPIA.md` og `docs/runbooks/WPG2_PERSONAL.md`.
- **Memory space/tenant:** home/personal (tenant-skopet med FORCE RLS og memory-space-policy; komposittnøkkel mot (person, tenant)-medlemskap)
- **Datakategori:** Handlingshistorikk om hjem/bil: entitets-/kjøretøy-id (eierens egne), enumererte tilstandsord (låst/ulåst, åpen/lukket, armert), tidspunkt, aktør. Ingen alarmkode/PIN, ingen tokens, ingen fritekst fra utstyret (kun normalisert tilstand fra en lukket liste tilstandsord per domene; alt annet er `unknown`). Varslingsstatus per rad (`notified` ja/nei og `notify_error` som en fast kode, aldri feilteksten). Kan indirekte vise når huset/bilen er låst eller tomt: behandles som privat (aldri `public`), og er eier-kun. **WP-G2c (D-483, migrasjon 144):** raden lagrer i tillegg `request_params` (de skjema-validerte parameterne forespørselen hadde: mål-id som et regex-begrenset alias, boolske verdier/enum-modus, forutsetningen `expected_state` som KUN små bokstaver og understrek (HA-tilstandsord, 1-40 tegn) og scene-/skript-markøren som KUN et ISO-tidsstempel eller `null` - skjemaet kan ikke bære fritekst, tall, tegnsetting, alarmkode/PIN eller annen hemmelighet, som hentes fra hvelvet og ikke er en parameter; en forespørsel som ikke består det strenge skjemaet, eller ikke kan lagres som jsonb, lagres uten parametre; mål-id lagres også for et mål som ikke står på eierens liste) og, etter en eier-avstemming av `outcome_unknown` (`POST /personal/actions/reconcile`), `reconcile_attempts`, `reconciled_at`, `reconcile_basis` (en fast kode, aldri utstyrets tekst) og `reconciled_state` (normalisert tilstand fra den lukkede listen). Samme klassifisering som resten av raden: privat, eier-kun, aldri til en modell.
- **Retensjon:** Ingen automatisk opprydding ennå (`DEFERRED`: retensjonstid for journalen er en eierbeslutning). Sletting via memory space-/person-sletting (`modules/erasure/src/plan.ts`, registrert og testet). Journalen er en tilstandsmaskin, IKKE append-only: INSERT `requested`, én UPDATE til terminal status (eller, fra migrasjon 144, til `outcome_unknown` og så én avstemming til `applied`/`failed`); terminale rader og kjernekolonner er uforanderlige (databasetrigger; også proveniens: `task_id`, `session_id`, `trace_id`, `completed_at`, `created_at`, og `request_params`), DELETE kun for erasure.
- **Eksterne mottakere:** Ingen fra tabellen. Handlingene selv går til eierens egen Home Assistant (lokalt nett) og - først når en leverandør er valgt (D-64-port) - bil-API-et; begge KUN med flagg (`JARVIS_PERSONAL_HOME_CRITICAL`/`JARVIS_PERSONAL_CAR`) og mål-liste.
- **Tabeller:** `personal_action_journal`

### Personlig tvilling: familiesirkel, deling og delt innhold (WP-G2, D-464)

- **Formål:** Autoritetslag for «familie/delt rom»: hvem som er medlem av en familiesirkel og med hvilken rolle (eier/voksen/barn/gjest), invitasjoner (kun den inviterte kan akseptere), eksplisitte delinger av EN kategori (lokasjon eller helse-sammendrag) fra ett medlem til ett annet, tidsbegrensede «på vegne av»-delegasjoner, og sirkelens felles lister og kalender. Identitetsmodellen gir ingen per-person-tilgang innen en tenant (Q-15), så sirkelen bor i en egen tenant der kun rommet `shared` finnes; helse og lokasjon er kun synlig for personen selv, og en annen ser det bare gjennom en deling personen selv har gitt (håndhevet av databasen, ikke bare av koden). Se `docs/UA8_PERSONAL_TWIN_DPIA.md` og `docs/runbooks/WPG2_PERSONAL.md`.
- **Memory space/tenant:** shared (kun rommet `shared`, CHECK; tenant-skopet med FORCE RLS og RESTRICTIVE memory-space-policy; komposittnøkler mot (person, tenant)-medlemskap)
- **Datakategori:** Medlemskap og roller, invitasjoner, samtykke-poster (delinger/delegasjoner med utløp og tilbakekall), felles listetekst og kalendertitler (fritekst fra mennesker: ubetrodd data). Delingene lagrer KUN hvem som deler hva med hvem - aldri selve lokasjonen eller helseverdiene: seeren får et avledet, minimalt svar (sonenavn; skritt i dag og søvnminutter siste natt) hentet ved lesing fra personens egen datatenant. WP-G2c (D-483): sonenavnet («nå»-stedet) vises bare når personens SISTE posisjonsobservasjon er høyst 6 timer gammel (ellers `null`/ukjent), og `observed_at` i svaret er tidspunktet personen sist ble sett; koordinatene eksponeres aldri (leseren laster hele posisjonsraden via den eksisterende `getPersonLocation`, men returnerer kun sonenavn og tidsstempel), og ingenting nytt lagres. Barn er mulige medlemmer: verge-/foreldresamtykke er IKKE løst (åpent eierspørsmål). Fjerning/forlating av et medlem tilbakekaller også personens enheter og utestående grants i sirkel-tenanten (eksisterende tabeller `devices`/`session_grants`, ingen ny datakategori).
- **Retensjon:** Ingen automatisk opprydding (`DEFERRED`: eierbeslutning). Utløpte/tilbakekalte delinger og delegasjoner beholdes som bevis på samtykket til sirkelen/personen slettes. Sletting via memory space-/person-/tenant-sletting (`modules/erasure/src/plan.ts`, registrert og testet): sletter en person slettes også delinger, delegasjoner, felles innhold personen har opprettet eller som gjelder personen, og invitasjoner.
- **Eksterne mottakere:** Ingen. Tabellene sendes aldri til en modell; bruken av en deling revideres (`audit_events`, uten innhold).
- **Tabeller:** `family_delegations`, `family_events`, `family_invitations`, `family_list_items`, `family_lists`, `family_members`, `family_shares`

### Personlig tvilling: Apple Kalender/Påminnelser/Kontakter (WP-G2 P2e, D-464; ingen ny tabell)

- **Formål:** Eierens egne kalender-, påminnelses- og kontaktdata hos iCloud, lest og endret via standardprotokollene CalDAV/CardDAV som eier-kun RUTER (`/personal/dav/*`, `JARVIS_PERSONAL_APPLE_DAV`, AV). Jarvis eier ingen kopi og ingen kanonisk modell her: iCloud er kilde og sluk (D-64). Se `docs/UA8_PERSONAL_TWIN_DPIA.md` og `docs/runbooks/WPG2_PERSONAL.md` §6.
- **Memory space/tenant:** ingen lagring (ingen tabell); mutasjonene revideres i `audit_events` (tenant-skopet) med samling, UID og utfall.
- **Datakategori:** Personlige kalender-/kontaktdata (titler, tider, steder, notater, navn, e-post, telefon); fritekst fra mennesker og tredjeparter er ubetrodd data. Innholdet leveres kun til eieren (verifisert eier-grant for lesing; hver mutasjon krever i tillegg en enhetssignert økt) - aldri til en modell, prompt, logg eller verktøy - og revisjonen har aldri innhold.
- **Retensjon:** Ingen kopi hos Jarvis; retensjonen styres av eierens iCloud-konto.
- **Eksterne mottakere:** iCloud (Apple) er en ekstern databehandler når flagget er på og eieren har lagt inn et app-spesifikt passord (D-108): innhold sendes til Apple ved opprettelse/endring, og endring/sletting av en hendelse MED deltakere kan få iCloud til å sende e-post til deltakerne (iTIP, uverifisert; krever eierens eksplisitte flagg). Vilkår (region, DPA, trening, retensjon) er IKKE VERIFISERT; `docs/security/PROCESSOR_REGION_MATRIX.md` og DPIA-en utvides FØR live bruk. Connectoren er IKKE i `CONNECTOR_REGISTRY` (ruter, ikke verktøy).
- **Tabeller:** ingen

### Sletting og personvern

- **Formål:** Sporing av slettekrav
- **Memory space/tenant:** system (alle tabeller tenant-skopet med FORCE RLS unntatt dokumenterte globale: `scheduler_state`, `capabilities`, `evolution_change_ledger`, `self_modification_requests`, `github_rate_limit_state`, `telegram_poll_state`)
- **Datakategori:** Fingeravtrykk (hash) av slettede poster for å hindre gjeninnføring
- **Retensjon:** Beholdes (bevis på at sletting skjedde).
- **Eksterne mottakere:** Ingen
- **Tabeller:** `erasure_fingerprints`, `erasure_requests`

### Migrasjonsregister (systemmetadata, WP-H2)

- **Formål:** Hvilke databasemigrasjoner som er anvendt (filnavn, sjekksum, tidspunkt). Migratoren (`modules/core/src/db/migrator.ts`) oppretter tabellen selv - den står ikke i en migrasjonsfil, så D-420-vakten (som leser `CREATE TABLE` i migrasjonene) fanger den ikke. Personvern-senteret (WP-H2) sammenligner derfor mot de LEVENDE tabellene og fant dette hullet.
- **Memory space/tenant:** system (global; ingen tenant-skopet innhold)
- **Datakategori:** Tekniske systemdata (migrasjonsnavn, sjekksum, tidspunkt) - ingen personopplysninger
- **Retensjon:** Beholdes så lenge databasen finnes (migrasjonshistorikken er beviset på hvilket skjema som kjører)
- **Eksterne mottakere:** Ingen
- **Tabeller:** `schema_migrations`

## 2. Eksterne behandlere av innhold

### 2a. Modellleverandører (LLM) - erstatter `TBD`-raden i `PROCESSOR_REGION_MATRIX.md`
Sensitivitetsregelen (`isSensitivityEligible`, D-79/D-81): `SECRET_RESTRICTED` (helse, finans, hemmeligheter) går **kun** til lokale leverandører;
`PRIVATE`/`BUSINESS_CONFIDENTIAL` går aldri til gratis/delt sky. Standard chat prefererer lokal modell (Gemma/Ollama).

| Leverandør (`provider`) | Lokalitet | Region | DPA | Trener på data? | Retensjon hos leverandør | Status |
|---|---|---|---|---|---|---|
| `gemma_local` (Ollama på eierens PC) | lokal | eierens eget nett | ikke relevant | nei | ingen | I BRUK; tillatt for alle spaces inkl. health |
| `local_llm` (OpenAI-kompatibel lokal server) | lokal | eierens eget nett | ikke relevant | nei | ingen | tilgjengelig; alle spaces |
| `local_vision` (OpenAI-kompatibel LOKAL visjonsmodell, kun kamerabilder; WP-G3) | lokal | eierens eget nett | ikke relevant | nei | ingen | AV som standard (`JARVIS_VISION_CLASSIFIER`); tar KUN imot `restricted` kamerabilder fra UA-9; kamerabilder går aldri til sky (utførelseslås i `ModelGateway`); IKKE live-verifisert |
| `ollama` (lokal) | lokal | eierens eget nett | ikke relevant | nei | ingen | tilgjengelig; alle spaces |
| `scripted` (test) | lokal | - | - | - | - | kun test |
| `anthropic` | sky | **IKKE VERIFISERT** | **IKKE VERIFISERT** | **IKKE VERIFISERT** | **IKKE VERIFISERT** | NAVNGITT, IKKE VERIFISERT; aldri `SECRET_RESTRICTED` |
| `openai` | sky | **IKKE VERIFISERT** (LLM; STT/TTS er egen rad i matrisen) | **IKKE VERIFISERT** | **IKKE VERIFISERT** | **IKKE VERIFISERT** | NAVNGITT, IKKE VERIFISERT; aldri `SECRET_RESTRICTED` |
| `gemini` | sky | **IKKE VERIFISERT** | **IKKE VERIFISERT** | **IKKE VERIFISERT** | **IKKE VERIFISERT** | NAVNGITT, IKKE VERIFISERT; aldri `SECRET_RESTRICTED` |
| `gemma_hosted` (gratis-tier) | sky | **IKKE VERIFISERT** | **IKKE VERIFISERT** | **IKKE VERIFISERT** | **IKKE VERIFISERT** | kun `PUBLIC_OR_LOW_SENSITIVITY`; aldri `SECRET_RESTRICTED` |
| `kimi` | sky | **IKKE VERIFISERT** | **IKKE VERIFISERT** | **IKKE VERIFISERT** | **IKKE VERIFISERT** | NAVNGITT, IKKE VERIFISERT; aldri `SECRET_RESTRICTED` |
| `hermes` | sky | **IKKE VERIFISERT** | **IKKE VERIFISERT** | **IKKE VERIFISERT** | **IKKE VERIFISERT** | NAVNGITT, IKKE VERIFISERT; aldri `SECRET_RESTRICTED` |

Embeddings: lokalt (`bge-m3` via Ollama, `JARVIS_EMBEDDING_PROVIDER=ollama`); ellers hash-fallback uten semantikk. Ingen sky-embeddings.
Tale (STT/TTS) og Telegram: egne rader i `docs/security/PROCESSOR_REGION_MATRIX.md` (OpenAI STT/TTS er verifisert av eier 2026-09-22; Deepgram, ElevenLabs og Telegram er IKKE VERIFISERT).

### 2b. Connectors (`CONNECTOR_REGISTRY`)
Eierens egne kontoer hos hver leverandør; data forlater huset først når eieren har satt credential og en handling kalles. Vilkårene (region, DPA,
trening, retensjon) er **IKKE VERIFISERT** for alle skyleverandører under, med mindre annet er oppgitt. `backlog` = ikke i bruk.

| Connector (`id`) | Navn | Kategori | Behandler |
|---|---|---|---|
| `github` | GitHub | tool_gateway | ekstern leverandør (eierens konto); IKKE VERIFISERT |
| `google_calendar` | Google Calendar | tool_gateway | ekstern leverandør (eierens konto); IKKE VERIFISERT |
| `gmail` | Gmail | tool_gateway | ekstern leverandør (eierens konto); IKKE VERIFISERT |
| `google_drive` | Google Drive/Docs | tool_gateway | ekstern leverandør (eierens konto); IKKE VERIFISERT |
| `telegram` | Telegram | tool_gateway | ekstern leverandør (eierens konto); IKKE VERIFISERT |
| `vercel` | Vercel | tool_gateway | ekstern leverandør (eierens konto); IKKE VERIFISERT |
| `cloudflare` | Cloudflare | tool_gateway | ekstern leverandør (eierens konto; DNS/WAF/sone-innstillinger/cache - Jarvis sender kun infrastrukturkonfigurasjon og API-token, aldri samtale-/minneinnhold; egen rad i `PROCESSOR_REGION_MATRIX.md`); IKKE VERIFISERT |
| `anthropic` | Anthropic API | model_provider | se 2a; IKKE VERIFISERT |
| `openai` | OpenAI API | model_provider | se 2a; IKKE VERIFISERT |
| `gemini` | Gemini API | model_provider | se 2a; IKKE VERIFISERT |
| `fiken` | Fiken | finance | ekstern finansleverandør (SECRET_RESTRICTED: kun lokal modell ser data); IKKE VERIFISERT |
| `stripe` | Stripe | finance | ekstern finansleverandør (SECRET_RESTRICTED: kun lokal modell ser data); IKKE VERIFISERT |
| `vipps` | Vipps | finance | ekstern finansleverandør (SECRET_RESTRICTED: kun lokal modell ser data); IKKE VERIFISERT |
| `neonomics` | Neonomics | finance | ekstern finansleverandør (SECRET_RESTRICTED: kun lokal modell ser data); IKKE VERIFISERT |
| `wallester` | Wallester | finance | ekstern finansleverandør (SECRET_RESTRICTED: kun lokal modell ser data); IKKE VERIFISERT |
| `notion` | Notion | tool_gateway | ekstern leverandør (eierens konto); IKKE VERIFISERT |
| `onedrive` | OneDrive | tool_gateway | ekstern leverandør (eierens konto); IKKE VERIFISERT |
| `dropbox` | Dropbox | tool_gateway | ekstern leverandør (eierens konto); IKKE VERIFISERT |
| `google_sheets` | Google Sheets | tool_gateway | ekstern leverandør (eierens konto); IKKE VERIFISERT |
| `microsoft_outlook` | Microsoft Outlook | tool_gateway | ekstern leverandør (eierens konto); IKKE VERIFISERT |
| `brave_search` | Brave Search | tool_gateway | ekstern leverandør (eierens konto); IKKE VERIFISERT |
| `tavily` | Tavily | tool_gateway | ekstern leverandør (eierens konto); IKKE VERIFISERT |
| `exa` | Exa | tool_gateway | ekstern leverandør (eierens konto); IKKE VERIFISERT |
| `playwright` | Playwright (lokal nettleserautomasjon, kun read-only) | tool_gateway | lokalt (kun read-only nettleserautomasjon i egen container) |
| `telnyx` | Telnyx | tool_gateway | ekstern leverandør (eierens konto); IKKE VERIFISERT |
| `twilio` | Twilio | tool_gateway | ekstern leverandør (eierens konto); IKKE VERIFISERT |
| `whatsapp` | WhatsApp | tool_gateway | ekstern leverandør (eierens konto); IKKE VERIFISERT |
| `slack` | Slack | tool_gateway | ekstern leverandør (eierens konto); IKKE VERIFISERT |
| `discord` | Discord | tool_gateway | ekstern leverandør (eierens konto); IKKE VERIFISERT |
| `higgsfield` | Higgsfield | tool_gateway | ekstern leverandør (eierens konto); IKKE VERIFISERT |
| `todoist` | Todoist | tool_gateway | ekstern leverandør (eierens konto); IKKE VERIFISERT |
| `trello` | Trello | tool_gateway | ekstern leverandør (eierens konto); IKKE VERIFISERT |
| `jira` | Jira | tool_gateway | eierens egen instans eller leverandørsky (URL settes av eier); IKKE VERIFISERT |
| `linear` | Linear | tool_gateway | ekstern leverandør (eierens konto); IKKE VERIFISERT |
| `hubspot` | HubSpot | tool_gateway | ekstern leverandør (eierens konto); IKKE VERIFISERT |
| `pipedrive` | Pipedrive | tool_gateway | eierens egen instans eller leverandørsky (URL settes av eier); IKKE VERIFISERT |
| `runway` | Runway | tool_gateway | ekstern leverandør (eierens konto); IKKE VERIFISERT |
| `kling` | Kling | tool_gateway | ekstern leverandør (eierens konto); IKKE VERIFISERT |
| `google_veo` | Google Veo | tool_gateway | ekstern leverandør (eierens konto); IKKE VERIFISERT |
| `openai_images` | OpenAI Images | tool_gateway | ekstern leverandør (eierens konto); IKKE VERIFISERT |
| `spotify` | Spotify | tool_gateway | ekstern leverandør (eierens konto); IKKE VERIFISERT |
| `apple_music` | Apple Music | backlog | IKKE I BRUK (backlog) |
| `n8n` | n8n | tool_gateway | eierens egen instans eller leverandørsky (URL settes av eier); IKKE VERIFISERT |
| `zapier` | Zapier (MCP) | tool_gateway | ekstern leverandør (eierens konto); IKKE VERIFISERT |
| `make` | Make | tool_gateway | eierens egen instans eller leverandørsky (URL settes av eier); IKKE VERIFISERT |
| `apple_shortcuts` | Apple Shortcuts | backlog | IKKE I BRUK (backlog) |
| `home_assistant` | Home Assistant | tool_gateway | eierens egen Home Assistant (lokalt nett) |
| `homekit` | HomeKit | backlog | IKKE I BRUK (backlog) |
| `folio` | Folio | backlog | IKKE I BRUK (backlog) |
| `google_maps` | Google Maps | tool_gateway | ekstern leverandør (eierens konto); IKKE VERIFISERT |
| `google_places` | Google Places | tool_gateway | ekstern leverandør (eierens konto); IKKE VERIFISERT |
| `google_routes` | Google Routes | tool_gateway | ekstern leverandør (eierens konto); IKKE VERIFISERT |
| `sentry` | Sentry | tool_gateway | ekstern leverandør (eierens konto); IKKE VERIFISERT |
| `grafana` | Grafana | tool_gateway | eierens egen instans eller leverandørsky (URL settes av eier); IKKE VERIFISERT |
| `prometheus` | Prometheus | tool_gateway | eierens egen instans eller leverandørsky (URL settes av eier); IKKE VERIFISERT |
| `apns` | Apple Push Notification service | backlog | IKKE I BRUK (backlog) |
| `ios_shortcuts` | iOS Shortcuts | backlog | IKKE I BRUK (backlog) |
| `apple_watch` | Apple Watch | backlog | IKKE I BRUK (backlog) |

### 2c. Utgående overvåkingsping (heartbeat / dead man's switch; WP-C2 og WP-OPS2a K3; ført 2026-12-01)
Tre valgfrie, utgående ping fra Jarvis til en monitor eieren selv velger. Alle er AV uten URL (ingen timer, ingen utgående kall, ingen loggrad). Ingen leverandør er bygget inn (ingen kjerneavhengighet, D-64: ren transport).

| Sti (miljøvariabel) | Prosess | Sendes når | Standardintervall |
|---|---|---|---|
| `JARVIS_UPTIME_HEARTBEAT_URL` | api | databasen svarer og `/health` gir 200 (aldri et «feiler»-ping: stillhet = alarm) | 60 s (10-3600) |
| `JARVIS_BACKUP_HEARTBEAT_URL` (+ `_START_URL`, `_FAIL_URL`) | backup-skriptet på verten (`ops/backup`) | ved start, suksess og feil av en planlagt backup (`<URL>/start`, `<URL>`, `<URL>/fail`) | per backup |
| `JARVIS_WATCHDOG_HEARTBEAT_URL` | worker | vakthundens siste FULLFØRTE tikk er yngre enn maks(3 x `JARVIS_WATCHDOG_INTERVAL_MS`, 2 min) OG `SELECT 1` svarer innen 3 s (aldri et «feiler»-ping: stillhet = alarm) | 60 s (10-3600) |

- **Innhold som sendes:** én HTTP `GET` uten kropp, uten cookies og uten autorisasjonshoder, med en fast `User-Agent` (API: `jarvis-api-uptime/1`, vakthund: `jarvis-watchdog-heartbeat/1`). Redirect følges aldri og svarkroppen leses aldri. Ingen personopplysninger, tenant-data, hendelses- eller jobbtekst, kostnader eller hemmeligheter i sti, kropp eller header; kun status.
- **Hva mottakeren likevel kan se:** NAS-ens offentlige IP-adresse (kilde), tidspunkt og frekvens (at Jarvis kjører, og når den blir stille), `User-Agent`, og selve URL-en. URL-en er en kapabilitet (nøkkelen står ofte i stien): den behandles som en hemmelighet, ligger kun i `.env`, og logges aldri (kun opprinnelsen `https://vert`).
- **Mottaker:** eierens eget valg av monitor. Region, databehandleravtale og retensjon hos monitoren er `IKKE VERIFISERT` og føres i `PROCESSOR_REGION_MATRIX.md` når eieren har valgt leverandør (ny rad «Ekstern overvåkingsmonitor (dead man's switch)», status `IKKE VALGT`). Ingen sensitive spaces er involvert.
- **Lagring hos Jarvis:** ingen (ingen tabell, kolonne eller migrasjon). Pinghistorikk hos monitoren følger monitorens egen retensjon.
- **Nettverk:** kun utgående HTTPS (port 443) mot monitorens vert; worker-containeren må kunne nå monitoren. Vakthund-pinget avviser ved oppstart `https` mot loopback, privat, link-local eller uspesifisert adresse og `localhost` (et vertsnavn som via DNS peker til en privat adresse fanges ikke).
- **DPIA-trigger (§3):** ingen treffes (ingen særlige kategorier, ingen innhold, ingen automatisert beslutning); ingen DPIA-endring nødvendig.
- **Vakt:** `d420-processing-inventory` dekker IKKE monitor-mottakere (kun tabeller, `CONNECTOR_REGISTRY`, modellleverandører og DPIA-lenker); WP-C2-pingene var heller ikke ført før denne seksjonen. Et valgfritt tillegg til vakten (hver `JARVIS_*_HEARTBEAT_URL` i `infra/local/service-env.mjs` må ha en rad her) er Q-89 pkt 6.

## 3. DPIA-trigger-matrise
En ny funksjon/kilde som treffer minst én trigger MÅ ha (eller oppdatere) tilhørende DPIA FØR den får data i produksjon (fase-/porten gjelder).

| Trigger | Eksempel | Krever | DPIA-dokument | Status |
|---|---|---|---|---|
| Særlige kategorier (helse) | Apple Health, helsemålinger | DPIA + isolert `health`-space + lokal behandling | `docs/UA8_PERSONAL_TWIN_DPIA.md`, `docs/security/DPIA_DRAFT.md` | UTKAST, ikke godkjent; ingen produsenter koblet |
| Lokasjon | soner, besøk, kjøretøy | DPIA + retensjonspolicy (fail-closed) | `docs/UA8_PERSONAL_TWIN_DPIA.md` | UTKAST; kun fake-kilder |
| Kamera/bilder/syn | HA-kamera, dørklokke | DPIA + rom-scope + retensjon | `docs/UA9_VISION_DPIA.md` | UTKAST; ingen produsenter |
| Stemme/lydopptak | STT/TTS, rå lyd | DPIA + ingen rå-lyd-lagring som standard | `docs/security/DPIA_VOICE.md` | UTKAST; rå-lyd-dump av som standard (JARVIS-080 åpen) |
| Kundedata/CRM | kontakter, leads, saker | DPIA + sletteflyt | `docs/UA3_BUSINESS_DPIA.md` | UTKAST; ingen business-tenant på NAS |
| Annonse-/analysesporing og attribusjon (produksjonssporing) | klikk-ID-er (gclid/fbclid), UTM, GA4, Search Console, annonseskriving | DPIA + samtykke-/cookie-dokumentasjon + databehandleravtaler + dataminimering FØR produksjonssporing | `docs/UA4_GROWTH_DPIA.md` | UTKAST; skriving og sporing er AV (`JARVIS_GROWTH_WRITE_PLATFORMS` tom); samtykkekontroller (JARVIS-084) er ikke bygget |
| Kommunikasjon på tvers av kanaler | e-post, Telegram, identitetsoppløsning | DPIA + reversibel identitetsoppløsning | `docs/UA7_COMMUNICATIONS_DPIA.md` | UTKAST |
| Kunnskapskilder (dokumenter, e-postvedlegg) | Drive, Obsidian, GitHub | DPIA + tombstones/sletting | `docs/UA2_KNOWLEDGE_DPIA.md` | UTKAST; én kilde i produksjon |
| Ny ekstern behandler uten verifiserte vilkår | ny LLM/STT/connector | rad i denne filen + `PROCESSOR_REGION_MATRIX.md`; ingen sensitive spaces før VERIFISERT | `docs/security/PROCESSOR_REGION_MATRIX.md` | løpende |
| Finansdata | bank, kort, betaling | `SECRET_RESTRICTED` (kun lokal modell) + klasse D-kjede | `docs/security/DPIA_DRAFT.md` | UTKAST; D-kjede ikke ferdig (D-375) |
| Automatiserte beslutninger med rettsvirkning/betydelig effekt | autonom utsendelse, betaling | menneske i løkka (bekreftelse), klasse D-pipeline | `docs/security/DPIA_DRAFT.md` | håndhevet i kode; DPIA ikke godkjent |
| Deling på tvers av memory spaces | personal -> business | eksplisitt policy + juridisk/privacy-port (ingen cross-space-læring som standard) | `docs/security/TENANT_MODEL.md` | policy i kode; ikke gjennomgått |

## 4. Åpne punkter (ikke løst av dette dokumentet)
1. Eier/jurist må gjennomgå og godkjenne DPIA-ene og vilkårene for skyleverandørene (Q-32) - ingen av dem er flippet til VERIFISERT.
2. Erasure-inngangen (`ErasureService`) er ikke koblet i produksjon (JARVIS-060); sletting på tvers av alle tabeller er ikke bevist.
3. `messages`, `tasks`, `cost_events` og webhook-tabeller har ingen automatisk sletting ennå (kun indeks/oppbevaringsgrunnlag).
4. Dokumentet er skrevet ut fra kode og eksisterende DPIA-er; det er ikke kontrollert mot faktisk drift på NAS.


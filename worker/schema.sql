-- Usage log (Cloudflare D1, database florvia-usage). One row per event or AI call; nothing personal:
-- ids are hashes (device = hash of the install id, garden = hash derived by the app from the garden key).
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  day TEXT NOT NULL,            -- UTC YYYY-MM-DD
  src TEXT NOT NULL,            -- prod (the web app and the iPhone app) | old | dev | none (from the Origin header)
  kind TEXT NOT NULL,           -- event | ai
  name TEXT NOT NULL,           -- app_open, plant_add_ai… | care, care_hit, calendar, place, error, limit…
  device TEXT NOT NULL DEFAULT '',
  garden TEXT NOT NULL DEFAULT '',
  ms INTEGER NOT NULL DEFAULT 0,
  tin INTEGER NOT NULL DEFAULT 0,   -- model input tokens of an AI call
  tout INTEGER NOT NULL DEFAULT 0   -- model output tokens (incl. thinking)
);
CREATE INDEX IF NOT EXISTS idx_events_day ON events(day);
CREATE INDEX IF NOT EXISTS idx_events_device ON events(device);
CREATE INDEX IF NOT EXISTS idx_events_garden ON events(garden);
-- Ids (device or garden hashes) Noza marked as their own: their rows are reported apart from real use.
CREATE TABLE IF NOT EXISTS internal (id TEXT PRIMARY KEY, ts INTEGER NOT NULL);
-- Names Noza gave to people (person id = garden hash, or device hash when not synced).
CREATE TABLE IF NOT EXISTS labels (id TEXT PRIMARY KEY, label TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
-- Calls to Claude per day (UTC), for its cap CLAUDE_DAILY_LIMIT (and «chat:» + day, for CHAT_DAILY_LIMIT). The Worker creates this table by itself.
CREATE TABLE IF NOT EXISTS claude_calls (day TEXT PRIMARY KEY, n INTEGER NOT NULL);

-- Comments sent from the app (Ajustes → Enviar comentario) and technical errors reported by the app.
CREATE TABLE IF NOT EXISTS feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL, day TEXT NOT NULL, src TEXT NOT NULL,
  type TEXT NOT NULL,             -- idea | bug | other
  text TEXT NOT NULL, contact TEXT NOT NULL DEFAULT '', tech TEXT NOT NULL DEFAULT '',
  device TEXT NOT NULL DEFAULT '', garden TEXT NOT NULL DEFAULT '', ip TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'new'   -- new | read | done
);
CREATE INDEX IF NOT EXISTS idx_feedback_status ON feedback(status);
CREATE TABLE IF NOT EXISTS errors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL, day TEXT NOT NULL, src TEXT NOT NULL,
  version TEXT NOT NULL DEFAULT '', msg TEXT NOT NULL, at TEXT NOT NULL DEFAULT '',
  device TEXT NOT NULL DEFAULT '', garden TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_errors_day ON errors(day);

-- Plans (phase 1 of the paywall). `garden` is the garden hash derived from the garden key (X-Key); plan = premium | lifetime.
-- The free trial is not stored: it is 30 days from the later of a person's first event and meta.paywall_start (computed from events).
CREATE TABLE IF NOT EXISTS entitlements (
  garden TEXT PRIMARY KEY, plan TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'manual',
  since INTEGER NOT NULL, until INTEGER, note TEXT NOT NULL DEFAULT ''
);
-- Purchases Noza has already been told about (worker/src/purchase.js), so each one is told once. The Worker creates this table by itself.
CREATE TABLE IF NOT EXISTS purchase_alerts (id TEXT PRIMARY KEY, ts INTEGER NOT NULL);
-- Who tapped «Quiero Premium» (interest test before payments exist).
CREATE TABLE IF NOT EXISTS premium_intent (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, day TEXT NOT NULL, src TEXT NOT NULL,
  choice TEXT NOT NULL,            -- monthly | yearly | lifetime
  contact TEXT NOT NULL DEFAULT '', device TEXT NOT NULL DEFAULT '', garden TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_intent_day ON premium_intent(day);

-- Migration already applied on 2026-10-05 (run once; not idempotent):
--   ALTER TABLE events ADD COLUMN tin INTEGER NOT NULL DEFAULT 0;   -- model input tokens of an AI call
--   ALTER TABLE events ADD COLUMN tout INTEGER NOT NULL DEFAULT 0;  -- model output tokens (incl. thinking)
-- Launch date of the paywall (YYYY-MM-DD): INSERT OR REPLACE INTO meta(k,v) VALUES('paywall_start','2026-10-19');

-- Handy view for reading people in the D1 console: one row per person (synced garden, or a device that isn't synced).
CREATE VIEW IF NOT EXISTS people AS
WITH dg AS (SELECT device, MAX(garden) AS garden FROM events WHERE garden <> '' AND device <> '' GROUP BY device),
ev AS (
  SELECT e.*, CASE WHEN e.garden <> '' THEN e.garden WHEN dg.garden IS NOT NULL THEN dg.garden WHEN e.device <> '' THEN e.device ELSE 'anon' END AS person
  FROM events e LEFT JOIN dg ON dg.device = e.device
)
SELECT person, CASE WHEN length(person) = 16 THEN 'jardin' WHEN person = 'anon' THEN 'anon' ELSE 'movil' END AS kind,
  MIN(day) AS first_seen, MAX(day) AS last_seen, COUNT(DISTINCT day) AS active_days,
  SUM(kind = 'event' AND name = 'app_open') AS opens,
  SUM(kind = 'ai' AND name NOT LIKE '%!_hit' ESCAPE '!' AND name NOT IN ('error', 'limit', 'not_plant')) AS ai_calls,
  SUM(tin) AS tokens_in, SUM(tout) AS tokens_out,
  GROUP_CONCAT(DISTINCT src) AS origins,
  (SELECT label FROM labels WHERE id = person) AS label,
  EXISTS (SELECT 1 FROM internal i WHERE i.id = person) AS internal
FROM ev GROUP BY person;

-- First-touch source of each device (?ref=<page> on the app link from the blog): visit → app → plant added.
CREATE TABLE IF NOT EXISTS referrals (
  device TEXT PRIMARY KEY, ref TEXT NOT NULL, day TEXT NOT NULL, src TEXT NOT NULL DEFAULT ''
);

-- Web visits (landing + blog), see «Web visits» in worker.js. Counts only: one visitor per day and page.
-- pv_seen / pv_seen_day hold a one-way daily hash for 2 days (to count each visitor once) and are then deleted.
-- kind: person | search (Googlebot, Bingbot…) | ai (GPTBot, ClaudeBot…) | preview (WhatsApp, Slack…) | bot (other robots).
-- src: direct | google | search | social | ai | other | internal.
CREATE TABLE IF NOT EXISTS pv_seen (day TEXT NOT NULL, h TEXT NOT NULL, path TEXT NOT NULL, PRIMARY KEY (day, h, path));
CREATE TABLE IF NOT EXISTS pv_seen_day (day TEXT NOT NULL, h TEXT NOT NULL, PRIMARY KEY (day, h));
CREATE TABLE IF NOT EXISTS pv_page (day TEXT NOT NULL, path TEXT NOT NULL, src TEXT NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, path, src, kind));
CREATE TABLE IF NOT EXISTS pv_site (day TEXT NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, kind));
-- People per UTC hour (first visit of the day of each person), for the 24-hour chart in «Uso de la app». Only counts; exists since 2026-10-06.
CREATE TABLE IF NOT EXISTS pv_hour (day TEXT NOT NULL, hr INTEGER NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, hr));

-- What people ask for, anonymous: only counts per day, kind and normalised name (a plant, a symptom, a preference). No device, no garden.
-- kind: care (ficha al añadir), explore, identify (species recognised from a photo), added (plant added to the garden), diagnose (plant), symptom,
-- place («¿Dónde está mejor?», plant), suggest_pref and suggest_pick («Qué planto aquí»). internal = 1 when it came from a device marked as Noza's.
CREATE TABLE IF NOT EXISTS topics (day TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL, src TEXT NOT NULL, internal INTEGER NOT NULL DEFAULT 0, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, kind, key, src, internal));

-- NO LONGER USED (Dec 2026): the codes were removed from the app and the Worker. The tables stay because of the access already given.
-- Friends-and-family access: codes Noza creates (invites) and who used them (invite_uses, with the email they gave).
-- A use grants an entitlement (source = 'invite', note = 'invite:CODE'); revoking a code removes those entitlements.
CREATE TABLE IF NOT EXISTS invites (
  code TEXT PRIMARY KEY, label TEXT NOT NULL DEFAULT '', max_uses INTEGER NOT NULL DEFAULT 1, uses INTEGER NOT NULL DEFAULT 0,
  access_days INTEGER,            -- NULL = Premium until revoked
  expires INTEGER,                -- the code stops working after this time (ms), NULL = never
  active INTEGER NOT NULL DEFAULT 1, created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS invite_uses (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, code TEXT NOT NULL, email TEXT NOT NULL,
  who TEXT NOT NULL,              -- garden hash or device hash the plan was given to
  revoked INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_invite_uses_code ON invite_uses(code);

-- Ratings and saved cases of the AI («¿Te sirvió?»): one row per rating, with what was asked and what the AI answered (input/output as JSON).
-- The photo (if any) lives in KV («case-photo:ID»). Created on first use by the Worker too (ensureCases). Kept 180 days.
CREATE TABLE IF NOT EXISTS ai_cases (id TEXT PRIMARY KEY, ts INTEGER NOT NULL, day TEXT NOT NULL, src TEXT NOT NULL, kind TEXT NOT NULL, rating INTEGER NOT NULL, reasons TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '', provider TEXT NOT NULL DEFAULT '', version TEXT NOT NULL DEFAULT '', device TEXT NOT NULL DEFAULT '', garden TEXT NOT NULL DEFAULT '', internal INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'new', admin_note TEXT NOT NULL DEFAULT '', input TEXT NOT NULL DEFAULT '{}', output TEXT NOT NULL DEFAULT '{}', has_photo INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS idx_cases_day ON ai_cases(day);
CREATE INDEX IF NOT EXISTS idx_cases_device ON ai_cases(device);

-- Care sheets of the AI, in two pieces (see PARENT_FIELDS in worker.js): the PARENT is what is true of a species wherever it grows, the CHILD what depends
-- on the climate of a cell (~100 km). `species` is the accepted name (genus + epithet, lowercase). A locked parent is never replaced and never expires;
-- status: generada | con_referencia (written with the reference data of content/referencia) | bloqueada. `provenance` lists the sources of a reference sheet.
-- species_alias maps what people type (per cell) to the species. The Worker creates the tables on first use too (ensureSpecies).
CREATE TABLE IF NOT EXISTS species_parent (species TEXT PRIMARY KEY, data TEXT NOT NULL, grounded TEXT NOT NULL DEFAULT '', locked INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'generada', provenance TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS species_child (species TEXT NOT NULL, cell TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (species, cell));
CREATE TABLE IF NOT EXISTS species_alias (name TEXT NOT NULL, cell TEXT NOT NULL, species TEXT NOT NULL, ts INTEGER NOT NULL, PRIMARY KEY (name, cell));
CREATE INDEX IF NOT EXISTS idx_species_alias_species ON species_alias(species);
-- Fichas retiradas por quejas (👎 o «Malo»): el padre y sus zonas tal como estaban, para revisarlas o recuperarlas (tools/ficha-admin.mjs).
CREATE TABLE IF NOT EXISTS species_retired (id INTEGER PRIMARY KEY AUTOINCREMENT, species TEXT NOT NULL, ts INTEGER NOT NULL, why TEXT NOT NULL, by TEXT NOT NULL, case_id TEXT NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '', parent TEXT NOT NULL, children TEXT NOT NULL DEFAULT '[]');
CREATE INDEX IF NOT EXISTS idx_species_retired_species ON species_retired(species, ts);
-- Purchases of the iPhone app, as Apple signed them (src/apple.js, which also creates the table). id = Apple's original transaction id.
CREATE TABLE IF NOT EXISTS apple_purchases (
  id TEXT PRIMARY KEY, garden TEXT NOT NULL, product TEXT NOT NULL, bought INTEGER NOT NULL, expires INTEGER NOT NULL DEFAULT 0, grace INTEGER NOT NULL DEFAULT 0,
  revoked INTEGER NOT NULL DEFAULT 0, renews INTEGER NOT NULL DEFAULT 1, sandbox INTEGER NOT NULL DEFAULT 0, signed INTEGER NOT NULL, renew_signed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_apple_garden ON apple_purchases(garden);
-- The person's email (src/email.js, which also creates the tables). emails: which garden each address opens. email_codes: the code just sent (as a hash,
-- 10 minutes). email_sends: what was sent, to apply the limits (hashes only, 2 days). garden_moves: a garden joined to another, for Polar's notices.
CREATE TABLE IF NOT EXISTS emails (email TEXT PRIMARY KEY, garden TEXT NOT NULL, key TEXT NOT NULL, created INTEGER NOT NULL, seen INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_emails_garden ON emails(garden);
CREATE TABLE IF NOT EXISTS email_codes (email TEXT PRIMARY KEY, code TEXT NOT NULL, token TEXT NOT NULL, expires INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS email_sends (id TEXT PRIMARY KEY, ts INTEGER NOT NULL, day TEXT NOT NULL, who TEXT NOT NULL, ip TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_email_sends_day ON email_sends(day);
CREATE TABLE IF NOT EXISTS garden_moves (old TEXT PRIMARY KEY, new TEXT NOT NULL, ts INTEGER NOT NULL);
-- Wrong access codes per connection (hash) and hour, so the code can't be guessed (guardCode in worker.js, which also creates the table). Kept 1 day.
CREATE TABLE IF NOT EXISTS code_tries (id TEXT NOT NULL, hour TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (id, hour));
-- Chat messages used per person (src/chat.js, which also creates the table). id = garden or device hash; period = YYYY-MM, or «trial». Only the
-- count: the conversation is never stored.
CREATE TABLE IF NOT EXISTS chat_use (id TEXT NOT NULL, period TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (id, period));
-- A single current version per garden. Split large floor plans below D1's row limit.
CREATE TABLE IF NOT EXISTS terraces (
  garden TEXT NOT NULL,
  part INTEGER NOT NULL,
  revision TEXT NOT NULL,
  content TEXT NOT NULL,
  PRIMARY KEY (garden, part)
);
-- Every attempt with an AI model and how it ended (src/panel.js, which also creates the table): "ok" or the reason (denied, credit, cap…).
-- Nothing about who asked. Kept 90 days.
CREATE TABLE IF NOT EXISTS ai_tries (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, day TEXT NOT NULL, model TEXT NOT NULL, result TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_ai_tries_day ON ai_tries(day);
-- Country and approximate city of each new person's connection the first time they open Florvia, estimated by Cloudflare (src/places.js, which also
-- creates the table). One row per phone or browser, never updated; no IP address. Since January 2027. Kept 400 days.
CREATE TABLE IF NOT EXISTS person_places (device TEXT PRIMARY KEY, country TEXT NOT NULL, city TEXT NOT NULL DEFAULT '', day TEXT NOT NULL);

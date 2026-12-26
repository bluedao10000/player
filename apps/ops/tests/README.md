# Ops verification

Choose evidence for the behavior being changed. Keep the real database, access,
lease, release and delivery contracts; adding one test per helper is not a goal.

Run from `apps/ops` after `npm ci`:

| Command | Boundary and use |
| --- | --- |
| `npm test` | Deterministic module contracts, including real temporary PostgreSQL for persistence and concurrency. |
| `npm run test:browser` | Production Next UI + temporary PostgreSQL. Demo providers supply deterministic image/text output. Model outage and newsroom interactions also include browser fixtures. |
| `npm run test:journey` | Ops browser → real Ops server → real Go content/reader APIs → real reader BFF and PostgreSQL. Runs both separate HTTP content services and embedded content mode. |

Before either browser command, run `npm run build`. Before `test:journey`, also
run `npm run build:reader-api --workspace @anime/web` from the repository root.
The journey requires Go, Node 24, and a usable Chromium (`CHROMIUM_PATH` can
select it). `embedded-postgres` supplies a disposable local PostgreSQL cluster.
No production database, model credentials, real email delivery or deployment
is used. The subprocess environment is constructed explicitly from local test
configuration.

## Publication journey

The acceptance sequence covers discovery in shadow mode, deduplicated review
tasks, an authenticated operator following a task link, editing a draft,
private preview, explicit publication, stale-edit recovery, correction and
withdrawal. A valid publish request without authentication must return 401 and
leave both the task and the public feed unchanged. Withdrawal must restore the
previous published episode. Runtime page errors fail the journey.

Only the external schedule, recipient-directory and mail providers are local
fixtures. H5 is verified through actual BFF HTML and iOS through its data
endpoint; this does **not** establish H5 browser rendering, native iOS behavior,
model output quality, Cloudflare deployment or production service health.

## Evidence

Each invocation replaces its own ignored artifact directory:

- `.local/journeys/ops-handoff-http/`
- `.local/journeys/ops-handoff-embedded/`

`report.json` records the actual status, completed acceptance checks and test
boundary. `services.log` records bounded service output with test credentials
redacted. Successful browser runs include `published.png` and `withdrawn.png`;
browser failures attempt `failure.png`. Once a browser starts, `trace.zip`
records its interactions. Setup failures still produce the report and logs;
they cannot produce a browser trace. Traces contain synthetic local data and
ephemeral local credentials, so keep CI artifacts private to the project and
short-lived.

A nonzero exit remains a failure. Missing tooling, startup failures, missing
assertions or unavailable services must be fixed or reported; do not turn them
into skips or replace the core services with mocks to make the run green.

Local services have a 30-second readiness deadline. Probes and API requests
check the first HTTP response without following redirects. On Linux/macOS,
cleanup checks both process-group exit and closure of the parent's pipes, waiting
up to five seconds after TERM and two seconds after KILL. The runner regression
suite covers failed startup, redirects and descendants with shared or independent pipes;
it needs only Node and runs with `node --test scripts/journey-service.test.mjs`.

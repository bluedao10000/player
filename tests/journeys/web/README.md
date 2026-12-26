# Built reader browser contracts

Run from the repository root after `npm ci`:

```sh
FOLIO_SITE_DOMAIN=example.org VITE_IMAGE_PUBLIC_ORIGIN=https://img.example.org VITE_MEDIA_PUBLIC_ORIGIN=https://media.example.org npm run build:web
CHROME_BIN=/path/to/chromium node --test tests/journeys/web/reader.test.mjs
```

The suite loads `apps/web/dist/site` into mobile Chromium. It exercises the shipped
React bundle, router and forms against an explicit, disposable HTTP API fixture.
The fixture rejects unknown requests and blocks external requests in the browser.
No live account, production service or paid model is used.

| Scenario | Reader outcome |
| --- | --- |
| WEB-01 | Homepage → episode detail or direct character chat; browsing alone records no watched progress. |
| WEB-02 | Temporary API failure leaves progress untouched; the visible retry reaches the same chat. |
| WEB-03 | An outdated recommendation offers the same episode with the new revision before confirmation. |
| WEB-04 | A 503 before commit keeps the draft. The retry uses the same session, valid UUIDv4 and original message. |
| WEB-05 | The fixture commits a turn before a gateway 504. Replaying the same request displays one answer and keeps one stored turn. |

These are **browser contracts**, not full E2E coverage. They do not prove real API,
database, model quality, delivery configuration, image delivery or authentication
correctness. Keep the existing reader API / PostgreSQL browser drills and published
episode workflows for those boundaries. The broader existing CN and international
browser suites remain available for their domain-specific scenarios.

Each run has its own `.local/test-results/web-journeys/<run-id>/report.json`, with
the actual status of all five scenarios. Setup and cleanup errors fail the run;
missing browsers or built bundles never become skipped successes. Failure screenshots,
Playwright traces and fixture request evidence belong to the same run directory.
Override the parent directory with `FOLIO_TEST_ARTIFACT_DIR` for CI. Compare the
report `runId` and timestamps when reviewing evidence from several local runs.

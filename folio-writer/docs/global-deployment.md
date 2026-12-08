# Global deployment

Provision a separate database, web origin, assets origin, session namespace, service credentials and monitoring. Route public H5 only to Global services. Preserve the domestic production configuration and prior migrations. Disable domestic authentication, callback and native purchase routes in the planned Global profile.

Configuration decisions include SITE_URL, DEFAULT_LOCALE, SUPPORTED_LOCALES, WALLET_CHAIN_ID, WALLET_RPC_URL, WALLETCONNECT_PROJECT_ID, TREASURY_ADDRESS, PAYMENT_TOKEN_ADDRESS, PAYMENT_TOKEN_DECIMALS, PAYMENT_CONFIRMATIONS, PAYMENT_ORDER_TTL, EMAIL_PROVIDER and EMAIL_PROVIDER_API_KEY. Keep private RPC and email credentials server-side.


Run migrations on empty and upgraded staging databases before deploying. Verify public routes and metadata without cookies, check session boundaries, confirm event watcher lag and rehearse reconciliation and restore. Keep payment disabled until testnet acceptance and legal review.

**Decision Required** — confirm Global operating entity, target markets, approved images. Validate regional payment rules, sanctions obligations, privacy, consumer protection and accessibility before commercial release.

## Public catalog staging

Set `FOLIO_GLOBAL_PUBLIC_ONLY=true` and `SITE_URL` to the HTTPS origin of the staging host. Run the existing reader-api service with `KNOWLEDGE_API_URL` pointed at the Global content API. Set `GLOBAL_IMAGE_ORIGIN` to the approved image delivery origin serving the published image IDs. Route the staging host directly to the reader-api through a TLS ingress that exposes only this service. The existing domestic gateway can still handle domestic redirects and must not be used as the isolation boundary. Verify a root redirect to /en/, English HTML and /en/sitemap.xml. The public-only reader process does not expose auth, domestic callbacks or native APIs. A rollout without `SITE_URL` leaves English production routes disabled.


Enable email with `FOLIO_GLOBAL_READER=true` in both Go API and reader-api after provisioning the separate Global reader database. The web listener requires `FOLIO_GLOBAL_PUBLIC_ONLY=true` and HTTPS `SITE_URL` for the Global session cookie. The Go service exposes only the Global reader endpoints and omits domestic reader payment callbacks in this profile. Keep Gin private behind the Global reader-api. Before opening registration, configure ingress throttling for account POST requests, verify independent reader credentials, and rehearse email delivery with `EMAIL_PROVIDER=mailpit` or the approved provider. Use `EMAIL_PROVIDER=resend`, `EMAIL_PROVIDER_API_KEY` and `AUTH_EMAIL_FROM` in the Go service environment for Resend.

## Base Sepolia payment pilot

Apply 086 through 089 through the existing migration runner before enabling the Global profile. Enable `GLOBAL_TEST_PAYMENT_ENABLED=true` on the two services, with `WALLET_CHAIN_ID=84532` and an authorized testnet `TREASURY_ADDRESS`. Configure `GLOBAL_TEST_PLUS_USD_MINOR`, `PAYMENT_ORDER_TTL` and `PAYMENT_CONFIRMATIONS` on Go. Set `WALLET_RPC_URL` and optional `WALLET_RPC_FALLBACK_URL` in the protected Go service environment file. Keep the provider URL out of the web process. Set `GLOBAL_TEST_PLUS_CREDITS` only when the pilot should issue Plus test entitlements and credits. Their amounts are captured at quote creation. No pricing or credit amount is supplied by default.

The pilot accepts a transaction hash submitted by the signed-in reader. The account page restores recent orders and accepts manual hash submission after an interrupted wallet return. Watcher leases are stored in PostgreSQL. The watcher validates the direct transfer and inserts test entitlements and credits in the receipt-state transaction if configured. Route the pilot through a rate-limited staging ingress. Fund only an authorized test wallet with test ETH and test USDC. Never reuse the pilot database as a production payment source.

### Local acceptance commands

- `npm run check -w @anime/web` verifies localized public pages, identity forms and the browser-bound SIWE challenge.
- `npm run build:reader-api -w @anime/web && node apps/web/test/global-payment-browser.mjs` exercises the mobile checkout with a local catalog fixture and simulated injected wallet. Set `CHROMIUM_EXECUTABLE` when using a system Chromium.
- `go -C apps/api test ./internal/router ./internal/service/payment` checks the Global profile, identity, RPC evidence and persisted order behavior. Set `KNOWLEDGE_TEST_DATABASE_URL` to a disposable PostgreSQL instance to enable migration-backed integration tests.

In the account page, **Upgrade to Plus** opens the pilot checkout. The shown offer comes from the authenticated test payment API. After choosing a payer wallet, the reader sees the actual order quote and confirms the transfer in the wallet. The checkout checks pending receipt status automatically and offers manual status refresh and hash recovery.

Set `GLOBAL_CONTENT_API_URL` when the public catalog is served by a separate content service. Account, identity, payment and membership use the existing reader API configuration. For offline acceptance the repository's published-response snapshots can populate a separate content database. Import only the public content schema and locally available licensed art into the preview.

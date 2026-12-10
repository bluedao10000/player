# Folio Global architecture

Audit baseline is `storybyway/player@2f882b9`. The tracked tree has no AGENTS.md. The reader H5, API, Agent, workbench, sync, shared contracts, migration registry and gateway have distinct deployment roles.

| Area | Current implementation | Global boundary |
| --- | --- | --- |
| Public H5 | TanStack Start in development. Production Nginx serves a Vite SPA and proxies public requests to the Node reader API for crawlable HTML. Existing titles, navigation and SEO are Chinese. | Serve English public routes against the same published read models. Give the Global deployment its own origin and sitemap. |
| Reader identity | Gin reader handlers use email codes, WeChat, native Apple and hashed sessions. Resend and local Mailpit already exist. | Reuse UUID and session patterns within a separate Global database. Disable domestic routes at the gateway and service. |
| Membership | Alipay membership orders, StoreKit purchases, reader plan periods and credit usage exist alongside a separate historical billing ledger. Prices in the reader plan use CNY fen. | Isolate China providers and historical rows. New Global orders feed independent entitlements and ledger entries via a single transaction. |
| Time and formatting | Reader quota SQL includes an Asia/Shanghai day boundary. Workbench has China-specific operational presentation. Supplier reconciliation uses UTC. | Set quota semantics explicitly, keep financial timestamps in UTC and localize presentation separately. |
| Content and Agent | Go owns published editions and reader data. Sync imports and publishes approved content. Pi Durable owns execution checkpoints and usage receipts. | Reuse stable work, character, chapter, scene and passage references. Keep AI runtime and publication ownership. Review human-facing prompt language independently. |
| Delivery | Gateway and image helpers use configured or placeholder origins, including domestic account redirects. CI builds static web assets, tests Go with PostgreSQL and runs gateway smoke checks. | Create a Global host, credentials, image delivery and database. Verify both SSR and the production ingress path. |

The migration ledger includes the historical baseline through 065 and incremental migrations through 085, including growth, exploration, story branches, reader credits, StoreKit subscriptions and companion packs. Preserve applied migrations. Review downstream production scripts and iOS routes whenever changing shared reader queries.

The highest-risk dependencies are portable identity, transfer-to-order association, finality, concurrent credit consumption, and translation rights. Import only approved content and assets across markets. Exclude reader and payment data from content export.

## Market-specific dependencies

| Dependency | Existing location | Global treatment |
| --- | --- | --- |
| Chinese presentation and source language | `apps/web/src/site.ts`, `lib/document.local.tsx`, reader pages and `features/seo/` | The Global public renderer owns English UI and metadata. Text obtained from an unlocalized publication is marked as source text. |
| WeChat QR, app identity and login callback | `../../folio-player/apps/api/internal/handler/reader/wechat.go`, `../../folio-player/apps/web/src/features/reader/proxy.server.ts`, `deploy/gateway/nginx/routes.conf` | Keep the existing routes on the domestic deployment. The opt-in Global profile registers its own endpoints and the staging ingress serves the Global Node listener directly. |
| Alipay and StoreKit | `apps/api/internal/handler/billing/`, `../../folio-player/apps/web/src/features/reader/membership.tsx`, `../../folio-player/apps/web/src/routes/api.billing.alipay.notify.ts` | Global endpoints have no domestic checkout or receipt route. Historic orders and callbacks retain existing behavior in the domestic profile. |
| CNY plans and regional day boundaries | Migration 039 in `database/migrations/init.sql`, `apps/api/internal/repository/queries/reader/quota.queries` | Keep audit data and billing unchanged. Test offers snapshot integer USD minor units separately from six-decimal USDC units. Choose Global reader quota boundaries before attaching AI usage. |
| Email | `apps/api/internal/service/reader/mail.go` | Reuse Resend behind a provider interface or Mailpit in staging. Approve sender domain and provider before opening registration. |
| Image and account origins | `apps/web/src/lib/images.ts`, `deploy/gateway/nginx/routes.conf` | Resolve only existing published image IDs through `GLOBAL_IMAGE_ORIGIN`. Global staging must not inherit domestic account-host redirects. |
| Native application bridges | `apps/web/src/features/reader/ios-*.server.ts`, `apps/ios/`, `deploy/compose.ios-sandbox.yaml` | Keep native bridges in the existing service profile. Use App Promotion for approved external destinations. |

## Data and deployment checkpoints

- The baseline migrations establish canonical knowledge, stable published slugs and the read-side projection. They also retain historical reader identities, sessions, WeChat and Apple links, Alipay orders, StoreKit purchases and reader billing history. Keep these rows on their original deployment.
- Incremental migrations 066–074 cover workbench, growth and reader exploration. Migrations 075–083 add story assertions, browser exploration status and sessions, branch receipts, durable exploration state and reader credit use. Migrations 084–085 add store subscription state and published companion packs. They remain compatible with an empty Global reader database and a separately imported content projection.
- Global migrations 086–089 add wallets and sign-in proofs, test payment quotes and observations, test entitlements and credits, and wallet audit events. Use the version ledger to validate the schema before running readers or watchers.
- PostgreSQL is the authority for reader identity, order snapshots, receipt observations and committed test grants. The RPC provider supplies chain evidence. The browser stores an order pointer for convenience, while payment history and recovery are scoped to the authenticated reader on the server.
- The Go API, reader-api, workbench and sync remain separate entry points. Keep the existing Pi runtime and content pipeline as sources of public knowledge. Publication of approved English translations and localized AI output needs its own data and acceptance checks.

# Global reader deployment

The `folio-global-reader` project owns the overseas H5, Reader API and Cloudflare Worker. Knowledge production and market releases belong to `folio-knowledge`. Deploy using a separate reader database, session namespace, assets origin and provider credentials. Preserve the existing Guangzhou relay and its transaction ledger until account, order and entitlement continuity is verified against a restored copy.

## Full-site Worker and translations

- Build H5 and the Worker from the same commit using `npm ci` and `npm run build:worker`. Deploy the Worker and its matching `ASSETS` bundle together.
- For a full-site environment use `FOLIO_WORKER_FULL_SITE=true` and `FOLIO_WORKER_WECHAT=false`. Clear the Worker flags `FOLIO_GLOBAL_PUBLIC_ONLY` and `FOLIO_GLOBAL_READER` in that environment. Configure independent HTTPS `SITE_URL`, `KNOWLEDGE_API_URL`, `GLOBAL_IMAGE_ORIGIN`, and optionally `GLOBAL_CONTENT_API_URL`. The origin Reader API uses its own `FOLIO_GLOBAL_READER` setting.
- Enable the four locale routes using `FOLIO_LOCALE_ROUTING=true`. Set `FOLIO_TRANSLATION_OVERLAY=true` and bind `TRANSLATIONS_KV` to the environment's approved translation namespace. `tools/translations.mjs` prepares and validates content; `tools/translation-editorial.mjs` supports review. A missing or unusable translation falls back to source content. Verify all four prefixes, locale links, SEO metadata and one translated work, character and chapter per language.
- Enable the overseas companion with `FOLIO_GLOBAL_EXPLORATION=true` in the Global API and verify streamed responses through the Worker. Check the conversation language, quote provenance, spoiler scope and relaying to the current upstream. Route creative scenes to a dedicated Global Agent lane if enabled.

## Featured work and weekly schedule

- To match a domestic promotion, export its public `HOME_FEATURED_WORKS` and `HOME_FEATURED_UNTIL` values as `VITE_FOLIO_HOME_FEATURED_WORKS` and `VITE_FOLIO_HOME_FEATURED_UNTIL` before building both bundles. Use an RFC 3339 deadline with a time zone. A later configuration change needs a rebuild. An expired window or missing work restores the default selection.
- The featured button opens the latest aired episode of that work in the current global week. Without an eligible episode the button opens the work. The weekly list shows 24 entries initially and can expand to the full week. Watch history requests still use batches of 24.
- The content service uses the explicit global schedule first. For a JP release without one, the later of its broadcast and publication times applies only when the public chapter and a scene exist. The global week starts Monday at midnight UTC. Check the schedule and the corresponding public roleplay status before promoting the Worker.
- The automatic translator shares a cooldown across source requests. It makes at most six attempts on transport errors and transient HTTP failures. If it stops, inspect the failing public path in the agent log and verify the active release before a retry. Never advance the translation pointer on an incomplete snapshot.

## Authentication and payment

| Capability | Deployment settings and acceptance |
| --- | --- |
| Email | Configure the Reader API mail provider and sender. Verify registration, sign-in, session renewal and account linking. |
| Google OAuth | Configure `GOOGLE_CLIENT_ID` at the Worker and API and `GOOGLE_CLIENT_SECRET` on the API. Register the actual HTTPS `/api/auth/google/callback` URI and mirror it in `GOOGLE_REDIRECT_URI` when overriding the default. Configure matching `GLOBAL_RELAY_SECRET` across the Worker and origin. Test return URLs, browser state and first-time account linking. |
| Wallet and USDC | Enable `WEB3_PAYMENT_ENABLED`. For production checkout use `WALLET_CHAIN_ID=8453`, the approved `TREASURY_ADDRESS`, Base RPC configuration and `WEB3_PLUS_USD_MINOR` / `WEB3_PRO_USD_MINOR`. New checkout uses `/payment-orders`. The verifier can reconcile previously submitted hashes with their configured chain RPC. Verify exact amount, pending recovery, history and 30-day credits. |
| PayPal | Set `PAYPAL_ENABLED`, `PAYPAL_ENV`, the server-side client secret, webhook ID and Plus/Pro prices. Register the public Worker webhook route and verify its origin relay, capture, duplicate delivery and refund handling in the appropriate PayPal environment. |

Use `/payment-orders` for new Base Sepolia rehearsals on an isolated staging API. Set `WEB3_PAYMENT_ENABLED=true`, `WALLET_CHAIN_ID=84532`, a staging `WALLET_RPC_URL` and treasury, plan prices, `PAYMENT_CONFIRMATIONS` and `PAYMENT_ORDER_TTL`. Set `WEB3_MEMBERSHIP_MODE=sepolia-sandbox` to exercise the resulting test membership.

### Archived Sepolia orders

Keep the isolated `/test-payment-orders` checkout available for recovery. It requires `api -legacy-payment-sandbox`, `FOLIO_GLOBAL_READER=true`, `GLOBAL_TEST_PAYMENT_ENABLED=true` and Base Sepolia. Both current checkout providers must be disabled in that process. The normal API runs only the current verifier and the default Worker disables the archived checkout.

Migration 094 keeps historical orders in `global_payment_orders` with `plan IS NULL`. The current verifier and order history select `plan IS NOT NULL` on both chains. Switching an old client to the new URL cannot recover a submitted legacy payment. The standalone account session also reads historical test entitlements and credits.

Before removing the archived checkout, check each legacy deployment and run the [read-only inventory](../tools/legacy-sepolia-inventory.sql) against a recent restored copy of its ledger.

```sh
psql -X -v ON_ERROR_STOP=1 -d "$RESTORED_READER_DATABASE_URL" -f tools/legacy-sepolia-inventory.sql
```

Confirm no clients still create quotes or submit hashes. Allow open quotes to expire and resolve pending, confirming, reorganized and review attempts. Check remaining receipt exceptions and any reported transfers without a submitted hash. The inventory counts stored rows only. Recheck a snapshot taken after the last writes and retain access to historical orders, test entitlements and credit entries when retiring the checkout.

For rollout, verify the deployed checkout and environment against the target database. An old Guangzhou ledger stores USDC orders in `web3_payment_orders`; this overseas project stores them in `global_payment_orders`. Keep the Worker on its verified existing ledger until the migration of identities, orders, grants, receipts and webhook events has been reconciled. Test through the public hostname including account history and authenticated callbacks.
- Set `GLOBAL_CONTENT_API_URL` to the shared knowledge service to read published discovery, worlds, chapter, character, scene and sitemap projections. Work catalog lookups by local UUID and reader/payment routes still use `KNOWLEDGE_API_URL`. Image delivery uses `GLOBAL_IMAGE_ORIGIN` when configured.

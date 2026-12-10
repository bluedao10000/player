# Global reader deployment

The `folio-global-reader` project owns the overseas H5, Reader API and Cloudflare Worker. Knowledge production and market releases belong to `folio-knowledge`. Deploy using a separate reader database, session namespace, assets origin and provider credentials. Preserve the existing Guangzhou relay and its transaction ledger until account, order and entitlement continuity is verified against a restored copy.

## Full-site Worker and translations

- Build H5 and the Worker from the same commit using `npm ci` and `npm run build:worker`. Deploy the Worker and its matching `ASSETS` bundle together.
- For a full-site environment use `FOLIO_WORKER_FULL_SITE=true` and `FOLIO_WORKER_WECHAT=false`. Clear the Worker flags `FOLIO_GLOBAL_PUBLIC_ONLY` and `FOLIO_GLOBAL_READER` in that environment. Configure independent HTTPS `SITE_URL`, `KNOWLEDGE_API_URL`, `GLOBAL_IMAGE_ORIGIN`, and optionally `GLOBAL_CONTENT_API_URL`. The origin Reader API uses its own `FOLIO_GLOBAL_READER` setting.
- Enable the four locale routes using `FOLIO_LOCALE_ROUTING=true`. Set `FOLIO_TRANSLATION_OVERLAY=true` and bind `TRANSLATIONS_KV` to the environment's approved translation namespace. `tools/translations.mjs` prepares and validates content; `tools/translation-editorial.mjs` supports review. A missing or unusable translation falls back to source content. Verify all four prefixes, locale links, SEO metadata and one translated work, character and chapter per language.
- Enable the overseas companion with `FOLIO_GLOBAL_EXPLORATION=true` in the Global API and verify streamed responses through the Worker. Check the conversation language, quote provenance, spoiler scope and relaying to the current upstream. Route creative scenes to a dedicated Global Agent lane if enabled.

## Authentication and payment

| Capability | Deployment settings and acceptance |
| --- | --- |
| Email | Configure the Reader API mail provider and sender. Verify registration, sign-in, session renewal and account linking. |
| Google OAuth | Configure `GOOGLE_CLIENT_ID` at the Worker and API and `GOOGLE_CLIENT_SECRET` on the API. Register the actual HTTPS `/api/auth/google/callback` URI and mirror it in `GOOGLE_REDIRECT_URI` when overriding the default. Configure matching `GLOBAL_RELAY_SECRET` across the Worker and origin. Test return URLs, browser state and first-time account linking. |
| Wallet and USDC | Enable `WEB3_PAYMENT_ENABLED`. For production checkout use `WALLET_CHAIN_ID=8453`, the approved `TREASURY_ADDRESS`, Base RPC configuration and `WEB3_PLUS_USD_MINOR` / `WEB3_PRO_USD_MINOR`. New checkout uses `/payment-orders`. The verifier can reconcile previously submitted hashes with their configured chain RPC. Verify exact amount, pending recovery, history and 30-day credits. |
| PayPal | Set `PAYPAL_ENABLED`, `PAYPAL_ENV`, the server-side client secret, webhook ID and Plus/Pro prices. Register the public Worker webhook route and verify its origin relay, capture, duplicate delivery and refund handling in the appropriate PayPal environment. |

The archived `/test-payment-orders` rehearsal requires the dedicated `api -legacy-payment-sandbox` launch mode, `GLOBAL_TEST_PAYMENT_ENABLED=true`, Base Sepolia, and an isolated database. The normal API starts only the current verifier, and the default Worker has the legacy checkout switched off. Use the current `/payment-orders` flow against an isolated Sepolia staging API for new rehearsals.

For rollout, verify the deployed checkout and environment against the target database. An old Guangzhou ledger stores USDC orders in `web3_payment_orders`; this overseas project stores them in `global_payment_orders`. Keep the Worker on its verified existing ledger until the migration of identities, orders, grants, receipts and webhook events has been reconciled. Test through the public hostname including account history and authenticated callbacks.

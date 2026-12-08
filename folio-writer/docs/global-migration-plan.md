# Global migration plan

1. Inventory public paths, schemas, market-specific integrations and production ingress. Keep a release checklist per phase and preserve the domestic deployment.
2. Add English discovery and stable localized paths. Backfill approved translations by entity ID and revision, keeping original text visible with a translation status. Validate canonical URLs and sitemap against deployed HTML.
3. Give Global its own PostgreSQL database and cookie origin. Verify that account creation, linking and sessions cannot cross deployments before enabling wallet or email authentication.
4. Add provider-neutral payment orders and reconciliation. Confirm a test network and token, then validate normal and adversarial state transitions with deterministic RPC fixtures and an authorized test wallet.
5. Connect payment settlement and membership grants transactionally. Exercise concurrent credit reservation, retry and refund paths with PostgreSQL.
6. Extend localized reading and AI interaction, verify accessibility and mobile wallet return flows.
7. Rehearse fresh migration, backup and restore under staging credentials. Run application, gateway, SSR and live staging checks before launch.

Add schema through the existing ordered registry. Start with a content-only copy, preserve primary keys and published revisions, and compare row counts and stable routes. Build Global data in its own schema lifecycle. Roll back application versions with features disabled while retaining financial records and reconciliation jobs. Restore into a separate database first.

## Acceptance status

| Scope | Status |
| --- | --- |
| Architecture and migration audit | The audit, deployment notes and incremental migrations are in the draft PR. |
| English H5 and search | Public SSR, English UI, original-text fallback, canonical and hreflang metadata, and sitemap are implemented. Translation storage, language selection, localized AI output and GEO acceptance remain open. |
| Reader identity | Base Sepolia wallet sign-in, extension discovery, network switching, linking and unlinking, recovery email and session revocation are implemented. WalletConnect, EIP-1271 support and live email-provider acceptance remain open. |
| Purchase and payment | The membership card leads to the Base Sepolia Plus test checkout. It displays the server's offer, locks the order quote and follows receipt status after submission. A real-wallet payment and resulting entitlement still require acceptance. Independent block scanning, post-finality reconciliation and refunds remain open. |
| Membership, credits and pricing | Free and test Plus, expiry, renewal, and idempotent test credit issuance are implemented. Production tiers, credit debits and reservations, refunds and regional multi-currency catalogs remain open. |
| Release | Local checks and simulated browser flows cover the implemented pilot. Independent production infrastructure, commercial and compliance review, operational acceptance and launch settings remain open. |

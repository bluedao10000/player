# Global authentication

Use one Reader UUID across verified email and wallet identities. Keep unique normalized email and wallet keys, multiple wallets per reader, and database-enforced ownership. Never merge accounts based on a browser connection. Require a live reader session and fresh proof of the wallet for linking. Prevent removal of the last verified sign-in method. Revoke sessions after recovery and provide explicit session revocation.

Reuse opaque hashed session storage and HttpOnly Secure cookies scoped to the Global host. Bind authentication requests to the expected origin, rate-limit code issuance and verification, use generic account responses and keep email codes short-lived and single use. Keep email service behind a provider interface. Existing Resend is a candidate with local Mailpit for development.

Recovery requires an already verified recovery method. Lost access to every verified method remains unrecoverable without a separately approved procedure. Log identity changes without recording signatures, codes or session material.

**Decision Required** — confirm email vendor, sender domain and recovery policy. Resend minimizes integration changes but requires sender verification, deliverability checks and regional data-processing review.

## Implemented email slice

The opt-in Global reader profile registers only code, verify, session and logout under `/api/v1/global-reader`. It reuses the existing Reader UUID, code and session transactions in a separate Global database. The web account form gets a dedicated HttpOnly, Secure, host-only cookie. It validates the configured origin before accepting form submissions and keeps account responses private. Email delivery uses the configured Mailpit or Resend adapter. The Global profile also exposes wallet authentication and identity management when the test chain is configured. Readers can keep email and wallet sign-in on the same UUID. Recovery depends on an already verified method. Production provider and mobile wallet acceptance remain open.

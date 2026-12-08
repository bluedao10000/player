# Web3 wallet

Connection, authentication, binding and payment have separate state. Use wagmi with viem for EVM adapters and injected/EIP-6963 wallets. Add WalletConnect through the same connector stack for mobile handoff. Compare a custom connector UI with Reown AppKit before adding dependencies. Use one wallet client stack.

For SIWE, build and store server-issued EIP-4361 challenges keyed by a high-entropy one-time nonce. Bind address, purpose, session for linking, domain and full HTTPS URI to trusted configuration. Verify the exact message and signature, chain ID, issue time and expiry. Consume the challenge and create or link the Reader in one transaction. Explicitly decide whether to support EIP-1271 contract wallets and validate them via the configured chain if enabled.

Show separate connection, sign-in and payment actions. Signing the authentication message costs no gas. Account and chain changes should invalidate pending client intents. Reload payment context from an authenticated order endpoint after external-wallet navigation.

**Decision Required** — approve a test chain and wallet coverage before selecting production chain configuration.

## Base Sepolia test deployment

Base Sepolia (84532) is approved for the first test environment. Set `WALLET_CHAIN_ID=84532` and the same HTTPS `SITE_URL` on the Go API and reader-api. Migrations 086 and 089 create wallet identities, nonces and account-change audit records. The H5 supports an injected EIP-1193 wallet for this slice. The server issues and reconstructs the SIWE message, recovers the EOA with secp256k1, checks configured origin and chain, and consumes the nonce in the transaction that creates the Reader session. The browser's short-lived challenge cookie is separate from its long-lived reader session. No chain RPC is required for EOA sign-in. A signed-in reader can link multiple wallets and a verified recovery email. Unlinking preserves at least one verified sign-in method and revokes other sessions. Test both H5 wallet handoff and account recovery with the approved provider before launch. WalletConnect and EIP-1271 wallets remain open.

### Browser wallet discovery

The Global account and checkout use [EIP-6963](https://eips.ethereum.org/EIPS/eip-6963) to discover multiple wallets at runtime. The picker listens before requesting announcements, accepts delayed extensions, and deduplicates announcements by UUID. Users select a provider explicitly. Checkout rechecks the selected account and chain against the server quote before asking the wallet to submit a transfer. Older wallets can appear as a generic browser wallet when no EIP-6963 provider responds.

[MIPD](https://github.com/wevm/mipd) provides a framework-neutral announcement store. [wagmi](https://github.com/wevm/wagmi) adds connector and connection state, while [RainbowKit](https://github.com/rainbow-me/rainbowkit) and [Reown AppKit](https://github.com/reown-com/appkit) provide broader wallet connection interfaces. This server-rendered flow shares a small EIP-6963 adapter and uses Folio's existing design tokens and button styles. Wallet-provided names are rendered as text. Provider identity and branding come from extension metadata, while the server verifies the signed account and the payment evidence separately.

After the reader selects a wallet, Folio requests a switch to Base Sepolia if needed. If the wallet reports that the network is missing, Folio requests that it be added using Base's public RPC, then checks whether it still needs to request a switch. Wallet approval is required for these requests. Folio checks the resulting chain and account before proceeding with sign-in or checkout.

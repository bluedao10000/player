# Membership entitlements and credits

Use Free, Plus and Pro as tier identifiers. A versioned offer describes the period, tier and credit allowance. A provider-neutral entitlement grant references the settled order and stores its effective period. Renew from the later of current expiry and settlement. Apply approved upgrade policies and schedule downgrades for the relevant period boundary. Determine active access from valid grants and explicit adjustments.

Preserve an append-only credits ledger with grants, reservations, captures, releases, expirations and refund adjustments. Every operation has a durable operation ID and uniqueness constraint. A retry returns the previous outcome. Lock the relevant reader balance and grant lots while reserving. Capture at most the amount reserved and release unused amounts during completion, interruption or recovery. An expired reservation cannot become a second charge after a job restarts.

Reconcile paid orders, entitlement grants and credit operations by source ID. Apply refunds by recording an adjustment and preserving the original entries. Decide how to handle already consumed credits and partial refunds before making those flows available.

The payment pilot implements a test-only monthly Plus grant and immutable credit issuance when an allowance is configured. It serializes access by Reader, starts a renewal after the prior unrevoked period, and ignores duplicate fulfillment for an order. The account displays the currently active tier and active test credits. Usage reservations, capture, refunds and integration with AI request charging are still required.

ALTER TABLE global_payment_orders ADD COLUMN test_credits bigint
    CHECK (test_credits > 0);

CREATE TABLE global_membership_entitlements (
    order_id uuid PRIMARY KEY REFERENCES global_payment_orders(id),
    reader_id uuid NOT NULL REFERENCES reader_identities(id),
    tier text NOT NULL CHECK (tier='plus'),
    starts_at timestamptz NOT NULL,
    ends_at timestamptz NOT NULL CHECK (ends_at>starts_at),
    revoked_at timestamptz
);
CREATE INDEX global_membership_entitlements_reader ON global_membership_entitlements(reader_id, ends_at);

CREATE TABLE global_credit_ledger (
    operation_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    reader_id uuid NOT NULL REFERENCES reader_identities(id),
    order_id uuid NOT NULL REFERENCES global_membership_entitlements(order_id),
    kind text NOT NULL CHECK (kind IN ('grant','reversal')),
    credits bigint NOT NULL CHECK (credits <> 0),
    valid_from timestamptz NOT NULL,
    expires_at timestamptz NOT NULL CHECK (expires_at>valid_from),
    recorded_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((kind='grant')=(credits>0)),
    UNIQUE(order_id,kind)
);
CREATE INDEX global_credit_ledger_reader ON global_credit_ledger(reader_id, expires_at);

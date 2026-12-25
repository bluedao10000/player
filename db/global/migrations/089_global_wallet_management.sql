ALTER TABLE reader_wallet_challenges ADD COLUMN reader_id uuid
    REFERENCES reader_identities(id) ON DELETE CASCADE;

CREATE TABLE reader_wallet_events (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    reader_id uuid NOT NULL REFERENCES reader_identities(id),
    address text NOT NULL CHECK (address ~ '^0x[0-9a-f]{40}$'),
    action text NOT NULL CHECK (action IN ('registered','linked','unlinked')),
    recorded_at timestamptz NOT NULL DEFAULT now()
);

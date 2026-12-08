CREATE TABLE reader_wallet_identities (
    address text PRIMARY KEY CHECK (address ~ '^0x[0-9a-f]{40}$'),
    reader_id uuid NOT NULL REFERENCES reader_identities(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reader_wallet_identities_reader ON reader_wallet_identities(reader_id);

CREATE TABLE reader_wallet_challenges (
    nonce text PRIMARY KEY CHECK (nonce ~ '^[0-9a-f]{64}$'),
    address text NOT NULL CHECK (address ~ '^0x[0-9a-f]{40}$'),
    origin text NOT NULL,
    chain_id bigint NOT NULL CHECK (chain_id > 0),
    issued_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL CHECK (expires_at > issued_at),
    consumed_at timestamptz
);
CREATE INDEX reader_wallet_challenges_expiry ON reader_wallet_challenges(expires_at);
CREATE INDEX reader_wallet_challenges_address_issued ON reader_wallet_challenges(address, issued_at);

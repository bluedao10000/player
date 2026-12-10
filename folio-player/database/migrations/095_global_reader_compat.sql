ALTER TABLE reader_identities
    ADD COLUMN google_sub text CHECK (length(google_sub) BETWEEN 1 AND 255),
    ADD COLUMN google_verified_email text,
    ADD CHECK ((google_sub IS NULL) = (google_verified_email IS NULL));
CREATE UNIQUE INDEX reader_identities_google_sub ON reader_identities(google_sub) WHERE google_sub IS NOT NULL;

CREATE TABLE google_oauth_flows (
    state_digest bytea PRIMARY KEY CHECK (octet_length(state_digest)=32),
    proof_digest bytea NOT NULL CHECK (octet_length(proof_digest)=32),
    nonce text NOT NULL,
    verifier text NOT NULL,
    locale text NOT NULL CHECK (locale IN ('en','zh','ja','ko')),
    return_to text NOT NULL,
    expires_at timestamptz NOT NULL
);
CREATE INDEX google_oauth_flows_expiry ON google_oauth_flows(expires_at);

CREATE TABLE google_email_continuations (
    proof_digest bytea PRIMARY KEY CHECK (octet_length(proof_digest)=32),
    google_sub text NOT NULL CHECK (length(google_sub) BETWEEN 1 AND 255),
    email text NOT NULL,
    otp_digest bytea NOT NULL,
    expires_at timestamptz NOT NULL
);
CREATE INDEX google_email_continuations_expiry ON google_email_continuations(expires_at);

CREATE TABLE reader_wallets (
    address text PRIMARY KEY CHECK (address ~ '^0x[0-9a-f]{40}$'),
    reader_id uuid NOT NULL REFERENCES reader_identities ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reader_wallets_reader ON reader_wallets(reader_id);
CREATE TABLE wallet_challenges (
    nonce text PRIMARY KEY CHECK (nonce ~ '^[0-9a-f]{64}$'),
    proof_digest bytea NOT NULL CHECK (octet_length(proof_digest)=32),
    address text NOT NULL CHECK (address ~ '^0x[0-9a-f]{40}$'),
    origin text NOT NULL,
    chain_id bigint NOT NULL CHECK (chain_id IN (8453,84532)),
    issued_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL CHECK (expires_at > issued_at),
    consumed_at timestamptz,
    reader_id uuid REFERENCES reader_identities ON DELETE CASCADE
);
CREATE INDEX wallet_challenges_expiry ON wallet_challenges(expires_at);
CREATE INDEX wallet_challenges_address_issued ON wallet_challenges(address,issued_at);
CREATE TABLE reader_wallet_events (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    reader_id uuid NOT NULL REFERENCES reader_identities,
    address text NOT NULL CHECK (address ~ '^0x[0-9a-f]{40}$'),
    action text NOT NULL CHECK (action IN ('registered','linked','unlinked')),
    recorded_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE web3_payment_orders (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    reader_id uuid NOT NULL REFERENCES reader_identities,
    request_id uuid NOT NULL,
    plan text NOT NULL REFERENCES reader_plans CHECK (plan IN ('plus','pro')),
    fiat_minor bigint NOT NULL CHECK (fiat_minor BETWEEN 1 AND 922337203685477),
    token_units bigint NOT NULL CHECK (token_units=fiat_minor*10000),
    token_decimals smallint NOT NULL CHECK (token_decimals=6),
    chain_id bigint NOT NULL,
    token text NOT NULL,
    payer text NOT NULL CHECK (payer ~ '^0x[0-9a-f]{40}$' AND payer <> '0x0000000000000000000000000000000000000000'),
    treasury text NOT NULL CHECK (treasury ~ '^0x[0-9a-f]{40}$' AND treasury <> payer AND treasury <> '0x0000000000000000000000000000000000000000'),
    confirmations integer NOT NULL CHECK (confirmations BETWEEN 1 AND 10000),
    credits integer NOT NULL CHECK (credits > 0),
    term_hours integer NOT NULL CHECK (term_hours=720),
    created_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL CHECK (expires_at-created_at BETWEEN interval '1 minute' AND interval '1 hour'),
    UNIQUE(reader_id,request_id),
    UNIQUE(id,chain_id),
    CHECK ((chain_id,token) IN (
      (8453,'0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'),
      (84532,'0x036cbd53842c5426634e7929541ec2318f3dcf7e')
    ))
);
CREATE INDEX web3_payment_orders_window ON web3_payment_orders(chain_id,payer,treasury,expires_at);
CREATE INDEX web3_payment_orders_history ON web3_payment_orders(reader_id,created_at DESC,id DESC);

CREATE TABLE web3_payment_attempts (
    order_id uuid NOT NULL,
    chain_id bigint NOT NULL,
    tx_hash text NOT NULL CHECK (tx_hash ~ '^0x[0-9a-f]{64}$'),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN
      ('pending','confirming','verified','failed','mismatch','underpaid','overpaid','outside_window','reorganized','review')),
    evidence jsonb NOT NULL DEFAULT '{}',
    next_check timestamptz NOT NULL DEFAULT now(),
    lease uuid,
    checks integer NOT NULL DEFAULT 0 CHECK (checks >= 0),
    PRIMARY KEY(order_id,chain_id,tx_hash),
    FOREIGN KEY(order_id,chain_id) REFERENCES web3_payment_orders(id,chain_id)
);
CREATE UNIQUE INDEX web3_payment_attempts_verified_tx ON web3_payment_attempts(chain_id,tx_hash) WHERE status='verified';
CREATE UNIQUE INDEX web3_payment_attempts_verified_order ON web3_payment_attempts(order_id) WHERE status='verified';
CREATE INDEX web3_payment_attempts_ready ON web3_payment_attempts(chain_id,next_check)
    WHERE status IN ('pending','confirming','reorganized');
CREATE TABLE web3_payment_events (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id uuid NOT NULL,
    chain_id bigint NOT NULL,
    tx_hash text NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT now(),
    status text NOT NULL,
    evidence jsonb NOT NULL,
    FOREIGN KEY(order_id,chain_id,tx_hash) REFERENCES web3_payment_attempts(order_id,chain_id,tx_hash)
);

-- Each order carries one immutable allowance for its exact period. Sepolia
-- lives in the same ledger under its own chain and cannot enter production usage.
CREATE TABLE web3_membership_grants (
    order_id uuid PRIMARY KEY,
    reader_id uuid NOT NULL REFERENCES reader_identities,
    chain_id bigint NOT NULL,
    tx_hash text NOT NULL,
    plan text NOT NULL REFERENCES reader_plans CHECK (plan IN ('plus','pro')),
    credits integer NOT NULL CHECK (credits>0),
    starts_at timestamptz NOT NULL,
    ends_at timestamptz NOT NULL CHECK (ends_at-starts_at=interval '720 hours'),
    FOREIGN KEY(order_id,chain_id,tx_hash) REFERENCES web3_payment_attempts(order_id,chain_id,tx_hash),
    UNIQUE(chain_id,tx_hash),
    UNIQUE(reader_id,chain_id,starts_at)
);
CREATE INDEX web3_membership_grants_period ON web3_membership_grants(reader_id,chain_id,ends_at);

CREATE VIEW global_reader_memberships AS
SELECT m.reader_id,n.chain_id,coalesce(g.plan,m.plan) AS plan,coalesce(p.shelf_limit,m.shelf_limit) AS shelf_limit,
       coalesce(g.ends_at,m.valid_until) AS valid_until,
       coalesce(g.starts_at,m.period_start) AS period_start,
       coalesce(g.ends_at,m.period_end) AS period_end,
       coalesce(g.credits,m.credits) AS credits
FROM reader_memberships m
CROSS JOIN (VALUES (8453::bigint),(84532::bigint)) n(chain_id)
LEFT JOIN LATERAL (
    SELECT plan,credits,starts_at,ends_at FROM web3_membership_grants
    WHERE reader_id=m.reader_id AND chain_id=n.chain_id AND starts_at<=now() AND ends_at>now()
    ORDER BY starts_at DESC LIMIT 1
) g ON true
LEFT JOIN reader_plans p ON p.id=g.plan;

DO $$
BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='reader_app') THEN
    GRANT SELECT (google_sub,google_verified_email,plan,plan_until), INSERT (google_sub,google_verified_email),
      UPDATE (google_sub,google_verified_email) ON reader_identities TO reader_app;
    GRANT SELECT (state_digest,proof_digest,nonce,verifier,locale,return_to,expires_at),
      INSERT (state_digest,proof_digest,nonce,verifier,locale,return_to,expires_at), DELETE ON google_oauth_flows TO reader_app;
    GRANT SELECT (proof_digest,google_sub,email,otp_digest,expires_at),
      INSERT (proof_digest,google_sub,email,otp_digest,expires_at), DELETE ON google_email_continuations TO reader_app;
    GRANT SELECT (address,reader_id,created_at), INSERT (address,reader_id), DELETE ON reader_wallets TO reader_app;
    GRANT SELECT (nonce,proof_digest,address,origin,chain_id,issued_at,expires_at,consumed_at,reader_id),
      INSERT (nonce,proof_digest,address,origin,chain_id,issued_at,expires_at,reader_id),
      UPDATE (consumed_at), DELETE ON wallet_challenges TO reader_app;
    GRANT INSERT (reader_id,address,action) ON reader_wallet_events TO reader_app;
    GRANT SELECT (id,reader_id,request_id,plan,fiat_minor,token_units,token_decimals,chain_id,token,payer,treasury,confirmations,credits,term_hours,created_at,expires_at),
      INSERT (reader_id,request_id,plan,fiat_minor,token_units,token_decimals,chain_id,token,payer,treasury,confirmations,credits,term_hours,created_at,expires_at)
      ON web3_payment_orders TO reader_app;
    GRANT SELECT (order_id,chain_id,tx_hash,status,evidence,next_check,lease,checks),
      INSERT (order_id,chain_id,tx_hash), UPDATE (status,evidence,next_check,lease,checks) ON web3_payment_attempts TO reader_app;
    GRANT INSERT (order_id,chain_id,tx_hash,status,evidence) ON web3_payment_events TO reader_app;
    GRANT SELECT (order_id,reader_id,chain_id,tx_hash,plan,credits,starts_at,ends_at),
      INSERT (order_id,reader_id,chain_id,tx_hash,plan,credits,starts_at,ends_at) ON web3_membership_grants TO reader_app;
    GRANT USAGE ON SEQUENCE reader_wallet_events_id_seq,web3_payment_events_id_seq TO reader_app;
    GRANT SELECT (reader_id,chain_id,plan,shelf_limit,valid_until,period_start,period_end,credits) ON global_reader_memberships TO reader_app;
    GRANT SELECT (reader_id,ends_at) ON reader_paid_periods TO reader_app;
 END IF;
END $$;

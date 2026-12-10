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

ALTER TABLE reader_wallet_challenges ADD COLUMN proof_digest bytea
    CHECK (octet_length(proof_digest)=32),
    ADD CHECK (proof_digest IS NULL OR chain_id IN (8453,84532));

ALTER TABLE global_payment_orders
    DROP CONSTRAINT global_payment_orders_offer_check,
    DROP CONSTRAINT global_payment_orders_chain_id_check,
    ADD COLUMN plan text REFERENCES reader_plans CHECK (plan IN ('plus','pro')),
    ADD COLUMN credits integer CHECK (credits>0),
    ADD COLUMN term_hours integer CHECK (term_hours=720),
    ADD CONSTRAINT global_payment_order_chain UNIQUE(id,chain_id),
    ADD CONSTRAINT global_payment_usdc_chain CHECK ((chain_id,token) IN (
        (8453,'0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'),
        (84532,'0x036cbd53842c5426634e7929541ec2318f3dcf7e')
    )),
    ADD CHECK ((plan IS NULL AND offer='plus-monthly-test' AND chain_id=84532 AND credits IS NULL AND term_hours IS NULL)
        OR (plan IS NOT NULL AND offer=plan||'-monthly' AND credits IS NOT NULL AND term_hours IS NOT NULL
        AND test_credits IS NULL AND fiat_minor BETWEEN 1 AND 922337203685477
        AND token_units=fiat_minor::numeric*10000 AND confirmations BETWEEN 1 AND 10000
        AND payer<>'0x0000000000000000000000000000000000000000' AND treasury<>'0x0000000000000000000000000000000000000000'
        AND expires_at-created_at BETWEEN interval '1 minute' AND interval '1 hour'));
DROP INDEX global_payment_orders_window;
CREATE INDEX global_payment_orders_window ON global_payment_orders(chain_id,payer,treasury,expires_at);
CREATE INDEX global_payment_orders_history ON global_payment_orders(reader_id,created_at DESC,id DESC);

ALTER TABLE global_payment_attempts
    DROP CONSTRAINT global_payment_attempts_chain_id_check,
    DROP CONSTRAINT global_payment_attempts_order_id_fkey,
    ADD CONSTRAINT global_payment_attempt_order_chain FOREIGN KEY(order_id,chain_id) REFERENCES global_payment_orders(id,chain_id),
    ADD COLUMN checks integer NOT NULL DEFAULT 0 CHECK (checks>=0);
ALTER TABLE global_membership_entitlements DROP CONSTRAINT global_membership_entitlements_tier_check,
    ADD CONSTRAINT global_entitlement_tier CHECK (tier IN ('plus','pro'));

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
    FOREIGN KEY(order_id,chain_id,tx_hash) REFERENCES global_payment_attempts(order_id,chain_id,tx_hash),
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
    GRANT SELECT (address,reader_id,created_at), INSERT (address,reader_id), DELETE ON reader_wallet_identities TO reader_app;
    GRANT SELECT (nonce,proof_digest,address,origin,chain_id,issued_at,expires_at,consumed_at,reader_id),
      INSERT (nonce,proof_digest,address,origin,chain_id,issued_at,expires_at,reader_id),
      UPDATE (consumed_at), DELETE ON reader_wallet_challenges TO reader_app;
    GRANT INSERT (reader_id,address,action) ON reader_wallet_events TO reader_app;
    GRANT SELECT (id,reader_id,request_id,offer,fiat_currency,test_credits,plan,fiat_minor,token_units,token_decimals,chain_id,token,payer,treasury,confirmations,credits,term_hours,created_at,expires_at),
      INSERT (reader_id,request_id,offer,fiat_currency,test_credits,plan,fiat_minor,token_units,token_decimals,chain_id,token,payer,treasury,confirmations,credits,term_hours,created_at,expires_at)
      ON global_payment_orders TO reader_app;
    GRANT SELECT (order_id,chain_id,tx_hash,status,evidence,next_check,lease,checks),
      INSERT (order_id,chain_id,tx_hash), UPDATE (status,evidence,next_check,lease,checks) ON global_payment_attempts TO reader_app;
    GRANT INSERT (order_id,chain_id,tx_hash,status,evidence) ON global_payment_events TO reader_app;
    GRANT SELECT (order_id,reader_id,chain_id,tx_hash,plan,credits,starts_at,ends_at),
      INSERT (order_id,reader_id,chain_id,tx_hash,plan,credits,starts_at,ends_at) ON web3_membership_grants TO reader_app;
    GRANT USAGE ON SEQUENCE reader_wallet_events_id_seq,global_payment_events_id_seq TO reader_app;
    GRANT SELECT (reader_id,chain_id,plan,shelf_limit,valid_until,period_start,period_end,credits) ON global_reader_memberships TO reader_app;
    GRANT SELECT (reader_id,ends_at) ON reader_paid_periods TO reader_app;
    GRANT SELECT (order_id,reader_id,tier,starts_at,ends_at,revoked_at),
      INSERT (order_id,reader_id,tier,starts_at,ends_at) ON global_membership_entitlements TO reader_app;
    GRANT SELECT (reader_id,order_id,kind,credits,valid_from,expires_at),
      INSERT (reader_id,order_id,kind,credits,valid_from,expires_at) ON global_credit_ledger TO reader_app;
 END IF;
END $$;

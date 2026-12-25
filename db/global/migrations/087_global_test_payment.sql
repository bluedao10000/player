CREATE TABLE global_payment_orders (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    reader_id uuid NOT NULL REFERENCES reader_identities(id),
    request_id uuid NOT NULL,
    offer text NOT NULL CHECK (offer = 'plus-monthly-test'),
    fiat_currency text NOT NULL CHECK (fiat_currency = 'USD'),
    fiat_minor bigint NOT NULL CHECK (fiat_minor > 0),
    token_units numeric(78,0) NOT NULL CHECK (token_units > 0),
    token_decimals smallint NOT NULL CHECK (token_decimals = 6),
    chain_id bigint NOT NULL CHECK (chain_id = 84532),
    token text NOT NULL CHECK (token ~ '^0x[0-9a-f]{40}$'),
    payer text NOT NULL CHECK (payer ~ '^0x[0-9a-f]{40}$'),
    treasury text NOT NULL CHECK (treasury ~ '^0x[0-9a-f]{40}$' AND treasury <> payer),
    confirmations integer NOT NULL CHECK (confirmations > 0),
    created_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
    UNIQUE(reader_id, request_id)
);
CREATE INDEX global_payment_orders_window ON global_payment_orders(payer, treasury, expires_at);

CREATE TABLE global_payment_attempts (
    chain_id bigint NOT NULL CHECK (chain_id = 84532),
    tx_hash text NOT NULL CHECK (tx_hash ~ '^0x[0-9a-f]{64}$'),
    order_id uuid NOT NULL REFERENCES global_payment_orders(id),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN
      ('pending','confirming','verified','failed','mismatch','underpaid','overpaid','outside_window','reorganized','review')),
    evidence jsonb NOT NULL DEFAULT '{}',
    next_check timestamptz NOT NULL DEFAULT now(),
    lease uuid,
    PRIMARY KEY(order_id, chain_id, tx_hash)
);
CREATE UNIQUE INDEX global_payment_attempts_verified_tx ON global_payment_attempts(chain_id,tx_hash) WHERE status='verified';
CREATE UNIQUE INDEX global_payment_attempts_verified_order ON global_payment_attempts(order_id) WHERE status='verified';
CREATE INDEX global_payment_attempts_ready ON global_payment_attempts(next_check)
  WHERE status IN ('pending','confirming','reorganized');
CREATE TABLE global_payment_events (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id uuid NOT NULL,
    chain_id bigint NOT NULL,
    tx_hash text NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT now(),
    status text NOT NULL,
    evidence jsonb NOT NULL,
    FOREIGN KEY(order_id, chain_id, tx_hash) REFERENCES global_payment_attempts(order_id,chain_id,tx_hash)
);

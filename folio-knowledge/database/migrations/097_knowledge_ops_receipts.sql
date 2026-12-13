CREATE TABLE knowledge_ops_receipts (
    actor text NOT NULL,
    request_key text NOT NULL,
    operation text NOT NULL CHECK (operation IN ('bind','save','publish','withdraw')),
    request_digest bytea NOT NULL CHECK (octet_length(request_digest) = 32),
    response jsonb CHECK (response IS NULL OR jsonb_typeof(response) = 'object'),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (actor, request_key)
);

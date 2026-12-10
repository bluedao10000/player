CREATE TABLE paypal_payment_orders (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    reader_id uuid NOT NULL REFERENCES reader_identities(id),
    request_id uuid NOT NULL,
    environment text NOT NULL CHECK (environment IN ('sandbox','live')),
    plan text NOT NULL REFERENCES reader_plans(id) CHECK (plan IN ('plus','pro')),
    amount_minor integer NOT NULL CHECK (amount_minor BETWEEN 1 AND 99999999),
    credits integer NOT NULL CHECK ((plan='plus' AND credits=125) OR (plan='pro' AND credits=625)),
    locale text NOT NULL CHECK (locale IN ('en','zh','ja','ko')),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    paypal_order_id text UNIQUE CHECK (paypal_order_id ~ '^[A-Z0-9]{1,36}$'),
    capture_id text UNIQUE CHECK (capture_id ~ '^[A-Za-z0-9]{1,36}$'),
    approve_url text CHECK (length(approve_url) BETWEEN 1 AND 4096),
    status text NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','paid','refunded','failed','cancelled')),
    captured_at timestamptz,
    starts_at timestamptz,
    ends_at timestamptz,
    refunded_at timestamptz,
    UNIQUE (reader_id,request_id),
    CHECK (approve_url IS NULL OR paypal_order_id IS NOT NULL),
    CHECK (capture_id IS NULL OR paypal_order_id IS NOT NULL),
    CHECK ((starts_at IS NULL) = (ends_at IS NULL)),
    CHECK ((captured_at IS NULL) = (starts_at IS NULL)),
    CHECK (captured_at IS NULL OR (capture_id IS NOT NULL AND ends_at-starts_at=interval '720 hours')),
    CHECK ((status='refunded') = (refunded_at IS NOT NULL)),
    CHECK (status<>'paid' OR captured_at IS NOT NULL),
    CHECK (captured_at IS NULL OR status IN ('paid','refunded'))
);
CREATE INDEX paypal_payment_orders_history
    ON paypal_payment_orders(reader_id,environment,created_at DESC,id DESC);
CREATE INDEX paypal_payment_orders_period
    ON paypal_payment_orders(reader_id,environment,ends_at)
    WHERE captured_at IS NOT NULL AND refunded_at IS NULL;

CREATE TABLE paypal_webhook_events (
    event_id text PRIMARY KEY CHECK (length(event_id) BETWEEN 1 AND 128),
    environment text NOT NULL CHECK (environment IN ('sandbox','live')),
    event_type text NOT NULL CHECK (length(event_type) BETWEEN 1 AND 128),
    order_id uuid REFERENCES paypal_payment_orders(id),
    processed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE OR REPLACE VIEW reader_paid_periods AS
 SELECT reader_id,plan,credits,starts_at,ends_at FROM reader_plan_orders
 WHERE paid_at IS NOT NULL AND refunded_at IS NULL
 UNION ALL
 SELECT s.reader_id,s.plan,s.credits,s.starts_at,s.ends_at FROM reader_store_purchases s
 WHERE s.revoked_at IS NULL AND NOT s.upgraded AND NOT EXISTS (
   SELECT 1 FROM reader_store_purchases later
   WHERE later.original_transaction_id=s.original_transaction_id
     AND later.starts_at>s.starts_at AND later.starts_at<s.ends_at
 )
 UNION ALL
 SELECT reader_id,plan,credits,starts_at,ends_at FROM paypal_payment_orders
 WHERE environment='live' AND captured_at IS NOT NULL AND refunded_at IS NULL;

CREATE OR REPLACE VIEW global_reader_memberships AS
SELECT m.reader_id,n.chain_id,coalesce(g.plan,m.plan) AS plan,
       coalesce(p.shelf_limit,m.shelf_limit) AS shelf_limit,
       coalesce(g.ends_at,m.valid_until) AS valid_until,
       coalesce(g.starts_at,m.period_start) AS period_start,
       coalesce(g.ends_at,m.period_end) AS period_end,coalesce(g.credits,m.credits) AS credits
FROM reader_memberships m
CROSS JOIN (VALUES (8453::bigint),(84532::bigint)) n(chain_id)
LEFT JOIN LATERAL (
    SELECT x.plan,x.credits,x.starts_at,x.ends_at FROM (
        SELECT w.plan,w.credits,w.starts_at,w.ends_at,1 AS priority,w.order_id AS id
        FROM web3_membership_grants w
        WHERE w.reader_id=m.reader_id AND w.chain_id=n.chain_id
        UNION ALL
        SELECT o.plan,o.credits,o.starts_at,o.ends_at,2,o.id
        FROM paypal_payment_orders o
        WHERE current_setting('folio.paypal_sandbox',true)='on'
          AND o.reader_id=m.reader_id AND o.environment='sandbox'
          AND o.captured_at IS NOT NULL AND o.refunded_at IS NULL
    ) x WHERE x.starts_at<=now() AND x.ends_at>now()
    ORDER BY x.priority DESC,x.starts_at DESC,x.id LIMIT 1
) g ON true
LEFT JOIN reader_plans p ON p.id=g.plan;

DO $$ BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='reader_app') THEN
    REVOKE ALL ON paypal_payment_orders,paypal_webhook_events FROM PUBLIC,reader_app;
    GRANT SELECT (id,reader_id,request_id,environment,plan,amount_minor,credits,locale,
                  created_at,paypal_order_id,capture_id,approve_url,status,captured_at,
                  starts_at,ends_at,refunded_at),
          INSERT (reader_id,request_id,environment,plan,amount_minor,credits,locale),
          UPDATE (paypal_order_id,capture_id,approve_url,status,captured_at,starts_at,ends_at,refunded_at)
      ON paypal_payment_orders TO reader_app;
    GRANT INSERT (event_id,environment,event_type,order_id),
          SELECT (event_id,environment,event_type,order_id)
      ON paypal_webhook_events TO reader_app;
 END IF;
END $$;

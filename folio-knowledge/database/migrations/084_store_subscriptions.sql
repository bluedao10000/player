CREATE TABLE reader_store_subscriptions (
    original_transaction_id text PRIMARY KEY,
    reader_id uuid NOT NULL REFERENCES reader_identities
);

ALTER TABLE reader_store_purchases
    ADD COLUMN original_transaction_id text REFERENCES reader_store_subscriptions,
    ADD COLUMN upgraded boolean NOT NULL DEFAULT false;

CREATE INDEX reader_store_subscription_periods
    ON reader_store_purchases(original_transaction_id, starts_at DESC)
    WHERE original_transaction_id IS NOT NULL;

CREATE OR REPLACE VIEW reader_paid_periods AS
 SELECT reader_id,plan,credits,starts_at,ends_at FROM reader_plan_orders WHERE paid_at IS NOT NULL AND refunded_at IS NULL
 UNION ALL
 SELECT s.reader_id,s.plan,s.credits,s.starts_at,s.ends_at FROM reader_store_purchases s
 WHERE s.revoked_at IS NULL AND NOT s.upgraded AND NOT EXISTS (
   SELECT 1 FROM reader_store_purchases later
   WHERE later.original_transaction_id=s.original_transaction_id
     AND later.starts_at>s.starts_at AND later.starts_at<s.ends_at
 );

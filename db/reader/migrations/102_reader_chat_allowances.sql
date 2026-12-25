-- Preserve the independent Web3 and PayPal product catalog before changing domestic offers.
ALTER TABLE reader_plans ADD COLUMN global_credits integer CHECK (global_credits > 0);
UPDATE reader_plans SET global_credits = credits,
    credits = CASE id WHEN 'free' THEN 100 WHEN 'plus' THEN 2000 WHEN 'pro' THEN 10000 END;
ALTER TABLE reader_plans ALTER COLUMN global_credits SET NOT NULL;
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_roles WHERE rolname='reader_app'
               AND has_column_privilege(oid,'reader_plans','credits','SELECT')) THEN
        GRANT SELECT (global_credits) ON reader_plans TO reader_app;
    END IF;
END $$;

-- Apply upgrades to active Alipay and StoreKit periods without changing receipts,
-- consumption, or the credits sold in the independent PayPal catalog.
CREATE OR REPLACE VIEW reader_paid_periods AS
 SELECT o.reader_id,o.plan,greatest(o.credits,p.credits) AS credits,o.starts_at,o.ends_at
 FROM reader_plan_orders o JOIN reader_plans p ON p.id=o.plan
 WHERE paid_at IS NOT NULL AND refunded_at IS NULL
 UNION ALL
 SELECT s.reader_id,s.plan,greatest(s.credits,p.credits),s.starts_at,s.ends_at
 FROM reader_store_purchases s JOIN reader_plans p ON p.id=s.plan
 WHERE s.revoked_at IS NULL AND NOT s.upgraded AND NOT EXISTS (
   SELECT 1 FROM reader_store_purchases later
   WHERE later.original_transaction_id=s.original_transaction_id
     AND later.starts_at>s.starts_at AND later.starts_at<s.ends_at
 )
 UNION ALL
 SELECT reader_id,plan,credits,starts_at,ends_at FROM paypal_payment_orders
 WHERE environment='live' AND captured_at IS NOT NULL AND refunded_at IS NULL;

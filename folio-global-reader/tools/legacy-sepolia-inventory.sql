BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;

SELECT count(*) AS legacy_orders, max(o.created_at) AS last_quote,
       count(*) FILTER (WHERE o.expires_at > now() AND NOT EXISTS (
           SELECT FROM global_payment_attempts a WHERE a.order_id = o.id AND a.status = 'verified'
       )) AS unexpired_unverified_orders,
       count(*) FILTER (WHERE NOT EXISTS (
           SELECT FROM global_payment_attempts a WHERE a.order_id = o.id
       )) AS orders_without_hash
FROM global_payment_orders o WHERE o.plan IS NULL;

SELECT a.status, count(*) AS attempts
FROM global_payment_attempts a JOIN global_payment_orders o ON o.id = a.order_id
WHERE o.plan IS NULL GROUP BY a.status ORDER BY a.status;

SELECT count(*) AS test_grants,
       count(*) FILTER (WHERE e.revoked_at IS NULL AND e.ends_at > now()) AS unexpired_test_grants
FROM global_membership_entitlements e JOIN global_payment_orders o ON o.id = e.order_id
WHERE o.plan IS NULL;

COMMIT;

ALTER TABLE reader_sessions ADD COLUMN issued_at timestamptz;
ALTER TABLE reader_sessions ALTER COLUMN issued_at SET DEFAULT now();
ALTER TABLE reader_sessions ADD COLUMN analytics_ref uuid;
ALTER TABLE reader_sessions ALTER COLUMN analytics_ref SET DEFAULT gen_random_uuid();

CREATE TABLE reader_events (
 event_id uuid PRIMARY KEY, event_time timestamptz NOT NULL DEFAULT now(),
 anonymous_id uuid NOT NULL, session_id uuid NOT NULL, user_id uuid REFERENCES reader_identities(id) ON DELETE SET NULL,
 event_name text NOT NULL, page_type text NOT NULL, work_id text NOT NULL, content_id text NOT NULL,
 source text NOT NULL, medium text NOT NULL, campaign text NOT NULL, device_type text NOT NULL,
 environment text NOT NULL, traffic_type text NOT NULL, milestone smallint NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX reader_events_signup ON reader_events(user_id) WHERE event_name='signup_complete';
CREATE INDEX reader_events_retention ON reader_events(event_time);
CREATE INDEX reader_events_reporting ON reader_events(environment,traffic_type,event_time);
CREATE UNIQUE INDEX reader_events_progress ON reader_events(session_id,work_id,content_id,event_name,milestone)
 WHERE event_name IN ('reading_start','reading_progress','chapter_complete','return_visit');

CREATE VIEW growth_membership_purchases AS
 SELECT p.*, 'membership'::text AS page_type, NULL::uuid AS session_id, NULL::uuid AS anonymous_id,
        NULL::text AS content_id, NULL::text AS work_id, NULL::text AS source, NULL::text AS medium,
        NULL::text AS campaign, NULL::text AS device_type, 'settlement'::text AS traffic_type,
        'production'::text AS environment
 FROM (
  SELECT 'alipay:' || id AS event_id,'membership_purchase'::text AS event_name,
         paid_at AS event_time,reader_id AS user_id,'CNY' AS currency,amount_fen::numeric/100 AS amount,
         refunded_at,starts_at,ends_at
  FROM reader_plan_orders WHERE paid_at IS NOT NULL
  UNION ALL
  SELECT 'store:' || transaction_id,'membership_purchase',purchased_at,reader_id,currency,
         price_milli::numeric/1000,revoked_at,starts_at,ends_at
  FROM reader_store_purchases WHERE lower(environment)='production'
 ) p;

-- Resolve anonymous portions of a single consenting session only when it has one account.
CREATE VIEW growth_reader_activity AS
 WITH eligible AS (
  SELECT * FROM reader_events WHERE environment='production' AND traffic_type='reader'
 ), identities AS (
  SELECT anonymous_id,session_id,min(user_id::text) AS account FROM eligible
  GROUP BY anonymous_id,session_id HAVING count(DISTINCT user_id)=1
 )
 SELECT e.*,coalesce('u:'||e.user_id::text,'u:'||i.account,'a:'||e.anonymous_id::text) AS reader_key
 FROM eligible e LEFT JOIN identities i USING(anonymous_id,session_id);

-- Aggregate first-touch attribution only. One row per channel and campaign.
WITH sessions AS (
 SELECT source, medium, campaign, session_id,
   min(event_time) FILTER (WHERE event_name='hero_impression') AS hero,
   min(event_time) FILTER (WHERE event_name='hero_chat_click') AS clicked,
   max(event_time) FILTER (WHERE event_name='chat_reply') AS replied,
   bool_or(event_name='share_card_preview') AS preview,
   bool_or(event_name='share_card_save') AS saved,
   bool_or(event_name='share_card_share') AS shared,
   bool_or(event_name='share_landing') AS landed,
   bool_or(event_name='share_first_turn') AS activated,
   min(event_time) FILTER (WHERE event_name='guest_trial_exhausted') AS exhausted,
   max(event_time) FILTER (WHERE event_name='signup_complete') AS signup,
   bool_or(event_name='community_click') AS community
 FROM growth_reader_activity
 WHERE event_time >= :'start'::timestamptz AND event_time < :'end'::timestamptz
 GROUP BY source, medium, campaign, session_id
)
SELECT source, medium, campaign, count(*) AS sessions,
 count(hero) AS impressions, count(clicked) AS hero_clicks,
 count(*) FILTER (WHERE replied >= clicked AND clicked >= hero) AS hero_activations,
 count(replied) AS chats, count(*) FILTER (WHERE preview AND replied IS NOT NULL) AS chat_previews,
 count(*) FILTER (WHERE saved) AS saves, count(*) FILTER (WHERE shared) AS shares,
 count(*) FILTER (WHERE landed) AS arrivals,
 count(*) FILTER (WHERE landed AND activated) AS activations,
 count(exhausted) AS exhausted, count(*) FILTER (WHERE signup >= exhausted) AS signups_after_trial,
 count(*) FILTER (WHERE community) AS community_clicks
FROM sessions GROUP BY source, medium, campaign ORDER BY sessions DESC;

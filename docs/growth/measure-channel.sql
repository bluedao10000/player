-- psql variables are supplied by the operator. This query exports only counts.
WITH topics(work, chapter, channel) AS (VALUES
  ('takopi-ona-2025', 'to-all-of-you', 'baidu'),
  ('naruto-tv-2002', 'survival-test', 'xiaohongshu'),
  ('cowboy-bebop-tv', 'ballad-of-fallen-angels', 'zhihu')
), selected AS (
  SELECT * FROM topics WHERE work = :'work'
), events AS (
  SELECT e.session_id, e.event_name, e.event_time
  FROM growth_reader_activity e JOIN selected s ON e.work_id = s.work AND e.content_id = s.chapter
  WHERE e.page_type = 'chapter' AND e.source = s.channel
    AND ((s.channel = 'baidu' AND e.medium = 'organic') OR
         (s.channel <> 'baidu' AND e.medium = 'social' AND e.campaign = 'first-readers'))
    AND e.event_name IN ('chapter_view', 'reading_start')
    AND e.event_time >= :'start'::timestamptz AND e.event_time < :'end'::timestamptz
), sessions AS (
  SELECT session_id, min(event_time) FILTER (WHERE event_name = 'chapter_view') AS arrival,
         max(event_time) FILTER (WHERE event_name = 'reading_start') AS reading
  FROM events GROUP BY session_id
)
SELECT json_build_object('action','measure','mode','live','run',:'run','work',s.work,
  'source','growth_reader_activity','start',:'start','end',:'end',
  'views',(SELECT count(arrival) FROM sessions),
  'reads',(SELECT count(*) FROM sessions WHERE reading >= arrival))
FROM selected s;

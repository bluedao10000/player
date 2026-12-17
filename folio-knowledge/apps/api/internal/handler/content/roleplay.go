package content

const regionalRoleplayQuery = `
WITH available AS (
    SELECT p.work,p.page, CASE WHEN $3='cn' AND p.body->'regions' ? 'jp' AND p.body ? 'jpPublishedAt'
      THEN jsonb_set(p.body,'{regions,cn}',p.body->'jpPublishedAt')
      ELSE p.body END AS body
    FROM knowledge_content_pages p WHERE p.work=$1 AND p.page LIKE 'roleplay/%'
),
target AS (
    SELECT p.work, p.body
    FROM available p
    JOIN knowledge_content_publications published ON published.work=p.work AND published.published
    WHERE p.work=$1 AND p.page='roleplay/'||$2 AND p.body->'regions'->>$3 IS NOT NULL
),
regional_episodes AS MATERIALIZED (
    SELECT p.body
    FROM available p JOIN target ON target.work=p.work
    WHERE p.page LIKE 'roleplay/%' AND (p.body->'regions'->>$3)::timestamptz <= statement_timestamp()
),
projection AS (
    SELECT target.body || jsonb_build_object('editorial',
        coalesce(nullif(target.body->'editorial','null'),'{}') || jsonb_build_object('followups', (
            SELECT coalesce(jsonb_agg(followup ORDER BY position),'[]')
            FROM jsonb_array_elements(nullif(target.body#>'{editorial,followups}','null')) WITH ORDINALITY AS refs(followup,position)
            WHERE EXISTS (
                SELECT FROM regional_episodes earlier
                WHERE earlier.body->>'chapter'=followup->>'chapter'
                  AND earlier.body->>'revision'=followup->>'revision'
                  AND (earlier.body->>'episode')::integer < (target.body->>'episode')::integer
            )
        ))
    ) AS body,
    CASE WHEN $4 THEN EXISTS (
        SELECT FROM regional_episodes later
        WHERE (later.body->>'episode')::integer > (target.body->>'episode')::integer
        AND (
            (later.body->>'episode')::integer = (target.body->>'episode')::integer + 1
            OR EXISTS (
                SELECT FROM jsonb_array_elements(nullif(later.body#>'{editorial,followups}','null')) AS refs(followup)
                WHERE followup->>'chapter'=$2
            )
        )
    ) ELSE false END AS guesses_closed
    FROM target
)
SELECT CASE WHEN $4 THEN jsonb_build_object('publication',body,'guessesClosed',guesses_closed)
    ELSE body END FROM projection`

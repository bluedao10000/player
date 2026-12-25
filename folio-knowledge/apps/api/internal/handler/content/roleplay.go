package content

import _ "embed"

// Reviewed links between an indirect speech report and its listener.
// Match the entire paragraph, including the pronoun antecedent. Only the
// selected excerpt is carried into an otherwise empty knowledge list.
//
//go:embed heard_bindings.json
var heardBindings string

const regionalRoleplayQuery = `
WITH available AS (
    SELECT p.work,p.page, CASE WHEN $3='cn' AND p.body->'regions' ? 'jp' AND p.body ? 'jpPublishedAt'
      THEN jsonb_set(p.body,'{regions,cn}',p.body->'jpPublishedAt')
      ELSE p.body END AS body
    FROM knowledge_content_pages p WHERE p.work=$1 AND p.page LIKE 'roleplay/%'
),
published_target AS (
    SELECT p.work, p.body, $5::jsonb -> ($1 || '/' || $2) AS link
    FROM available p
    JOIN knowledge_content_publications published ON published.work=p.work AND published.published
    WHERE p.work=$1 AND p.page='roleplay/'||$2 AND p.body->'regions'->>$3 IS NOT NULL
),
target AS (
    SELECT p.work, CASE WHEN link IS NOT NULL
      AND p.body->'revision'=link->'revision' AND p.body->'episode'=link->'episode'
      AND p.body->>'work'=$1 AND p.body->>'chapter'=$2
      AND (p.body->'regions'->>$3)::timestamptz <= statement_timestamp()
      AND jsonb_typeof(p.body->'scenes')='array' AND p.body->'scenes'<>'[]'::jsonb
      AND strpos(link->>'paragraph',nullif(link->>'report','')) > 0
      AND EXISTS (
        SELECT FROM knowledge_content_pages g
        WHERE g.work=p.work AND g.page='chapter/'||$2
          AND g.body->>'content_kind'='editorial_guide'
          AND g.body#>>'{chapter,read_state}'='readable' AND g.body#>>'{chapter,slug}'=$2
          AND g.body#>'{chapter,episode}'=link->'episode'
          AND g.body->'blocks' @> jsonb_build_array(jsonb_build_object('key',link->'block','text',link->'paragraph'))
      )
      THEN jsonb_set(p.body,'{scenes}',(
        SELECT jsonb_agg(CASE WHEN scene @> (link->'scene')
          AND coalesce(scene->>'knowledge','[]')='[]'
          THEN scene || jsonb_build_object('knowledge',jsonb_build_array(
            jsonb_strip_nulls(jsonb_build_object('kind','heard','text',link->>'report','source',link->>'source'))))
          ELSE scene END ORDER BY n)
        FROM jsonb_array_elements(p.body->'scenes') WITH ORDINALITY AS scenes(scene,n)
      ))
      ELSE p.body END AS body
    FROM published_target p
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

CREATE TABLE knowledge_episode_drafts (
    work text NOT NULL,
    chapter text NOT NULL,
    revision bigint NOT NULL CHECK (revision > 0),
    body jsonb NOT NULL CHECK (jsonb_typeof(body) = 'object'),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (work, chapter)
);

CREATE TABLE knowledge_episode_revisions (
    work text NOT NULL REFERENCES knowledge_content_publications(work),
    chapter text NOT NULL,
    revision bigint NOT NULL CHECK (revision > 0),
    draft_revision bigint CHECK (draft_revision > 0),
    href text NOT NULL,
    publication jsonb CHECK (jsonb_typeof(publication) = 'object'),
    released_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (work, chapter, revision),
    CHECK ((publication IS NULL) = (draft_revision IS NULL))
);

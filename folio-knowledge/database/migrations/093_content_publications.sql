CREATE TABLE knowledge_content_publications (
    work text PRIMARY KEY,
    revision bigint NOT NULL CHECK (revision > 0),
    digest text NOT NULL,
    published boolean NOT NULL,
    home_position integer,
    home jsonb,
    discovery jsonb,
    sitemap jsonb,
    CHECK (published = (sitemap IS NOT NULL)),
    CHECK (
        (home_position IS NULL AND home IS NULL AND discovery IS NULL) OR
        (published AND home_position IS NOT NULL AND home IS NOT NULL AND discovery IS NOT NULL)
    )
);

CREATE TABLE knowledge_content_pages (
    work text NOT NULL REFERENCES knowledge_content_publications(work),
    page text NOT NULL,
    body jsonb NOT NULL,
    PRIMARY KEY (work, page)
);

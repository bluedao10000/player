ALTER TABLE knowledge_content_pages ADD COLUMN first_cn_published_at timestamptz;

-- Project the first domestic release time onto the reader snapshot in the
-- publishing transaction. The content reader needs no access to revision history.
CREATE FUNCTION knowledge_set_first_cn_publication() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.first_cn_published_at := NULL;
    IF NEW.page LIKE 'roleplay/%' AND NEW.body->'regions' ? 'cn' THEN
        SELECT min(r.released_at) INTO NEW.first_cn_published_at
        FROM knowledge_episode_revisions r
        WHERE r.work=NEW.work AND r.chapter=NEW.body->>'chapter'
          AND r.publication->'regions' ? 'cn';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER knowledge_content_pages_cn_release
    BEFORE INSERT OR UPDATE OF body ON knowledge_content_pages
    FOR EACH ROW EXECUTE FUNCTION knowledge_set_first_cn_publication();

UPDATE knowledge_content_pages SET body=body WHERE page LIKE 'roleplay/%';

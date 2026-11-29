-- P1 设计附件（基线 3764ed1）。未注册为迁移，禁止作为部署脚本执行。
-- 只新增封存图的五张表；不修改旧表，不含 P2 蓝图或发布头。
-- PostgreSQL 17；Go 负责源清单、内容摘要、证据和身份绑定的语义校验。

CREATE TABLE wg_versions (
    graph_version uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    work_id uuid NOT NULL,
    world_key text NOT NULL CHECK (length(world_key) <= 64 AND world_key ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    edition_slug text NOT NULL CHECK (length(edition_slug) <= 64 AND edition_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    source_version_id bigint NOT NULL,
    source_world_revision bigint NOT NULL CHECK (source_world_revision > 0),
    through_episode integer NOT NULL CHECK (through_episode BETWEEN 1 AND 5),
    source_manifest jsonb NOT NULL CHECK (jsonb_typeof(source_manifest) = 'object'),
    source_sha256 text NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
    graph_sha256 text NOT NULL CHECK (graph_sha256 ~ '^[0-9a-f]{64}$'),
    idempotency_key uuid NOT NULL,
    request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
    sealed_by text NOT NULL CHECK (btrim(sealed_by) <> ''),
    sealed_at timestamptz,
    FOREIGN KEY (work_id, source_version_id) REFERENCES world_releases (work_id, version_id),
    UNIQUE (edition_slug, world_key, idempotency_key)
);

CREATE TABLE wg_entities (
    graph_version uuid NOT NULL REFERENCES wg_versions (graph_version),
    entity_id text NOT NULL CHECK (length(entity_id) <= 80 AND entity_id ~ '^(character|place|event):[a-z0-9]+(-[a-z0-9]+)*$'),
    label text NOT NULL CHECK (length(label) <= 120 AND btrim(label) <> ''),
    first_episode integer NOT NULL CHECK (first_episode BETWEEN 1 AND 5),
    source_binding jsonb NOT NULL CHECK (jsonb_typeof(source_binding) = 'object'),
    PRIMARY KEY (graph_version, entity_id)
);

CREATE TABLE wg_facts (
    graph_version uuid NOT NULL REFERENCES wg_versions (graph_version),
    fact_id text NOT NULL CHECK (length(fact_id) <= 64 AND fact_id ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    subject_id text NOT NULL,
    predicate text NOT NULL,
    object_id text NOT NULL,
    role text,
    place_match text,
    episode integer NOT NULL CHECK (episode BETWEEN 1 AND 5),
    origin_class text NOT NULL DEFAULT 'DERIVED' CHECK (origin_class = 'DERIVED'),
    PRIMARY KEY (graph_version, fact_id),
    FOREIGN KEY (graph_version, subject_id) REFERENCES wg_entities (graph_version, entity_id),
    FOREIGN KEY (graph_version, object_id) REFERENCES wg_entities (graph_version, entity_id),
    UNIQUE NULLS NOT DISTINCT (graph_version, subject_id, predicate, object_id, episode, role),
    CHECK (
      (predicate = 'occurs_at' AND starts_with(subject_id, 'event:') AND starts_with(object_id, 'place:')
       AND role IS NULL AND place_match IS NOT NULL AND place_match IN ('primary_scene', 'reviewed_same_place'))
      OR
      (predicate = 'participates_in' AND starts_with(subject_id, 'character:') AND starts_with(object_id, 'event:')
       AND place_match IS NULL AND role IS NOT NULL AND role IN ('participant', 'giver', 'recipient'))
    )
);
CREATE INDEX wg_facts_slice ON wg_facts (graph_version, episode, fact_id);
CREATE INDEX wg_facts_by_object ON wg_facts (graph_version, object_id, predicate, episode);

CREATE TABLE wg_evidence (
    graph_version uuid NOT NULL REFERENCES wg_versions (graph_version),
    evidence_id text NOT NULL CHECK (length(evidence_id) <= 64 AND evidence_id ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    kind text NOT NULL,
    episode integer NOT NULL CHECK (episode BETWEEN 1 AND 5),
    chapter_slug text NOT NULL CHECK (length(chapter_slug) <= 64 AND chapter_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    scene_slug text CHECK (length(scene_slug) <= 64 AND scene_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    block_key text CHECK (length(block_key) <= 128 AND btrim(block_key) <> ''),
    anchor text CHECK (length(anchor) <= 128 AND anchor ~ '^passage-[a-z0-9]+(-[a-z0-9]+)*$'),
    quote text CHECK (length(quote) <= 200 AND btrim(quote) <> ''),
    payload_sha256 text NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
    href text NOT NULL CHECK (length(href) <= 512 AND href LIKE '/work/%'),
    PRIMARY KEY (graph_version, evidence_id),
    CHECK (
      (kind = 'reader_passage' AND block_key IS NOT NULL AND quote IS NOT NULL AND scene_slug IS NULL)
      OR
      (kind = 'published_scene' AND scene_slug IS NOT NULL AND block_key IS NULL AND anchor IS NULL AND quote IS NULL)
    )
);

CREATE TABLE wg_citations (
    graph_version uuid NOT NULL,
    fact_id text NOT NULL,
    evidence_id text NOT NULL,
    PRIMARY KEY (graph_version, fact_id, evidence_id),
    FOREIGN KEY (graph_version, fact_id) REFERENCES wg_facts (graph_version, fact_id),
    FOREIGN KEY (graph_version, evidence_id) REFERENCES wg_evidence (graph_version, evidence_id)
);
CREATE INDEX wg_citations_by_evidence ON wg_citations (graph_version, evidence_id, fact_id);

-- 一次事务内写根与子项、再封存。封存后拒绝追加、覆盖和删除，不保留半成品。
CREATE FUNCTION wg_guard_child() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    root_sealed_at timestamptz;
BEGIN
    IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION 'wg child rows are append-only' USING ERRCODE = '23514';
    END IF;
    SELECT sealed_at INTO root_sealed_at FROM wg_versions
      WHERE graph_version = NEW.graph_version FOR UPDATE;
    IF NOT FOUND OR root_sealed_at IS NOT NULL THEN
        RAISE EXCEPTION 'wg version absent or sealed' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER wg_entities_guard BEFORE INSERT OR UPDATE OR DELETE ON wg_entities
  FOR EACH ROW EXECUTE FUNCTION wg_guard_child();
CREATE TRIGGER wg_facts_guard BEFORE INSERT OR UPDATE OR DELETE ON wg_facts
  FOR EACH ROW EXECUTE FUNCTION wg_guard_child();
CREATE TRIGGER wg_evidence_guard BEFORE INSERT OR UPDATE OR DELETE ON wg_evidence
  FOR EACH ROW EXECUTE FUNCTION wg_guard_child();
CREATE TRIGGER wg_citations_guard BEFORE INSERT OR UPDATE OR DELETE ON wg_citations
  FOR EACH ROW EXECUTE FUNCTION wg_guard_child();

CREATE FUNCTION wg_guard_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'wg versions are not deleted' USING ERRCODE = '23514';
    ELSIF TG_OP = 'INSERT' THEN
        IF NEW.sealed_at IS NOT NULL THEN
            RAISE EXCEPTION 'wg version must start unsealed' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
    END IF;
    IF OLD.sealed_at IS NOT NULL OR NEW.sealed_at IS NULL
       OR (to_jsonb(NEW) - 'sealed_at') IS DISTINCT FROM (to_jsonb(OLD) - 'sealed_at') THEN
        RAISE EXCEPTION 'wg version may only be sealed once' USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM wg_facts f WHERE f.graph_version = NEW.graph_version)
       OR EXISTS (
           SELECT 1 FROM wg_facts f
           JOIN wg_entities s ON (s.graph_version, s.entity_id) = (f.graph_version, f.subject_id)
           JOIN wg_entities o ON (o.graph_version, o.entity_id) = (f.graph_version, f.object_id)
           WHERE f.graph_version = NEW.graph_version AND (
             f.episode > NEW.through_episode OR f.episode < greatest(s.first_episode, o.first_episode)
             OR (f.predicate = 'occurs_at' AND f.episode <> s.first_episode)
             OR (f.predicate = 'participates_in' AND f.episode <> o.first_episode)
             OR NOT EXISTS (SELECT 1 FROM wg_citations c
                            WHERE (c.graph_version, c.fact_id) = (f.graph_version, f.fact_id))
           )
       ) OR EXISTS (
           SELECT 1 FROM wg_citations c
           JOIN wg_facts f USING (graph_version, fact_id)
           JOIN wg_evidence e USING (graph_version, evidence_id)
           WHERE c.graph_version = NEW.graph_version AND e.episode <> f.episode
       ) OR EXISTS (
           SELECT 1 FROM wg_entities n WHERE n.graph_version = NEW.graph_version
              AND (n.first_episode > NEW.through_episode OR NOT EXISTS (
                SELECT 1 FROM wg_facts f WHERE f.graph_version = n.graph_version
                   AND (f.subject_id = n.entity_id OR f.object_id = n.entity_id)
              ))
       ) OR EXISTS (
           SELECT 1 FROM wg_evidence e WHERE e.graph_version = NEW.graph_version
              AND NOT EXISTS (SELECT 1 FROM wg_citations c
                           WHERE (c.graph_version, c.evidence_id) = (e.graph_version, e.evidence_id))
       ) THEN
        RAISE EXCEPTION 'wg graph lacks an in-scope evidence closure' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER wg_versions_guard BEFORE INSERT OR UPDATE OR DELETE ON wg_versions
  FOR EACH ROW EXECUTE FUNCTION wg_guard_version();

CREATE FUNCTION wg_require_sealed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM wg_versions
                   WHERE graph_version = NEW.graph_version AND sealed_at IS NOT NULL) THEN
        RAISE EXCEPTION 'wg version must be complete at commit' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER wg_versions_require_sealed AFTER INSERT ON wg_versions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION wg_require_sealed();

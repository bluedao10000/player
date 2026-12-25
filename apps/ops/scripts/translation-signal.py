"""Coalesce confirmed releases. The translation runner only consumes a digest."""
import hashlib
import os
import subprocess
from pathlib import Path


def signal(directory, published):
    manifest = directory / "public" / "editions.json"
    if not manifest.is_file():
        return
    payload = hashlib.sha256(manifest.read_bytes() + b"\n" + published).hexdigest()
    target = directory / "translation.signal"
    if target.is_file() and target.read_text().strip() == payload:
        return
    pending = directory / "translation.signal.tmp"
    pending.write_text(payload + "\n")
    os.replace(pending, target)


if __name__ == "__main__":
    # Exclude lease and retry bookkeeping. Never export private drafts or reader data.
    statement = """
        select id, md5(jsonb_build_array(value->'work',value->'chapter',
          value->'externalEpisodeId',value->'releaseRevision',value->'summary',
          value->'status',value->'hasCatalogueCopy')::text)
        from discovery.tasks where mode='active' and value->>'kind'='episode'
        and (value->>'status'='published' or value->>'hasCatalogueCopy'='true')
        order by id
    """
    rows = subprocess.check_output([
        "docker", "exec", "-i", os.environ["OPS_DB_CONTAINER"], "psql", "-XAtq",
        "-v", "ON_ERROR_STOP=1", "-U", os.environ["OPS_DB_USER"], "-d", os.environ["OPS_DB_NAME"],
    ], input=statement.encode(), timeout=20)
    signal(Path(__file__).resolve().parent, rows)

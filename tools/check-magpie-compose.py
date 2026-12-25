"""Validate the opt-in deployment overlays without a Docker daemon or live credentials."""

import json
import os
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
COMPOSE = [os.environ["COMPOSE_BIN"]] if os.getenv("COMPOSE_BIN") else ["docker", "compose"]


def check(directory, service, env):
    command = [*COMPOSE, "--profile", "*", "-f", "compose.yaml", "-f", "compose.magpie.yaml",
               "config", "--format", "json"]
    missing = {key: value for key, value in env.items() if key != "MAGPIE_ENV_FILE"}
    failure = subprocess.run(command, cwd=directory, env=missing, capture_output=True)
    if not failure.returncode or b"MAGPIE_ENV_FILE" not in failure.stderr:
        raise RuntimeError(f"{service} should require an explicit gateway file")
    config = json.loads(subprocess.check_output(command, cwd=directory, env=env))
    for name, spec in config["services"].items():
        values = spec.get("environment", {})
        if name != service:
            if "MAGPIE_API_KEY" in values:
                raise RuntimeError(f"{name} unexpectedly received gateway credentials")
            continue
        required = {"CONTENT_AI_MODE": "magpie-only", "MAGPIE_API_KEY": "example",
                    "MAGPIE_BASE_URL": "https://gateway.example/v1",
                    "MAGPIE_CONTENT_MODEL": "codex/fixture", "OPENAI_API_KEY": "",
                    "RESEARCH_OPENAI_API_KEY": "", "CONTENT_AI_API_KEY": "",
                    "EXPLORATION_MODEL_API_KEY": "", "BUSINESS_SETTING": "preserved"}
        required["MATCH_AI_API_KEY" if name == "api" else "EDITOR_ROLEPLAY_MODEL_API_KEY"] = ""
        if any(values.get(k) != v for k, v in required.items()) or "LEGACY_PROVIDER" in values:
            raise RuntimeError(f"unexpected {service} environment")
    if service not in config["services"]:
        raise RuntimeError(f"{service} not found")
    print(f"{service} gateway configuration passed")


def check_private_agent(env):
    command = [*COMPOSE, "-f", "compose.yaml", "-f", "compose.agent.yaml", "config", "--format", "json"]
    directory = ROOT / "deploy/origin"
    for key in ("FOLIO_AGENT_AUTH_FILE", "MAGPIE_ENV_FILE"):
        missing = {name: value for name, value in env.items() if name != key}
        failure = subprocess.run(command, cwd=directory, env=missing, capture_output=True)
        if not failure.returncode or key.encode() not in failure.stderr:
            raise RuntimeError(f"agent should require {key}")
    services = json.loads(subprocess.check_output(command, cwd=directory, env=env))["services"]
    api, agent = services["api"], services["inference"]
    client = api["environment"]
    if (client.get("CONTENT_AI_MODE") != "agent" or client.get("FOLIO_AGENT_URL") != "http://127.0.0.1:4326"
            or client.get("BUSINESS_SETTING") != "preserved" or client.get("OPENAI_API_KEY")
            or "LEGACY_PROVIDER" in client):
        raise RuntimeError("API must only route to the private Agent")
    gateway = agent["environment"]
    if (agent.get("network_mode") != "service:api" or agent.get("ports") or agent.get("volumes")
            or gateway.get("CONTENT_AI_MODE") != "magpie-only" or gateway.get("MAGPIE_API_KEY") != "example"
            or gateway.get("FOLIO_AGENT_LISTEN") != "127.0.0.1:4326"
            or any(key in gateway for key in ("DATABASE_URL", "BUSINESS_SETTING", "PGPASSWORD"))):
        raise RuntimeError("Agent must have a private listener, no database and only Magpie credentials")
    for name, service in services.items():
        values = service.get("environment", {})
        if name != "inference" and values.get("MAGPIE_API_KEY"):
            raise RuntimeError(f"{name} unexpectedly received a gateway key")
        if (name in {"api", "inference"}) != bool(values.get("FOLIO_AGENT_TOKEN")):
            raise RuntimeError(f"invalid RPC authorization configuration for {name}")
    print("Private Guangzhou Agent isolation passed")


with tempfile.TemporaryDirectory() as temp:
    root = Path(temp)
    business, gateway, legacy, blank = [root / n for n in ("business", "gateway", "legacy", "blank")]
    business.write_text("CONTENT_AI_MODE=direct\nOPENAI_API_KEY=example\nBUSINESS_SETTING=preserved\n")
    gateway.write_text("MAGPIE_BASE_URL=https://gateway.example/v1\nMAGPIE_CONTENT_MODEL=codex/fixture\nMAGPIE_API_KEY=example\n")
    legacy.write_text("LEGACY_PROVIDER=unused\n")
    blank.touch()
    env = dict(PATH=os.environ["PATH"], HOME=str(root), COMPOSE_DISABLE_ENV_FILE="1",
               POSTGRES_PASSWORD="local-test-only", PUBLIC_HOST="example.org",
               READER_DB="test", READER_USER="test", KNOWLEDGE_OPS_ENV_FILE=str(business),
               READER_ENV_FILE=str(business), CONTENT_MODEL_ENV_FILE=str(legacy),
               MAGPIE_ENV_FILE=str(gateway), PUBLISH_SSH_DIR=temp, SENDER_ENV_FILE=str(blank),
               RELEASE_ENV_FILE=str(blank), IMAGE_ENV_FILE=str(blank), R2_IMAGE_ENV_FILE=str(blank),
               PG_VOLUME="pg", READER_ARCHIVE_VOLUME="reader", PRODUCTION_ARCHIVE_VOLUME="production",
               IMAGE_VOLUME="img", ORIGIN_EDGE_NETWORK="edge", ORIGIN_EDGE_BRIDGE_IP="192.0.2.1")
    check(ROOT / "deploy/origin", "api", env)
    check(ROOT / "deploy/content", "ops", env)
    auth = root / "auth"
    auth.write_text("FOLIO_AGENT_TOKEN=example\nFOLIO_AGENT_REVISION=test\n")
    check_private_agent({**env, "FOLIO_AGENT_AUTH_FILE": str(auth)})

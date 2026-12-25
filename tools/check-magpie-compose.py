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


def check_legacy_settings(services):
    for name, service in services.items():
        values = service.get("environment", {})
        if "stale-provider" in values.values():
            raise RuntimeError(f"{name} inherited a stale model credential or adapter")
    image = services["image"]["environment"]
    if image.get("IMAGE_API_TOKEN") != "image-only" or image.get("IMAGE_AI_WORKERS") != "0":
        raise RuntimeError("The image service must retain asset access without inference workers")


def check_private_agent(env):
    command = [*COMPOSE, "-f", "compose.yaml", "-f", "compose.agent.yaml", "config", "--format", "json"]
    directory = ROOT / "deploy/origin"
    for key in ("FOLIO_AGENT_AUTH_FILE", "MAGPIE_ENV_FILE"):
        missing = {name: value for name, value in env.items() if name != key}
        failure = subprocess.run(command, cwd=directory, env=missing, capture_output=True)
        if not failure.returncode or key.encode() not in failure.stderr:
            raise RuntimeError(f"agent should require {key}")
    services = json.loads(subprocess.check_output(command, cwd=directory, env=env))["services"]
    check_legacy_settings(services)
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


def check_ops(env):
    command = [*COMPOSE, "--profile", "*", "-f", "compose.yaml", "-f", "compose.agent.yaml",
               "-f", "compose.ops.yaml", "config", "--format", "json"]
    directory = ROOT / "deploy/origin"
    for key in ("FOLIO_CONTENT_DB_FILE", "FOLIO_OPS_ENV_FILE", "FOLIO_AGENT_OPS_AUTH_FILE",
                "MAGPIE_IMAGE_MODEL", "KNOWLEDGE_EDITOR_TOKEN", "KNOWLEDGE_DISCOVERY_TOKEN",
                "FOLIO_PREVIEW_TOKEN", "PLAYER_METRICS_TOKEN", "OPS_ORIGIN"):
        missing = {name: value for name, value in env.items() if name != key}
        failure = subprocess.run(command, cwd=directory, env=missing, capture_output=True)
        if not failure.returncode or key.encode() not in failure.stderr:
            raise RuntimeError(f"Ops overlay should require {key}")
    services = json.loads(subprocess.check_output(command, cwd=directory, env=env))["services"]
    check_legacy_settings(services)
    api, ops = services["api"], services["ops"]
    ports = api.get("ports", [])
    if (len(ports) != 1 or ports[0].get("host_ip") != "127.0.0.1"
            or ports[0]["published"] != "4327" or ports[0]["target"] != 3000
            or ops.get("network_mode") != "service:api" or ops.get("ports")
            or services["inference"].get("ports")
            or services["inference"].get("network_mode") != "service:api"):
        raise RuntimeError("Only the host proxy should receive the Ops port")
    if Path(ops["build"]["context"]) != ROOT / "apps/ops":
        raise RuntimeError("Ops must use its isolated npm lockfile and Docker context")
    credentials = {
        "FOLIO_AGENT_TOKEN": {"api", "inference"},
        "FOLIO_AGENT_OPS_TOKEN": {"ops", "inference"},
        "MAGPIE_API_KEY": {"inference"}, "MAGPIE_IMAGE_MODEL": {"inference"},
        "CONTENT_DATABASE_URL": {"api"}, "CONTENT_PUBLISH_DATABASE_URL": {"api"},
        "OPS_ACCESS_TOKEN": {"ops"}, "R2_SECRET_ACCESS_KEY": {"ops"},
    }
    for key in ("KNOWLEDGE_EDITOR_TOKEN", "KNOWLEDGE_DISCOVERY_TOKEN",
                "FOLIO_PREVIEW_TOKEN", "PLAYER_METRICS_TOKEN"):
        credentials[key] = {"ops", "api"}
    for key, owners in credentials.items():
        values = {name: spec.get("environment", {}).get(key) for name, spec in services.items()}
        if {name for name, value in values.items() if value} != owners or len({values[n] for n in owners}) != 1:
            raise RuntimeError(f"unexpected Ops credential scope for {key}")
    client, gateway, workbench = (services[name]["environment"] for name in ("api", "inference", "ops"))
    if (client["CONTENT_AI_MODE"] != "agent" or client["FOLIO_CONTENT_READ_MODE"] != "embedded"
            or client.get("OPENAI_API_KEY") or "LEGACY_PROVIDER" in client
            or any(workbench.get(key) for key in ("OPENAI_API_KEY", "GEMINI_API_KEY", "CONTENT_ROLEPLAY_TOKEN",
                                                   "CONTENT_RELEASE_DATABASE_URL", "PGPASSWORD"))
            or client["FOLIO_CONTENT_WRITE_MODE"] != "embedded" or client["KNOWLEDGE_OPS_LISTEN"] != "127.0.0.1:4325"
            or gateway["CONTENT_AI_MODE"] != "magpie-only" or "DATABASE_URL" in gateway
            or gateway["FOLIO_AGENT_TOKEN"] == gateway["FOLIO_AGENT_OPS_TOKEN"]):
        raise RuntimeError("Ops must preserve private Reader and Agent isolation")
    required = {
        "FOLIO_AGENT_OPS_URL": "http://127.0.0.1:4326", "FOLIO_OPS_READ_MODE": "api",
        "CONTENT_API_URL": "http://127.0.0.1:4311", "KNOWLEDGE_OPS_URL": "http://127.0.0.1:4325",
        "FOLIO_PREVIEW_URL": "http://127.0.0.1:4311/api/internal/ops/roleplay-preview",
        "PLAYER_METRICS_URL": "http://127.0.0.1:4311/api/internal/ops/pack-metrics",
        "DATABASE_URL": "postgresql://ops-only", "OPS_DEMO": "0", "OPS_DISCOVERY_MODE": "off",
        "OPS_JAPAN_AUTO": "0", "OPS_DISCOVERY_MAIL_ENABLED": "0", "CRON_SECRET": "",
    }
    if workbench.get("FOLIO_AGENT_OPS_TOKEN") != "ops-configuration-fixture-1234567890":
        raise RuntimeError("Ops must use its dedicated RPC credential")
    if any(workbench.get(key) != value for key, value in required.items()):
        raise RuntimeError("Ops must use the private API with scheduling disabled")
    print("Private Ops, local reverse proxy and credential isolation passed")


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
    # Simulate upgrading reused service files. The older standalone overlays
    # above keep their own configuration and are never given the new defaults.
    provider_keys = (
        "OPENAI_API_KEY", "RESEARCH_OPENAI_API_KEY", "CONTENT_AI_API_KEY", "EXPLORATION_MODEL_API_KEY",
        "MATCH_AI_API_KEY", "EDITOR_ROLEPLAY_MODEL_API_KEY", "TYPESAFE_API_KEY", "DEEPSEEK_API_KEY",
        "QIANWEN_API_KEY", "QIANWEN_TOKEN_PLAN_API_KEY", "ARK_API_KEY", "VISION_AI_API_KEY", "MEDIA_AI_API_KEY",
        "GEMINI_API_KEY", "GOOGLE_API_KEY", "MAGPIE_STAGING_API_KEY", "FOLIO_HARNESS_STAGING_API_KEY",
        "MAGPIE_R2_IMAGE_BASE_URL", "MAGPIE_R2_TASK_DIR",
    )
    stale = "".join(f"{key}=stale-provider\n" for key in provider_keys)
    gateway.write_text(gateway.read_text() + stale + "FOLIO_AGENT_OPS_TOKEN=stale-provider\nMAGPIE_IMAGE_MODEL=stale-provider\n")
    stale += "".join(f"{key}=stale-provider\n" for key in (
        "MAGPIE_API_KEY", "MAGPIE_BASE_URL", "MAGPIE_CONTENT_MODEL", "MAGPIE_IMAGE_MODEL",
        "FOLIO_AGENT_TOKEN", "FOLIO_AGENT_OPS_TOKEN",
    ))
    business.write_text("CONTENT_AI_MODE=direct\nBUSINESS_SETTING=preserved\n" + stale)
    image = root / "image"
    image.write_text("IMAGE_API_TOKEN=image-only\n" + stale)
    env.update(IMAGE_ENV_FILE=str(image), SENDER_ENV_FILE=str(image), R2_IMAGE_ENV_FILE=str(image))
    auth = root / "auth"
    auth.write_text("FOLIO_AGENT_TOKEN=reader-configuration-fixture-12345678\nFOLIO_AGENT_REVISION=test\n")
    env["FOLIO_AGENT_AUTH_FILE"] = str(auth)
    check_private_agent(env)
    ops_auth, content, ops = root / "ops-auth", root / "content", root / "ops"
    ops_auth.write_text("FOLIO_AGENT_OPS_TOKEN=ops-configuration-fixture-1234567890\n")
    content.write_text("CONTENT_DATABASE_URL=postgresql://read-only\nCONTENT_PUBLISH_DATABASE_URL=postgresql://publisher\n")
    ops.write_text("DATABASE_URL=postgresql://ops-only\nOPS_ACCESS_TOKEN=fixture-ops\nR2_SECRET_ACCESS_KEY=fixture-r2\n"
                   "CRON_SECRET=old-scheduler\nOPS_DISCOVERY_MODE=active\nOPS_JAPAN_AUTO=1\nOPS_DISCOVERY_MAIL_ENABLED=1\n" + stale)
    check_ops(dict(env, FOLIO_AGENT_OPS_AUTH_FILE=str(ops_auth), FOLIO_CONTENT_DB_FILE=str(content),
                   FOLIO_OPS_ENV_FILE=str(ops), OPS_ORIGIN="https://ops.example.org", MAGPIE_IMAGE_MODEL="codex/fixture-image",
                   KNOWLEDGE_EDITOR_TOKEN="editor", KNOWLEDGE_DISCOVERY_TOKEN="discovery",
                   FOLIO_PREVIEW_TOKEN="preview", PLAYER_METRICS_TOKEN="metrics"))

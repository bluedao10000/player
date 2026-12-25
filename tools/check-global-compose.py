#!/usr/bin/env python3
"""Check the international origin with synthetic settings. No daemon or real .env needed."""
import json
import os
from pathlib import Path
import subprocess
import tempfile


ROOT = Path(__file__).resolve().parents[1]
COMPOSE = [os.environ["COMPOSE_BIN"]] if os.getenv("COMPOSE_BIN") else ["docker", "compose"]
STACK = ROOT / "deploy/global/compose.yaml"


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def render(env, profile="", missing=""):
    command = [*COMPOSE, "--env-file", os.devnull, "-f", str(STACK)]
    if profile:
        command.extend(["--profile", profile])
    result = subprocess.run([*command, "config", "--format", "json"], env=env, cwd=ROOT,
                            capture_output=True, text=True, timeout=30)
    if missing:
        require(result.returncode and missing in result.stderr, f"missing {missing} must be rejected")
        return
    require(result.returncode == 0, "compose config failed: " + result.stderr)
    require("cn-sentinel" not in result.stdout, "inherited credentials reached the Global stack")
    config = json.loads(result.stdout)
    require(config["name"] == "folio-global-origin", "Global project must be separate")
    return config["services"]


def check_stack(env):
    require(not render(env), "no Global services may start by default")
    services = render(env, "global")
    builds = {"api": "apps/api/Dockerfile", "reader-api": "apps/web/sites/global/Dockerfile",
              "inference": "apps/agent/Inference.Dockerfile"}
    require(services.keys() == builds.keys(), "unexpected Global runtime services")
    ports = {"api": ("4322", 4311), "reader-api": ("4330", 4310)}
    for name, service in services.items():
        build = service["build"]
        require(Path(build["context"]).resolve() == ROOT and build["dockerfile"] == builds[name]
                and (ROOT / builds[name]).is_file() and not build.get("args"), f"unexpected {name} build")
        require(service["read_only"] and "ALL" in service["cap_drop"]
                and "no-new-privileges:true" in service["security_opt"], f"unsafe {name} permissions")
        exposed = service.get("ports", [])
        if name in ports:
            require(len(exposed) == 1 and exposed[0]["host_ip"] == "127.0.0.1"
                    and (str(exposed[0]["published"]), exposed[0]["target"]) == ports[name],
                    f"unexpected {name} listener")
        else:
            require(not exposed and service["network_mode"] == "service:api", "inference must be private")
        settings = service["environment"]
        require(not (settings.keys() & {"DATABASE_URL", "CONTENT_DATABASE_URL", "FOLIO_CONTENT_WRITE_MODE",
                                        "OPENAI_API_KEY", "CONTENT_AI_API_KEY", "EXPLORATION_MODEL_API_KEY",
                                        "FOLIO_AGENT_OPS_TOKEN", "KNOWLEDGE_ADMIN_TOKEN"}),
                f"forbidden setting in {name}")
        require(("GLOBAL_DATABASE_URL" in settings) == (name == "api")
                and ("FOLIO_AGENT_TOKEN" in settings) == (name in {"api", "inference"})
                and ("MAGPIE_API_KEY" in settings) == (name == "inference")
                and ("GLOBAL_RELAY_SECRET" in settings) == (name == "reader-api"),
                f"incorrect secret scope in {name}")
    api, relay, agent = (services[name]["environment"] for name in builds)
    require(api["FOLIO_MARKET"] == "global" and api["GLOBAL_DATABASE_URL"] == env["GLOBAL_DATABASE_URL"]
            and api["KNOWLEDGE_VERIFY_SCHEMA_ONLY"] == "true" and not api["FOLIO_CONTENT_READ_MODE"]
            and not api["GLOBAL_CONTENT_DATABASE_URL"], "unexpected Global database access")
    require(api["CONTENT_AI_MODE"] == "agent" and api["FOLIO_AGENT_URL"] == "http://127.0.0.1:4326"
            and api["FOLIO_AGENT_READER_LANE"] == "reader-global" and not api["FOLIO_AGENT_READER_GLOBAL_URL"]
            and api["FOLIO_AGENT_TOKEN"] == agent["FOLIO_AGENT_TOKEN"] == env["GLOBAL_AGENT_TOKEN"]
            and api["FOLIO_AGENT_REVISION"] == agent["FOLIO_AGENT_REVISION"] == env["GLOBAL_AGENT_REVISION"]
            and agent["CONTENT_AI_MODE"] == "magpie-only" and agent["FOLIO_AGENT_LISTEN"] == "127.0.0.1:4326"
            and all(agent[key] == env["GLOBAL_" + key] for key in ("MAGPIE_BASE_URL", "MAGPIE_CONTENT_MODEL", "MAGPIE_API_KEY")),
            "Global inference must use the private Agent and remote Magpie")
    require(services["reader-api"]["build"]["target"] == "reader-api"
            and relay["FOLIO_GLOBAL_READER"] == relay["FOLIO_GLOBAL_PUBLIC_ONLY"] == "false"
            and relay["FOLIO_READER_API_UPSTREAM_GLOBAL"] == "true"
            and relay["KNOWLEDGE_API_URL"] == relay["GLOBAL_CONTENT_API_URL"] == "http://api:4311"
            and relay["READER_API_TRUSTED_PROXY_IP"] == env["GLOBAL_BRIDGE_GATEWAY"]
            and relay["GLOBAL_RELAY_SECRET"] == env["GLOBAL_RELAY_SECRET"]
            and relay["GLOBAL_IMAGE_ORIGIN"] == env["GLOBAL_IMAGE_ORIGIN"]
            and relay["SITE_URL"] == api["GLOBAL_SITE_URL"] == env["GLOBAL_SITE_URL"], "wrong Worker relay")
    require(all(api[key] == "false" for key in ("FOLIO_GLOBAL_EXPLORATION", "PAYPAL_ENABLED",
                                                "WEB3_PAYMENT_ENABLED", "GLOBAL_TEST_PAYMENT_ENABLED"))
            and not any(api[key] for key in ("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "WALLET_CHAIN_ID")),
            "payments, account providers and generation must be opt-in")
    migration = render(env, "migrate")
    require(migration.keys() == {"migrate"} and migration["migrate"]["command"] == ["api", "-migrate-only"]
            and migration["migrate"]["environment"] == {
                "FOLIO_MARKET": "global", "KNOWLEDGE_VERIFY_SCHEMA_ONLY": "false", "GLOBAL_DATABASE_URL": ""
            }, "migration must require its own credentials")


def check_opt_in(env):
    options = dict(GLOBAL_MIGRATION_DATABASE_URL="postgresql://writer@pg.example/global",
                   GLOBAL_CONTENT_DATABASE_URL="postgresql://projection@content.example/releases",
                   GLOBAL_CONTENT_ROLEPLAY_TOKEN="r" * 40, GLOBAL_EXPLORATION_ENABLED="true",
                   GLOBAL_SCENE_AGENT_HOST="scene.example", GLOBAL_SCENE_AGENT_TOKEN="s" * 40,
                   GLOBAL_EXPLORATION_TOKEN="e" * 40, GLOBAL_GOOGLE_CLIENT_ID="fixture",
                   GLOBAL_GOOGLE_CLIENT_SECRET="google-private", GLOBAL_AUTH_RESEND_API_KEY="mail-private",
                   GLOBAL_GOOGLE_REDIRECT_URI=env["GLOBAL_SITE_URL"] + "/api/auth/google/callback",
                   GLOBAL_PAYPAL_ENABLED="true", GLOBAL_PAYPAL_ENV="sandbox", GLOBAL_PAYPAL_CLIENT_SECRET="pp-private",
                   GLOBAL_PAYPAL_WEBHOOK_ID="test-hook", GLOBAL_WEB3_PAYMENT_ENABLED="true",
                   GLOBAL_WALLET_CHAIN_ID="84532", GLOBAL_WALLET_RPC_URL="https://rpc.example",
                   GLOBAL_WEB3_MEMBERSHIP_MODE="sepolia-sandbox")
    env = {**env, **options}
    services = render(env, "global")
    api = services["api"]["environment"]
    relay = services["reader-api"]["environment"]
    require(api["FOLIO_CONTENT_READ_MODE"] == "embedded" and api["GLOBAL_CONTENT_DATABASE_URL"] == options["GLOBAL_CONTENT_DATABASE_URL"]
            and api["CONTENT_ROLEPLAY_TOKEN"] == options["GLOBAL_CONTENT_ROLEPLAY_TOKEN"]
            and api["FOLIO_GLOBAL_EXPLORATION"] == "true" and api["FOLIO_AGENT_READER_GLOBAL_URL"] == "https://scene.example"
            and api["FOLIO_AGENT_READER_GLOBAL_TOKEN_READER_SCENE"] == options["GLOBAL_SCENE_AGENT_TOKEN"]
            and api["FOLIO_EXPLORATION_TOKEN"] == options["GLOBAL_EXPLORATION_TOKEN"], "incorrect Global content/scene route")
    for key in ("GOOGLE_CLIENT_ID", "GOOGLE_REDIRECT_URI"):
        require(relay[key] == api[key] == env["GLOBAL_" + key], f"mismatched {key}")
    for key in ("GOOGLE_CLIENT_SECRET", "AUTH_RESEND_API_KEY", "PAYPAL_ENABLED", "PAYPAL_ENV", "PAYPAL_CLIENT_SECRET",
                "PAYPAL_WEBHOOK_ID", "WEB3_PAYMENT_ENABLED", "WALLET_CHAIN_ID", "WALLET_RPC_URL", "WEB3_MEMBERSHIP_MODE"):
        require(api[key] == env["GLOBAL_" + key] and all(key not in services[name]["environment"]
                for name in ("inference", "reader-api")), f"{key} must remain on the international API")
    owner = env["GLOBAL_MIGRATION_DATABASE_URL"]
    require(owner not in json.dumps(services) and render(env, "migrate")["migrate"]["environment"]["GLOBAL_DATABASE_URL"] == owner,
            "migration owner must stay out of runtime")


with tempfile.TemporaryDirectory() as home:
    fixture = dict(PATH=os.environ["PATH"], HOME=home, COMPOSE_DISABLE_ENV_FILE="1",
                   GLOBAL_SITE_URL="https://global.example", GLOBAL_IMAGE_ORIGIN="https://img.example",
                   GLOBAL_DATABASE_URL="postgresql://reader@pg.example/global",
                   GLOBAL_AGENT_TOKEN="a" * 40, GLOBAL_AGENT_REVISION="fixture",
                   GLOBAL_MAGPIE_API_KEY="fixture-key", GLOBAL_MAGPIE_BASE_URL="https://gateway.example/v1",
                   GLOBAL_MAGPIE_CONTENT_MODEL="route/fixture", GLOBAL_RELAY_SECRET="b" * 40,
                   GLOBAL_BRIDGE_SUBNET="192.0.2.0/24", GLOBAL_BRIDGE_GATEWAY="192.0.2.1",
                   GLOBAL_TEST_PAYMENT_ENABLED="true", FOLIO_MARKET="cn", CONTENT_AI_MODE="direct")
    for field in ("DATABASE_URL", "CONTENT_DATABASE_URL", "PGPASSWORD", "SITE_URL", "GOOGLE_CLIENT_SECRET",
                  "MAGPIE_API_KEY", "OPENAI_API_KEY", "EXPLORATION_MODEL_API_KEY", "FOLIO_AGENT_TOKEN",
                  "FOLIO_AGENT_OPS_TOKEN", "FOLIO_CONTENT_WRITE_MODE", "PAYPAL_CLIENT_SECRET", "WALLET_RPC_URL"):
        fixture[field] = "cn-sentinel"
    check_stack(fixture)
    check_opt_in(fixture)
    for field in ("GLOBAL_DATABASE_URL", "GLOBAL_RELAY_SECRET", "GLOBAL_AGENT_TOKEN", "GLOBAL_MAGPIE_API_KEY",
                  "GLOBAL_MAGPIE_BASE_URL", "GLOBAL_MAGPIE_CONTENT_MODEL", "GLOBAL_SITE_URL", "GLOBAL_IMAGE_ORIGIN"):
        render({**fixture, field: ""}, "global", missing=field)
    print("International origin isolation, migration, Worker relay and Magpie settings passed")

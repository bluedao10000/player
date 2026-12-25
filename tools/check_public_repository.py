#!/usr/bin/env python3
"""Inspect staged blobs by default. Report locations and rules, never values."""

import argparse
import ipaddress
import re
import subprocess
from pathlib import Path

IP = re.compile(r"(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?![\w.])")
IPV6 = re.compile(r"(?<![\w:.])(?:[0-9a-f]{0,4}:){2,}[0-9a-f:.]*(?![\w:.])", re.I)
EXAMPLE_NETWORKS = tuple(map(ipaddress.ip_network, (
    "192.0.2.0/24", "198.51.100.0/24", "203.0.113.0/24", "2001:db8::/32",
)))
# Boundary literals in the Agent listener policy and its negative tests.
BIND_RANGES = {"10.0.0.0", "172.16.0.0", "192.168.0.0", "100.64.0.0", "fc00::"}
FIXTURE_ADDRESSES = {
    "apps/agent/inference/ops_test.go": {"169.254.169.254"},
    "apps/agent/gateway/inference.go": {"100.64.0.0"},
    "apps/agent/cmd/inference/main_test.go": {"10.2.3.4"},
    "apps/agent/aiprovider/agent_test.go": {"10.2.3.4", "100.64.1.1", "fd42::1", "169.254.169.254"},
    "apps/agent/src/agent-config.ts": BIND_RANGES,
    "apps/ops/src/server/pi/config.ts": BIND_RANGES,
    "apps/ops/scripts/translation-model.mjs": BIND_RANGES,
    "apps/ops/tests/ops-agent.test.ts": {"10.0.0.0"},
    "apps/agent/test/agent-config.test.mjs": BIND_RANGES | {
        "10.255.255.255", "172.31.255.255", "192.168.255.255", "100.127.255.255",
        "fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff", "8.8.8.8", "172.15.255.255", "172.32.0.0",
        "100.63.255.255", "100.128.0.0", "169.254.1.1", "fe80::1", "fd00::1",
        "2001:4860::1", "fbff::1", "fe00::1",
    },
    "deploy/gateway/tests/smoke.sh": {
        "172.31.250.0", "172.31.250.3", "172.31.250.4",
        "172.31.250.5", "172.31.250.6", "172.31.250.7",
    },
    "deploy/cloudflare/mesh/configure-peer.py": {"100.96.0.0"},
}
FIXTURE_HOSTS = {
    ".github/workflows/folio-player.yml": {"example.org", "img.example.org", "media.example.org"},
}
FIXTURE_CREDENTIALS = {
    ".github/workflows/folio-core.yml": {"local-reader-only"},
    "deploy/content/compose.yaml": {"knowledge"},
    "deploy/.env-example": {"anime"},
    "deploy/compose.services.yml": {"anime"},
    "deploy/compose.ios-sandbox.yaml": {"sandbox"},
    "deploy/gateway/tests/smoke.sh": {"test-token-of-at-least-thirty-two-characters"},
}
SECRET = re.compile(
    r"-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----|"
    r"\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,}|"
    r"(?:AKIA|ASIA)[A-Z0-9]{16}|xox[baprs]-[A-Za-z0-9-]{12,}|"
    r"sk_(?:live|test)_[A-Za-z0-9]{20,}|sk-proj-[A-Za-z0-9_-]{32,}|"
    r"re_[A-Za-z0-9_]{20,}|AIza[A-Za-z0-9_-]{35})\b|"
    r"\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}"
)
CREDENTIAL_ASSIGNMENT = re.compile(
    r"""^\s*(?:-\s*)?["']?[A-Z0-9_]*(?:PASSWORD(?:_HASH)?|PASSWD|PGPASSWORD|"""
    r"""API_KEY|ACCESS_KEY|CLIENT_SECRET|APP_SECRET|AUTH_TOKEN|API_TOKEN|PRIVATE_KEY|PGUSER|"""
    r"""SSH_USER|DEPLOY_USER|WORKBENCH_OPERATOR|KNOWLEDGE_ADMIN_OPERATOR)["']?\s*[:=]\s*(.*)$""",
    re.I,
)
HOST_FIELD = re.compile(
    r"^\s*(?:-\s*)?(?:[A-Z][A-Z0-9_]*(?:_HOST|_HOSTNAME|_DOMAIN|_UPSTREAM|_ORIGIN|_URL|_TLS_NAME)"
    r"|server_name\s+|proxy_pass\s+)\s*[:=\s]\s*(.+)$",
    re.I,
)
DOMAIN = re.compile(r"(?<![\w.-])(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,}(?![\w.-])", re.I)
URL_CREDENTIALS = re.compile(r"\b(?:postgres(?:ql)?|mysql|redis(?:s)?|https?)://[^\s/@:]+:([^\s/@]+)@", re.I)
SVG_PATH = re.compile(r'(\bd=")[^"]*"')
FIXTURE_SECRETS = {"local-test-only", "test-password", "change-me", "changeme", "ci", "example", "placeholder", "null", "disabled", '""', "''"}
PUBLIC_DEPENDENCIES = {
    "api.openai.com", "api.deepseek.com", "api.anthropic.com", "api.github.com",
    "open.bigmodel.cn", "ark.cn-beijing.volces.com", "api.mch.weixin.qq.com", "api.typesafe.ai",
}


def git(*args):
    return subprocess.check_output(["git", *args])


def blobs(root, tree, paths):
    with subprocess.Popen(["git", "cat-file", "--batch", "-z"], cwd=root,
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE) as batch:
        for path in paths:
            key = (tree or "") + ":" + path
            batch.stdin.write(key.encode(errors="surrogateescape") + b"\0")
            batch.stdin.flush()
            header = batch.stdout.readline().split()
            if len(header) != 3 or header[1] != b"blob":
                raise SystemExit("Unable to read a Git blob for the public repository check.")
            content = batch.stdout.read(int(header[2]))
            batch.stdout.read(1)
            yield path, content
        batch.stdin.close()


def private_path(path):
    name = Path(path).name.lower()
    if path in {"apps/api/internal/service/billing/applecert/AppleRootCA-G3.cer", "deploy/.env-example", "deploy/compose.local.yml"}:
        return False
    return (
        path.startswith((".local/", "deploy/private/"))
        or any(part in {"secrets.local", "credentials.local"} for part in Path(path).parts)
        or (name.startswith(".env") and name != ".env.example")
        or name in {"id_ed25519", "id_rsa", "kubeconfig", "known_hosts", "ssh_config", "tunnel-token", "settings", "proxy.env", "runtime.yaml"}
        or name.endswith((".pem", ".key", ".crt", ".cer", ".p12", ".pfx", ".p8", ".dump", ".local.yaml", ".local.yml", ".local.env", ".local.json", ".secret", ".secrets"))
        or re.fullmatch(r"(?:secrets?|credentials?|kubeconfig)(?:\.local)?\.(?:env|json|ya?ml)", name)
    )


def sensitive_address(value, path):
    try:
        address = ipaddress.ip_address(value)
    except ValueError:
        return False
    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped:
        address = address.ipv4_mapped
    if path == "tools/check_public_repository.py" and any(value in addresses for addresses in FIXTURE_ADDRESSES.values()):
        return False
    if address.is_loopback or address.is_unspecified or value in FIXTURE_ADDRESSES.get(path, set()):
        return False
    return not any(address in network for network in EXAMPLE_NETWORKS)


def placeholder(value):
    return (
        not value or value.lower() in FIXTURE_SECRETS or value.startswith(("${", "$", "<"))
        or value.startswith(("os.getenv(", "os.environ[", "process.env.", "env.", "secrets."))
    )


def rules_for(line, path, deny):
    if any(term in line.casefold() for term in deny):
        yield "private deployment value"
    if SECRET.search(line):
        yield "credential or private key"
    if not path.endswith(("lock", "lock.json", "go.sum")):
        for address in [*IP.findall(line), *IPV6.findall(line)]:
            if sensitive_address(address, path):
                yield "literal IP address"
                break

    if match := URL_CREDENTIALS.search(line):
        if not placeholder(match[1]) and match[1] not in FIXTURE_CREDENTIALS.get(path, set()):
            yield "credentials embedded in URL"
    if not (path.startswith(("deploy/", ".github/")) or Path(path).name == ".env.example"):
        return
    if match := CREDENTIAL_ASSIGNMENT.match(line):
        value = match[1].split(" #", 1)[0].strip().removesuffix("\\").strip().strip('"\'')
        if not placeholder(value) and value not in FIXTURE_CREDENTIALS.get(path, set()):
            yield "literal credential setting"
    if match := HOST_FIELD.match(line):
        value = re.sub(r"\$\{\{.*?\}\}", "", match[1]).strip()
        if not value.startswith(("${", "$", "<")):
            for host in DOMAIN.findall(value.lower()):
                if host not in PUBLIC_DEPENDENCIES and host not in FIXTURE_HOSTS.get(path, set()) and not host.endswith((".example", ".invalid", ".test", ".localhost", ".svc.cluster.local")):
                    yield "literal deployment hostname"
                    break


def scan(path, content, deny):
    if private_path(path) or any(term in path.casefold() for term in deny):
        return [(0, "private configuration or filename")]
    if b"\x00" in content:
        return []
    text = content.decode("utf-8", "replace")
    findings = []
    if path.endswith((".yaml", ".yml", ".json")):
        if re.search(r'(?m)^\s*kind:\s*Secret\s*$|"kind"\s*:\s*"Secret"', text) and re.search(
            r'(?m)^\s*(?:stringData|data):|"stringData"\s*:|"data"\s*:', text
        ):
            findings.append((0, "Kubernetes Secret manifest with embedded data"))
    for number, line in enumerate(text.splitlines(), 1):
        # SVG path coordinates can look like IP addresses. Preserve other attributes and text.
        line = SVG_PATH.sub(r'\1"', line) if "<path" in line else line
        findings.extend((number, rule) for rule in rules_for(line, path, deny))
    return findings


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--tree", metavar="REF", help="scan all tracked files in a ref")
    mode.add_argument("--index", action="store_true", help="scan all files in the staging index")
    args = parser.parse_args()
    root = Path(git("rev-parse", "--show-toplevel").decode().strip())
    project = Path(__file__).resolve().parents[1]
    relative = project.relative_to(root).as_posix()
    prefix = "" if relative == "." else relative + "/"
    deny = []
    local = root / prefix / ".local/git-sensitive.txt"
    if local.is_file():
        deny = [term.casefold() for line in local.read_text().splitlines()
                if (term := line.strip()) and not term.startswith("#")]
    if args.tree:
        names = git("ls-tree", "-r", "-z", "--full-tree", "--name-only", args.tree)
    elif args.index:
        names = git("ls-files", "--full-name", "-z", "--cached")
    else:
        names = git("diff", "--cached", "--name-only", "--diff-filter=ACMR", "--no-relative", "-z")
    files = list(dict.fromkeys(name.decode(errors="surrogateescape") for name in names.split(b"\0") if name and name.startswith(prefix.encode())))
    detected = False
    for path, blob in blobs(root, args.tree, files):
        for number, rule in scan(path.removeprefix(prefix), blob, deny):
            detected = True
            display = "[redacted path]" if any(term in path.casefold() for term in deny) or SECRET.search(path) else path
            print(f"{display}{f':{number}' if number else ''}: {rule}")
    if detected:
        print("Commit check failed. Move operational values into ignored local configuration and restage.")
        return 1
    print(f"Public repository check passed ({len(files)} files).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

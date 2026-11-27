# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
"""AIF, the agent identity gateway UNMS's agents call their tools through, set up on the SMO's server the way AIF
installs itself (its Makefile: prerequisites, Fabric network, Keycloak, identity service, gateway, agent identities),
with two differences: its own images come from Docker Hub (docker.io/adityagairola23/aif-*, built from the same commit)
instead of being built on the server, and the gateway is pointed at UNMS's tool server (mutual TLS, as on the SMO team's
test server).

The wiring, both ways:
  gateway -> UNMS   https://host.docker.internal:<tool port>, trusting UNMS's own server certificate (unms-tool-tls/)
  UNMS -> gateway   UNMS accepts the gateway's client certificate (CN system-provisioner) issued by AIF's security CA
                    (network/organizations/fabric-ca/securityorg/ca-cert.pem, made by the Fabric network's start)

  SOURCE              where the AIF source comes from: a folder on this agent's host or a git URL (TOSSI_AIF_SOURCE)
  definitions(dir)    the UNMS agents' manifests in a source tree (agents/*.yaml, the template excluded)
  override(...)       docker-compose.tossi.yml: the Docker Hub images, no build, restarts, the gateway -> UNMS link
  steps(...)          the shell steps on the server, in order: (title, command)
"""
from __future__ import annotations

import os
import shlex
from pathlib import Path

HOME = "/var/lib/tossi-aif/AgentIdentityFabric"        # where AIF lives on the SMO's server (the UNMS chart mounts it)
REF = "4200a26"
REGISTRY = "docker.io/adityagairola23"
# the AIF source: for now the TOSSI-Foundation copy on this agent's host; a git URL once it is published
SOURCE = os.environ.get("TOSSI_AIF_SOURCE", "")
APP = ("identity-service", "gateway", "mcp-demo")      # AIF's own images (the rest are the upstream Fabric, Keycloak)
OVERRIDE = "docker-compose.tossi.yml"


def definitions(src: str) -> list[str]:
    """The agent manifests in an AIF source tree: agents/*.yaml but the template."""
    d = Path(src) / "agents"
    return sorted(p.name for p in d.glob("*.yaml") if p.name != "_template.yaml") if d.is_dir() else []


def override(tool_port: int, ref: str = REF, registry: str = REGISTRY) -> str:
    lines = ["# written by the TOSSI SMO deploy agent: AIF's images from Docker Hub, the gateway calling UNMS", "services:"]
    for svc in APP:
        lines += [f"  {svc}:", f"    image: {registry}/aif-{svc}:{ref}", "    pull_policy: always", "    restart: unless-stopped"]
        if svc == "gateway":
            lines += ["    environment:", f'      DOWNSTREAM_URL: "https://host.docker.internal:{tool_port}"',
                      '      DOWNSTREAM_CA: "/app/unms-tool-ca/server.crt"',
                      "    volumes:", "      - ./unms-tool-tls/server.crt:/app/unms-tool-ca/server.crt:ro"]
    lines += ["  keycloak:", "    restart: unless-stopped"]
    return "\n".join(lines) + "\n"


def tls_cmd(home: str = HOME) -> str:
    """UNMS's tool-server certificate (self-signed, for host.docker.internal and localhost; the gateway trusts this very
    certificate), made once and kept."""
    d = shlex.quote(f"{home}/unms-tool-tls")
    return (f"mkdir -p {d} && [ -s {d}/server.crt ] || openssl req -x509 -newkey rsa:3072 -nodes -days 3650 "
            f"-subj /CN=unms-tool-server -addext subjectAltName=DNS:host.docker.internal,DNS:localhost,IP:127.0.0.1 "
            f"-keyout {d}/server.key -out {d}/server.crt 2>&1 | tail -2; chmod 644 {d}/server.crt; chmod 640 {d}/server.key; "
            f"chown 1000:1000 {d}/server.key")


# Docker Compose v2 (`docker compose`), which AIF's own prerequisite script only reports: the package that provides it depends on where
# Docker came from (Docker's repository: docker-compose-plugin; Ubuntu's docker.io: docker-compose-v2), else Docker's release binary
COMPOSE_VERSION = "v2.40.3"
COMPOSE = (
    'S=""; [ "$(id -u)" = 0 ] || S="sudo -n"; '
    'if ! docker compose version >/dev/null 2>&1 && command -v apt-get >/dev/null 2>&1; then '
    '$S env DEBIAN_FRONTEND=noninteractive apt-get install -y docker-compose-plugin >/dev/null 2>&1 || '
    '$S env DEBIAN_FRONTEND=noninteractive apt-get install -y docker-compose-v2 >/dev/null 2>&1; fi; '
    'if ! docker compose version >/dev/null 2>&1 && command -v dnf >/dev/null 2>&1; then $S dnf install -y docker-compose-plugin >/dev/null 2>&1; fi; '
    'if ! docker compose version >/dev/null 2>&1; then d=/usr/local/lib/docker/cli-plugins; $S mkdir -p $d && '
    f'$S curl -fsSL --retry 3 -o $d/docker-compose "https://github.com/docker/compose/releases/download/{COMPOSE_VERSION}/docker-compose-linux-$(uname -m)" && '
    '$S chmod +x $d/docker-compose; fi; docker compose version'
)



# AIF's images, as its compose files and Fabric's core.yaml name them upstream: every one comes from our Docker Hub instead
# (operator rule: images only from docker.io/<hub>; name = the last part of the source path, tag unchanged)
AIF_IMAGES = ("hyperledger/fabric-orderer", "hyperledger/fabric-peer", "hyperledger/fabric-tools", "hyperledger/fabric-ca",
              "quay.io/keycloak/keycloak", "prom/prometheus", "grafana/grafana")
COMPOSE_FILES = ("docker-compose.yml", "network/docker-compose-net.yml", "network/docker-compose-ca.yml")


def hub_cmd(home: str, hub: str) -> str:
    """One command, on the server, run in AIF's folder: its images renamed to docker.io/<hub>/..., and the chaincode builder
    and runtime the peers pull (fabric-ccenv, fabric-baseos, at the peers' two-digit version) too."""
    h = shlex.quote(home)
    seds = " ".join(f"-e 's#image: *{src}:#image: docker.io/{hub}/{src.rsplit('/', 1)[1]}:#'" for src in AIF_IMAGES)
    files = " ".join(shlex.quote(f) for f in COMPOSE_FILES)
    return (f"cd {h} && sed -i {seds} {files} && "
            f"v=$(grep -m1 -oE 'fabric-peer:[0-9]+\\.[0-9]+' network/docker-compose-net.yml | cut -d: -f2) && [ -n \"$v\" ] && "
            f"sed -i -e \"s#\\$(DOCKER_NS)/fabric-ccenv:\\$(TWO_DIGIT_VERSION)#docker.io/{hub}/fabric-ccenv:$v#\" "
            f"-e \"s#\\$(DOCKER_NS)/fabric-baseos:\\$(TWO_DIGIT_VERSION)#docker.io/{hub}/fabric-baseos:$v#\" network/peercfg/core.yaml")

def steps(home: str = HOME, tool_port: int = 8181, hub: str = "adityagairola23") -> list[tuple[str, str]]:
    """The AIF install on the server, after its source is in `home`. Nothing waits for a terminal (stdin is /dev/null:
    configure-secrets takes its defaults, provisioning gets --yes)."""
    h = shlex.quote(home)
    compose = f"docker compose -f docker-compose.yml -f {OVERRIDE}"
    return [
        ("Docker Compose v2 (installed when missing)", COMPOSE),
        ("its images from our Docker Hub", hub_cmd(home, hub)),
        ("prerequisites (Docker, Go, the Fabric tools)", f"cd {h} && bash scripts/install-prereqs.sh </dev/null"),
        ("secrets (defaults)", f"cd {h} && bash scripts/configure-secrets.sh </dev/null"),
        ("UNMS's tool-server certificate", tls_cmd(home)),
        ("the Fabric network (peers, orderer, CAs, channel, chaincode)", f"cd {h} && make fabric-up </dev/null"),
        ("Keycloak", f"cd {h} && bash scripts/gen-secrets.sh </dev/null && {compose} up -d --no-build keycloak && "
                     "set -a && . ./oauth/.env && set +a && bash oauth/scripts/bootstrap-keycloak.sh >/dev/null && "
                     "bash scripts/gen-gateway-secret.sh </dev/null"),
        ("identity service, gateway (images from Docker Hub)", f"cd {h} && {compose} pull {' '.join(APP)} && "
                                                              f"{compose} up -d --no-build {' '.join(APP)}"),
        ("the UNMS agents' identities", f"cd {h} && make provision ARGS=--yes </dev/null"),
    ]


def down_steps(home: str = HOME) -> list[tuple[str, str]]:
    """AIF removed from the server: its containers and volumes (the Fabric network's too); the folder is kept."""
    h = shlex.quote(home)
    return [("AIF's containers", f"cd {h} && docker compose -f docker-compose.yml -f {OVERRIDE} down -v --remove-orphans"),
            ("the Fabric network", f"cd {h} && bash scripts/network-down.sh </dev/null 2>&1 | tail -3 || true")]

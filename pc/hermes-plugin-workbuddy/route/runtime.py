"""Local bridge lifecycle and account management for the WorkBuddy provider.

The Hermes-facing side is a native ``model-provider`` plugin (Python), while the
Wire/protocol adaptation lives in the bundled Node bridge under ``bridge/``.
The bridge listens on loopback only and exposes:

* ``http://127.0.0.1:<bridge_port>/v1`` — OpenAI-compatible chat + models
* ``http://127.0.0.1:<admin_port>/`` — accounts, credits, catalog, check-in

Hermes starts the bridge lazily on first model/auth use, so users do not need
to keep a separate terminal window open or hand-edit ``config.yaml``.
"""

from __future__ import annotations

import base64
import json
import logging
import os
import secrets
import shutil
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Optional

log = logging.getLogger("hermes.plugins.workbuddy")

BRIDGE_DIR = Path(__file__).resolve().parent / "bridge"
DEFAULT_BRIDGE_PORT = 39319
DEFAULT_ADMIN_PORT = 39320
DEFAULT_GLOBAL_BRIDGE_PORT = 39321
CONNECT_INFO_FILE = "workbuddy-shim.json"
TOKEN_FILE = "bridge-token"
API_KEY_ENV = "WORKBUDDY_BRIDGE_API_KEY"
LOGIN_TIMEOUT_SECS = 20 * 60
STARTUP_TIMEOUT_SECS = 20

# Local loopback only: never let a system proxy hijack requests to our own bridge.
_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def _hermes_home() -> Path:
    try:
        from hermes_constants import get_hermes_home

        return Path(get_hermes_home())
    except Exception:
        return Path(os.environ.get("HERMES_HOME") or (Path.home() / ".hermes"))


def data_dir() -> Path:
    """Directory holding credentials, settings, catalog cache and the bridge log.

    Shared by every Hermes profile: the bridge is one loopback process on the
    machine, so accounts and settings must live in one place rather than under
    ``$HERMES_HOME``. An explicit override still wins for tests.
    """
    override = os.environ.get("WORKBUDDY_HERMES_DATA_DIR")
    if override:
        path = Path(override)
    else:
        path = Path.home() / "AppData" / "Local" / "workbuddy-connect" / "data"
    path.mkdir(parents=True, exist_ok=True)
    return path


def _plugin_config() -> dict[str, Any]:
    """Read settings from Hermes config.yaml across both plugin layout generations."""
    try:
        from hermes_cli.config import load_config_readonly

        cfg = load_config_readonly() or {}
        entries = ((cfg.get("plugins") or {}).get("entries") or {})
        # Companion provider settings live under <plugin folder>/route in v1.1.2;
        # flat model-provider installs and older versions use bare "workbuddy".
        for key in ("workbuddy/route", "workbuddy"):
            settings = (entries.get(key) or {}).get("settings")
            if settings:
                return settings
        return (cfg.get("plugins") or {}).get("workbuddy") or {}
    except Exception:
        return {}


def ports() -> tuple[int, int]:
    cfg = _plugin_config()
    bridge_port = int(
        os.environ.get("DSH_WORKBUDDY_CONNECT_PORT")
        or cfg.get("bridge_port")
        or DEFAULT_BRIDGE_PORT
    )
    admin_port = int(
        os.environ.get("WB_ADMIN_PORT")
        or cfg.get("admin_port")
        or DEFAULT_ADMIN_PORT
    )
    return bridge_port, admin_port


def global_port() -> int:
    """Fixed loopback port for the international edition (never an ephemeral port)."""
    cfg = _plugin_config()
    return int(
        os.environ.get("DSH_WORKBUDDY_GLOBAL_CONNECT_PORT")
        or cfg.get("global_bridge_port")
        or DEFAULT_GLOBAL_BRIDGE_PORT
    )


def stable_token() -> str:
    """Persist the loopback bearer token so bridge restarts never invalidate Hermes config."""
    override = os.environ.get(API_KEY_ENV)
    if override and len(override) >= 32:
        return override
    path = data_dir() / TOKEN_FILE
    try:
        existing = path.read_text(encoding="utf-8").strip()
        if len(existing) >= 32:
            return existing
    except OSError:
        pass
    token = base64.urlsafe_b64encode(secrets.token_bytes(32)).decode("ascii").rstrip("=")
    try:
        fd = os.open(str(path), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(token + "\n")
    except OSError as exc:
        log.warning("Could not persist bridge token (%s); using an in-memory one", exc)
    return token


def publish_api_key() -> str:
    """Make the stable bridge token visible to Hermes's api_key provider resolver."""
    token = stable_token()
    os.environ[API_KEY_ENV] = token
    env_path = _hermes_home() / ".env"
    try:
        lines = env_path.read_text(encoding="utf-8").splitlines() if env_path.is_file() else []
        prefix = API_KEY_ENV + "="
        kept = [line for line in lines if not line.lstrip().startswith(prefix)
                and not line.lstrip().startswith("export " + prefix)]
        kept.append(f"{API_KEY_ENV}={token}")
        content = "\n".join(kept) + "\n"
        if env_path.is_file():
            env_path.write_text(content, encoding="utf-8")
        else:
            fd = os.open(str(env_path), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(content)
    except OSError as exc:
        log.warning("Could not write %s (%s); token is only set in this process", env_path, exc)
    return token


def _http_json(
    url: str,
    payload: Optional[dict[str, Any]] = None,
    timeout: float = 5.0,
    headers: Optional[dict[str, str]] = None,
) -> Any:
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    req_headers = dict(headers or {})
    if data is not None:
        req_headers.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(
        url, data=data, headers=req_headers, method="POST" if data is not None else "GET"
    )
    with _OPENER.open(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8", "ignore")
    return json.loads(raw) if raw else None


def _port_open(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(0.5)
        return sock.connect_ex(("127.0.0.1", port)) == 0


def bridge_alive() -> bool:
    """The bridge gates /healthz on a Bearer token, so check the socket first."""
    info = connect_info()
    cn = info.get("cn") or next(iter(info.values()), None)
    if cn and cn.get("baseUrl"):
        from urllib.parse import urlparse

        parsed = urlparse(cn["baseUrl"])
        bridge_port, key = parsed.port or ports()[0], cn.get("apiKey")
    else:
        bridge_port, key = ports()[0], None
    if not _port_open(bridge_port):
        return False
    if not key:
        return True  # listening, connect info not written yet
    try:
        _http_json(
            f"http://127.0.0.1:{bridge_port}/healthz",
            timeout=1.5,
            headers={"Authorization": f"Bearer {key}"},
        )
        return True
    except (urllib.error.URLError, OSError, ValueError):
        return False


def connect_info() -> dict[str, dict[str, Any]]:
    """Read the bridge's generated connect info, keyed by edition ('cn' / 'global')."""
    path = data_dir() / CONNECT_INFO_FILE
    if not path.is_file():
        return {}
    try:
        entries = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    if isinstance(entries, dict):
        entries = [entries]
    return {str(e.get("edition")): e for e in entries if isinstance(e, dict) and e.get("edition")}


def _auto_start_enabled() -> bool:
    cfg = _plugin_config()
    return bool(cfg.get("auto_start_bridge", True))


def _health_ok(port: int, token: Optional[str]) -> bool:
    if not _port_open(port):
        return False
    if not token:
        return True  # listening, connect info not written yet
    try:
        _http_json(
            f"http://127.0.0.1:{port}/healthz",
            timeout=1.5,
            headers={"Authorization": f"Bearer {token}"},
        )
        return True
    except (urllib.error.URLError, OSError, ValueError):
        return False


def _configured_ports() -> tuple[int, int, int]:
    bridge_port, admin_port = ports()
    return bridge_port, admin_port, global_port()


def _bridge_probe(port: int, token: Optional[str]) -> str:
    """Return 'up' (healthy bridge), 'down' (port free) or 'foreign' (occupied)."""
    if not _port_open(port):
        return "down"
    if token and _health_ok(port, token):
        return "up"
    return "foreign"


def ensure_running() -> dict[str, dict[str, Any]]:
    """Start the bundled bridge if needed and return its connect info by edition.

    The bridge is a machine-wide loopback service: if any Hermes profile already
    started it on the configured ports, this profile reuses it instead of
    spawning a second process (which used to fail with EADDRINUSE on the admin
    port). A port held by something that is not the bridge is reported clearly
    instead of falling back to an ephemeral port.
    """
    publish_api_key()
    if bridge_alive():
        info = connect_info()
        if info:
            return info
    if not _auto_start_enabled():
        raise RuntimeError(
            "WorkBuddy bridge is not running and auto_start_bridge is disabled. "
            "Start it manually with: node bridge/shim-runner.mjs global"
        )
    if shutil.which("node") is None:
        raise RuntimeError(
            "Node.js >= 22 is required by the WorkBuddy bridge; install it from https://nodejs.org"
        )

    bridge_port, admin_port, global_port_value = _configured_ports()
    token = stable_token()
    busy = [
        port for port in (bridge_port, global_port_value, admin_port)
        if _bridge_probe(port, token) == "foreign"
    ]
    if busy:
        raise RuntimeError(
            "WorkBuddy bridge port(s) "
            + ", ".join(str(port) for port in busy)
            + " are in use by another process (not a healthy WorkBuddy bridge). "
            "Stop that process or set bridge_port/admin_port/global_bridge_port in the "
            "plugin settings."
        )

    env = os.environ.copy()
    env["DSH_WORKBUDDY_DATA_DIR"] = str(data_dir())
    env["DSH_WORKBUDDY_CONNECT_PORT"] = str(bridge_port)
    env["DSH_WORKBUDDY_GLOBAL_CONNECT_PORT"] = str(global_port_value)
    env["DSH_WORKBUDDY_SHARED_SECRET"] = token
    env["WB_ADMIN_PORT"] = str(admin_port)
    # Start with 'global' so both CN and international editions are served once.
    cmd = [shutil.which("node") or "node", "shim-runner.mjs", "global"]
    log_path = data_dir() / "bridge.log"
    try:
        with log_path.open("ab") as log_file:
            subprocess.Popen(
                cmd,
                cwd=str(BRIDGE_DIR),
                env=env,
                stdin=subprocess.DEVNULL,
                stdout=log_file,
                stderr=subprocess.STDOUT,
                start_new_session=True,
                close_fds=True,
            )
    except OSError as exc:
        raise RuntimeError(f"Failed to start WorkBuddy bridge: {exc}") from exc

    deadline = time.monotonic() + STARTUP_TIMEOUT_SECS
    while time.monotonic() < deadline:
        if bridge_alive():
            info = connect_info()
            if info:
                _apply_auto_checkin()
                return info
        time.sleep(0.25)
    raise RuntimeError(
        f"WorkBuddy bridge did not become ready within {STARTUP_TIMEOUT_SECS}s; "
        f"see {log_path}"
    )


def _apply_auto_checkin() -> None:
    """Apply the optional ``auto_checkin`` setting after the bridge comes up."""
    if not _plugin_config().get("auto_checkin", False):
        return
    _, admin_port = ports()
    for edition in ("cn", "global"):
        try:
            _http_json(
                f"http://127.0.0.1:{admin_port}/api/checkin",
                {"edition": edition, "enabled": True},
                timeout=3.0,
            )
        except Exception as exc:
            log.warning("Could not enable WorkBuddy auto check-in for %s: %s", edition, exc)


def edition_for(provider_name: str) -> str:
    return "global" if provider_name == "workbuddy-global" else "cn"


def login(edition: str) -> bool:
    """Run the browser device-authorization login driver for one edition."""
    if edition not in ("cn", "global"):
        raise ValueError(f"unknown edition: {edition}")
    if shutil.which("node") is None:
        print("Node.js >= 22 is required for WorkBuddy login.", file=sys.stderr)
        return False
    env = os.environ.copy()
    env["DSH_WORKBUDDY_DATA_DIR"] = str(data_dir())
    cmd = [shutil.which("node") or "node", "login-driver.mjs", edition]
    print(f"[workbuddy] Opening sign-in for {edition}; copy the AUTH_URL into your browser.")
    try:
        proc = subprocess.Popen(
            cmd, cwd=str(BRIDGE_DIR), env=env,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1,
        )
    except OSError as exc:
        print(f"[workbuddy] cannot start login driver: {exc}", file=sys.stderr)
        return False
    assert proc.stdout is not None
    for line in proc.stdout:
        print(line, end="", flush=True)
    try:
        return proc.wait(timeout=LOGIN_TIMEOUT_SECS) == 0
    except subprocess.TimeoutExpired:
        proc.terminate()
        print("[workbuddy] login timed out; try again.", file=sys.stderr)
        return False


def admin_api(path: str, payload: Optional[dict[str, Any]] = None) -> Any:
    """Call the loopback admin API (starts the bridge if needed)."""
    ensure_running()
    _, admin_port = ports()
    return _http_json(f"http://127.0.0.1:{admin_port}{path}", payload, timeout=10.0)


def status() -> dict[str, Any]:
    return admin_api("/api/status") or {}


def logout(edition: str) -> bool:
    """Remove only this plugin's saved accounts for one edition."""
    if edition not in ("cn", "global"):
        return False
    root = (data_dir() / "accounts" / edition).resolve()
    base = data_dir().resolve()
    if root != base and base in root.parents and root.is_dir():
        shutil.rmtree(root)
        return True
    return False


def auth_handler(action: str, args: Any, edition: Optional[str] = None) -> bool:
    """Handler for ``hermes auth add|status|logout|refresh workbuddy``."""
    if edition is None:
        edition = getattr(args, "edition", None)
    if edition is None:
        # Allow `hermes auth add workbuddy-global` to target the international edition.
        edition = "global" if getattr(args, "provider", None) == "workbuddy-global" else "cn"
    if edition not in ("cn", "global"):
        return False

    # Publish the stable loopback key before any auth action: Hermes v1.1.2
    # checks credentials before calling create_client(), so it must be able to
    # resolve WORKBUDDY_BRIDGE_API_KEY from .env on the very first run.
    publish_api_key()
    if action == "add":
        return login(edition)
    if action == "status":
        try:
            data = status()
        except Exception as exc:
            print(f"[workbuddy] status unavailable: {exc}", file=sys.stderr)
            return True
        for entry in data.get("editions", []):
            print(
                f"[workbuddy] {entry.get('edition')}: signedIn={entry.get('signedIn')} "
                f"accounts={len(entry.get('accounts') or [])} models={entry.get('modelCount')} "
                f"checkIn={entry.get('checkInEnabled')}"
            )
            print(f"[workbuddy] admin: {entry.get('baseUrl')}")
        return True
    if action == "logout":
        removed = logout(edition)
        print(f"[workbuddy] {edition} credentials removed: {removed}")
        return True
    if action == "refresh":
        try:
            admin_api("/api/catalog", {"edition": edition})
        except Exception as exc:
            print(f"[workbuddy] refresh failed: {exc}", file=sys.stderr)
        return True
    return False

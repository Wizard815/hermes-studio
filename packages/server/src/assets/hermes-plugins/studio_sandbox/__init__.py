"""Studio sandbox terminal backend for Hermes (installed by Hermes Studio, docs/sandbox.md#agents-work-in-a-sandbox).

With ``terminal.backend: studio_sandbox`` every command Hermes runs (the terminal tool, execute_code,
the file tools) runs in a Studio sandbox instead of on the machine Hermes runs on. Studio makes the
sandbox the first time a session needs one and removes it when the session ends:

- where: ``here`` (this Studio), ``auto`` (here when there is room, else a paired Studio that lends
  sandboxes) or a paired Studio's name;
- kind: ``container`` (Docker, internet only through Studio's allowlist proxy) or ``vm`` (a Docker
  Sandboxes microVM with its own kernel and its own Docker).

Because the sandbox is throwaway and holds nothing from the host, Hermes skips its dangerous-command
prompts there (``skip_container_guards``): the sandbox is the limit, which is what makes auto/yolo
runs safe. Studio's token never enters the sandbox: the plugin talks to Studio from the Hermes side.

Config (this profile): ``terminal.studio_sandbox`` in config.yaml. Studio writes it.
Hermes Studio rewrites this file; edit it in Studio's source (packages/server/src/assets/hermes-plugins).
"""

from __future__ import annotations

import atexit
import json
import logging
import os
import shlex
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Optional

try:  # Hermes
    from agent.terminal_env_provider import TerminalEnvironmentProvider
    from tools.environments.base import BaseEnvironment
    from tools.environments.base_output import _ThreadedProcessHandle
except Exception:  # pragma: no cover - tests without Hermes on the path
    TerminalEnvironmentProvider = object  # type: ignore[misc,assignment]
    BaseEnvironment = object  # type: ignore[misc,assignment]
    _ThreadedProcessHandle = None  # type: ignore[assignment]

logger = logging.getLogger(__name__)

BACKEND = "studio_sandbox"
DEFAULT_URL = f"http://127.0.0.1:{os.environ.get('HERMES_WEB_UI_PORT') or os.environ.get('PORT') or '8648'}"
# A session's sandbox lives this long, and is extended when a command runs in its last half.
LIFETIME_MINUTES = 120
TOKEN_ENVS = frozenset({"HERMES_WEB_UI_TOKEN"})
BASH_BOOTSTRAP = (
    "mkdir -p /work; command -v bash >/dev/null 2>&1 || { apk add --no-cache bash || "
    "(apt-get update -qq && apt-get install -y -qq bash) || dnf install -y -q bash || "
    "pacman -Sy --noconfirm bash || zypper -n install bash; } >/dev/null 2>&1; command -v bash >/dev/null"
)


class StudioSandboxError(RuntimeError):
    pass


# Sessions whose sandbox is still up: removed when Hermes exits (a one-shot `hermes chat` never
# reaches idle reaping). Studio also removes any sandbox whose time is up.
_LIVE: "set[StudioSandboxEnvironment]" = set()


@atexit.register
def _remove_on_exit() -> None:
    for env in list(_LIVE):
        try:
            env.cleanup()
        except Exception:
            pass


def _settings() -> dict[str, Any]:
    try:
        from hermes_cli.config import load_config

        block = (load_config().get("terminal") or {}).get(BACKEND) or {}
        return block if isinstance(block, dict) else {}
    except Exception:
        return {}


def _web_ui_home() -> Path:
    raw = os.environ.get("HERMES_WEB_UI_HOME") or os.environ.get("HERMES_WEBUI_STATE_DIR")
    return Path(raw) if raw else Path.home() / ".hermes-web-ui"


def _profile_segment(profile: str) -> str:
    cleaned = "".join("_" if ch in '<>:"/\\|?*' or ord(ch) < 32 else ch for ch in str(profile or "").strip())
    return "" if cleaned in ("", ".", "..") or len(cleaned) > 128 else cleaned


def _token(profile: str) -> str:
    """Like Studio's MCP server: HERMES_WEB_UI_TOKEN, then the profile's run token, then Studio's own token file."""
    explicit = os.environ.get("HERMES_WEB_UI_TOKEN", "").strip()
    if explicit:
        return explicit
    home = _web_ui_home()
    segment = _profile_segment(profile)
    candidates = ([home / "profiles" / segment / ".model-run-token"] if segment else []) + [home / ".token"]
    for path in candidates:
        try:
            value = path.read_text(encoding="utf-8").strip()
        except OSError:
            continue
        if value:
            return value
    return ""


class StudioClient:
    """Studio's sandbox API (POST /api/studio/sandbox/tool/<action>), from the Hermes side only."""

    def __init__(self, url: str, profile: str, opener=None):
        self.url = (url or DEFAULT_URL).rstrip("/")
        self.profile = profile
        self._open = opener or urllib.request.urlopen

    def call(self, action: str, fields: dict[str, Any], *, timeout: float = 120.0) -> dict[str, Any]:
        token = _token(self.profile)
        request = urllib.request.Request(
            f"{self.url}/api/studio/sandbox/tool/{action}",
            data=json.dumps(fields).encode("utf-8"),
            method="POST",
            headers={
                "Content-Type": "application/json",
                **({"Authorization": f"Bearer {token}"} if token else {}),
                **({"X-Hermes-Profile": self.profile} if self.profile else {}),
            },
        )
        try:
            with self._open(request, timeout=timeout) as response:
                return json.loads(response.read().decode("utf-8") or "{}")
        except urllib.error.HTTPError as error:
            try:
                detail = json.loads(error.read().decode("utf-8") or "{}").get("error") or ""
            except Exception:
                detail = ""
            raise StudioSandboxError(f"Studio refused the sandbox {action} ({error.code}): {detail or error.reason}") from None
        except (urllib.error.URLError, TimeoutError, OSError) as error:
            raise StudioSandboxError(
                f"Hermes Studio at {self.url} isn't answering ({error}). Studio runs this profile's commands in its sandboxes:"
                " start Studio, or set terminal.backend back to local."
            ) from None


class StudioSandboxEnvironment(BaseEnvironment):  # type: ignore[misc,valid-type]
    """One Studio sandbox per Hermes session, made on the first command and removed by cleanup()."""

    _stdin_mode = "heredoc"
    # The first command makes the sandbox (an image pull, or a VM boot).
    _snapshot_timeout = 900

    def __init__(self, *, cwd: str, timeout: int, settings: dict[str, Any], client: Optional[StudioClient] = None, task_id: str = "default"):
        super().__init__(cwd=cwd or "/work", timeout=timeout)
        self.settings = settings
        self.client = client or StudioClient(str(settings.get("url") or ""), str(settings.get("profile") or os.environ.get("HERMES_PROFILE") or ""))
        self.task_id = task_id
        self.sandbox: Optional[dict[str, Any]] = None
        self._lock = threading.Lock()
        self.init_session()

    # --- the sandbox ---
    def _create_fields(self) -> dict[str, Any]:
        s = self.settings
        kind = "vm" if s.get("kind") == "vm" else "container"
        fields: dict[str, Any] = {
            "kind": kind,
            "where": str(s.get("where") or "here"),
            "minutes": int(s.get("minutes") or LIFETIME_MINUTES),
            "purpose": f"Hermes session {self.task_id}"[:300],
        }
        if kind == "container":
            fields["distro"] = str(s.get("distro") or "ubuntu")
            fields["network"] = "none" if s.get("network") == "none" else "internet"
        if s.get("memory_gb"):
            fields["memoryGb"] = float(s["memory_gb"])
        return fields

    def _ensure(self) -> dict[str, Any]:
        with self._lock:
            if self.sandbox is None:
                made = self.client.call("create", self._create_fields(), timeout=900)
                sandbox = made.get("sandbox") or {}
                if not sandbox.get("id"):
                    raise StudioSandboxError(f"Studio made no sandbox: {made}")
                self.sandbox = sandbox
                _LIVE.add(self)
                # Hermes runs every command with bash (alpine and some slim images lack it).
                self.client.call("exec", {"sandbox": sandbox["id"], "command": BASH_BOOTSTRAP, "workdir": "/", "timeoutSeconds": 600}, timeout=700)
                logger.info("Studio sandbox %s (%s, %s) for %s", sandbox["id"], sandbox.get("kind"), sandbox.get("host", "here"), self.task_id)
            sandbox = self.sandbox
            expires = float(sandbox.get("expiresAt") or 0) / 1000
            minutes = int(self.settings.get("minutes") or LIFETIME_MINUTES)
            if expires and expires - time.time() < minutes * 30:
                extended = self.client.call("extend", {"sandbox": sandbox["id"], "minutes": minutes})
                sandbox["expiresAt"] = extended.get("expiresAt") or sandbox.get("expiresAt")
            return sandbox

    def _run_bash(self, cmd_string: str, *, login: bool = False, timeout: int = 120, stdin_data: str | None = None):
        command = cmd_string
        if stdin_data:  # heredoc mode embeds stdin; this is a fallback for callers that still pass it
            command = f"printf %s {shlex.quote(stdin_data)} | {cmd_string}"
        shell_cmd = f"bash {'-l ' if login else ''}-c {shlex.quote(command)}"

        def exec_fn() -> tuple[str, int]:
            try:
                sandbox = self._ensure()
                done = self.client.call(
                    "exec",
                    {"sandbox": sandbox["id"], "command": shell_cmd, "workdir": "/", "timeoutSeconds": max(1, int(timeout))},
                    timeout=max(1, int(timeout)) + 90,
                )
            except StudioSandboxError as error:
                return (f"{error}\n", 1)
            output = str(done.get("output") or "")
            if done.get("truncated"):
                output = "[only the last 64 KB of output]\n" + output
            return (output, int(done.get("exitCode", 1)))

        return _ThreadedProcessHandle(exec_fn)

    def cleanup(self):
        with self._lock:
            sandbox, self.sandbox = self.sandbox, None
        _LIVE.discard(self)
        if not sandbox:
            return
        try:
            self.client.call("remove", {"sandbox": sandbox["id"]})
        except StudioSandboxError as error:
            # Studio removes it anyway when its time is up.
            logger.warning("Could not remove Studio sandbox %s: %s", sandbox.get("id"), error)


class StudioSandboxProvider(TerminalEnvironmentProvider):  # type: ignore[misc,valid-type]
    name = BACKEND
    display_name = "Studio sandbox"
    is_remote = True
    is_container = True

    @property
    def description(self) -> str:
        return "Run commands in a throwaway Hermes Studio sandbox (container or microVM, here or on a paired Studio)."

    @property
    def skip_container_guards(self) -> bool:
        # Throwaway, nothing from the host inside: the sandbox is the limit, not the prompt.
        return True

    @property
    def default_cwd(self) -> Optional[str]:
        return "/work"

    @property
    def strip_env_keys(self) -> frozenset:
        return TOKEN_ENVS

    @property
    def env_description(self) -> str:
        kind = _settings().get("kind")
        return "a throwaway Hermes Studio microVM (Linux, Docker inside)" if kind == "vm" else "a throwaway Hermes Studio container (Linux)"

    def is_available(self) -> bool:
        return True

    def probe(self) -> tuple[str, str]:
        settings = _settings()
        if not _token(str(settings.get("profile") or "")):
            return ("needs_setup", "No Studio token for this profile: turn it on from Studio (Test Lab → Sandboxes).")
        return ("ready", f"{settings.get('kind') or 'container'} sandboxes, where: {settings.get('where') or 'here'}")

    def setup_instructions(self) -> list[str]:
        return ["Turn this on from Hermes Studio: Test Lab → Sandboxes → Agents work in a sandbox."]

    def create_environment(self, *, cwd: str, timeout: int, task_id: str = "default", image: Optional[str] = None, container_config: Optional[dict[str, Any]] = None, **kwargs: Any):
        settings = dict(_settings())
        if image:
            settings["distro"] = image if image in ("ubuntu", "debian", "fedora", "rocky", "alpine", "arch", "opensuse", "node", "python", "go") else settings.get("distro")
        if container_config and container_config.get("container_memory") and not settings.get("memory_gb"):
            settings["memory_gb"] = round(float(container_config["container_memory"]) / 1024, 2)
        start = cwd if cwd and cwd.startswith("/") and not cwd.startswith(("/home/", "/Users/", "/root/.hermes")) else "/work"
        return StudioSandboxEnvironment(cwd=start, timeout=timeout, settings=settings, task_id=task_id)


def register(ctx):
    ctx.register_terminal_environment_provider(StudioSandboxProvider())

"""Studio sandbox terminal backend for Hermes (installed by Hermes Studio, docs/sandbox.md#agents-work-in-a-sandbox).

With ``terminal.backend: studio_sandbox`` every command Hermes runs (the terminal tool, execute_code,
the file tools) runs in a Studio sandbox instead of on the machine Hermes runs on. Each chat (Hermes
session) gets its own sandbox, made on its first command and kept for the whole chat:

- between turns and while the chat is idle the sandbox is paused (stopped, files and installs kept)
  and starts again on the next command, even days later;
- it is removed ``keep_days`` (default 7) after its last command; Studio saves /work first, and the
  chat's next sandbox gets /work back, with a note to the model about what was lost;
- Studio keeps a history of each sandbox (made, commands with exit codes, paused, removed and why).

Where and what:

- where: ``here`` (this Studio), ``auto`` (here when there is room, else a paired Studio that lends
  sandboxes), ``workshop`` (Workshop, network off unless the profile turns it on) or a paired Studio's name;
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
import hashlib
import json
import logging
import os
import re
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
# A chat's sandbox is kept this many days after its last command (Studio extends it on every command).
KEEP_DAYS = 7
# Task ids of short-lived helpers: their sandbox is removed when they finish, not kept.
EPHEMERAL_PREFIXES = ("subagent-", "sa-", "cron:")
RESUMED_NOTICE = (
    "[Studio sandbox] This chat's sandbox was paused while the chat was idle and has just started again."
    " Files and installed packages are still there, but programs that were running (servers, background"
    " jobs) were stopped: start them again if you need them.\n\n"
)
# Hermes's prompt builder asks every non-local backend for its OS once; answered without making a sandbox.
PROBE_TASK = "prompt-backend-probe"
TOKEN_ENVS = frozenset({"HERMES_WEB_UI_TOKEN"})
BASH_BOOTSTRAP = (
    "mkdir -p /work; command -v bash >/dev/null 2>&1 || { apk add --no-cache bash || "
    "(apt-get update -qq && apt-get install -y -qq bash) || dnf install -y -q bash || "
    "pacman -Sy --noconfirm bash || zypper -n install bash; } >/dev/null 2>&1; command -v bash >/dev/null"
)


class StudioSandboxError(RuntimeError):
    pass


# Sessions whose sandbox is up: paused when Hermes exits. A one-shot `hermes chat` leaves through
# os._exit and skips this; Studio pauses any chat sandbox idle for 30 minutes itself.
_LIVE: "set[StudioSandboxEnvironment]" = set()


@atexit.register
def _pause_on_exit() -> None:
    for env in list(_LIVE):
        try:
            env.cleanup()
        except Exception:
            pass


def _ago(ms: float) -> str:
    seconds = max(0, time.time() - float(ms or 0) / 1000)
    if seconds < 120:
        return "just now"
    if seconds < 7200:
        return f"{int(seconds // 60)} minutes ago"
    if seconds < 172800:
        return f"{int(seconds // 3600)} hours ago"
    return f"{int(seconds // 86400)} days ago"


def previous_notice(previous: Optional[dict[str, Any]], *, unreachable: str = "") -> str:
    """What the model is told when its chat gets a new sandbox, so it rebuilds on purpose."""
    lines: list[str] = []
    if unreachable:
        lines.append(f"[Studio sandbox] This chat's sandbox is on {unreachable}, which isn't answering, so this command runs in a NEW, empty sandbox.")
    if previous:
        restored = previous.get("restored")
        lines.append(
            f"[Studio sandbox] This is a NEW sandbox. This chat's earlier sandbox was removed {_ago(previous.get('removedAt') or 0)}"
            f" ({previous.get('reason') or 'removed'})."
        )
        if restored:
            lines.append(f"/work was restored from the copy saved then ({int(restored.get('bytes') or 0) // 1024} KB). Anything installed outside /work (packages, services) is gone: reinstall what you need.")
        else:
            lines.append("Nothing was restored: files from before are gone. Rebuild what you need.")
        commands = [c for c in previous.get("commands") or [] if c.get("command")]
        if commands:
            lines.append("Its last commands were:")
            for c in commands[-8:]:
                lines.append(f"  $ {str(c.get('command'))[:200]}  (exit {c.get('exitCode', '?')})")
    return ("\n".join(lines) + "\n\n") if lines else ""


def _settings() -> dict[str, Any]:
    try:
        from hermes_cli.config import load_config

        block = (load_config().get("terminal") or {}).get(BACKEND) or {}
        return block if isinstance(block, dict) else {}
    except Exception:
        return {}


def session_key(profile: str, task_id: str) -> str:
    """Studio's name for this chat's sandbox: letters, digits and ``_.:@-`` only, 200 at most (a
    longer or odd task id keeps a hash, so two chats never share a sandbox)."""
    raw = f"{profile or 'default'}:{task_id}"
    clean = re.sub(r"[^\w.:@-]", "_", raw)
    if clean != raw or len(clean) > 200:
        clean = f"{clean[:150]}~{hashlib.sha256(raw.encode('utf-8')).hexdigest()[:40]}"
        clean = re.sub(r"[^\w.:@-]", "_", clean)
    return clean


def command_label(script: str) -> str:
    """The model's own command inside Hermes's wrapper (``eval '...'``), for Studio's history;
    "(setup)" for Hermes's own steps (shell snapshot, bootstrap)."""
    start = script.find("eval '")
    if start < 0:
        return "(setup)"
    end = script.find("\n\n__hermes_rc", start)
    inner = script[start + 6:end if end > 0 else None]
    return inner.replace("'\"'\"'", "'").replace("'\\''", "'").strip()[:500] or "(setup)"


def _web_ui_home() -> Path:
    # Studio writes its home into the config: a Hermes gateway Studio starts doesn't get HERMES_WEB_UI_HOME.
    raw = str(_settings().get("web_ui_home") or "") or os.environ.get("HERMES_WEB_UI_HOME") or os.environ.get("HERMES_WEBUI_STATE_DIR")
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
        self.session = session_key(self.client.profile, task_id)
        self.ephemeral = str(task_id).startswith(EPHEMERAL_PREFIXES)
        self.sandbox: Optional[dict[str, Any]] = None
        self._notice = ""
        self._lock = threading.Lock()
        self.init_session()

    # Kept across turns: Hermes skips its per-turn teardown and only calls cleanup() when idle or closing.
    _persistent = True

    # --- the sandbox ---
    def _create_fields(self) -> dict[str, Any]:
        s = self.settings
        kind = "vm" if s.get("kind") == "vm" else "container"
        fields: dict[str, Any] = {
            "kind": kind,
            "where": str(s.get("where") or "here"),
            "minutes": 60 if self.ephemeral else int(s.get("keepDays") or s.get("keep_days") or KEEP_DAYS) * 24 * 60,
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
                unreachable = ""
                if not self.ephemeral:
                    # The chat's sandbox from an earlier turn (or days ago), started again if paused.
                    try:
                        found = self.client.call("attach", {"session": self.session}, timeout=300)
                    except StudioSandboxError as error:
                        logger.warning("Could not look up this chat's sandbox: %s", error)
                        found = {}
                    unreachable = str(found.get("unreachable") or "")
                    if (found.get("sandbox") or {}).get("id"):
                        self.sandbox = found["sandbox"]
                        _LIVE.add(self)
                        if found.get("resumed"):
                            self._notice = RESUMED_NOTICE
                        logger.info("Studio sandbox %s again for %s", self.sandbox["id"], self.task_id)
                        return self.sandbox
                made = self.client.call("create", {**self._create_fields(), **({} if self.ephemeral else {"session": self.session})}, timeout=900)
                sandbox = made.get("sandbox") or {}
                if not sandbox.get("id"):
                    raise StudioSandboxError(f"Studio made no sandbox: {made}")
                self.sandbox = sandbox
                _LIVE.add(self)
                self._notice = previous_notice(made.get("previous"), unreachable=unreachable)
                # Hermes runs every command with bash (alpine and some slim images lack it).
                self.client.call("exec", {"sandbox": sandbox["id"], "command": BASH_BOOTSTRAP, "label": "(setup: bash)", "workdir": "/", "timeoutSeconds": 600}, timeout=700)
                logger.info("Studio sandbox %s (%s, %s) for %s", sandbox["id"], sandbox.get("kind"), sandbox.get("host", "here"), self.task_id)
            return self.sandbox

    def _run_bash(self, cmd_string: str, *, login: bool = False, timeout: int = 120, stdin_data: str | None = None):
        command = cmd_string
        if stdin_data:  # heredoc mode embeds stdin; this is a fallback for callers that still pass it
            command = f"printf %s {shlex.quote(stdin_data)} | {cmd_string}"
        shell_cmd = f"bash {'-l ' if login else ''}-c {shlex.quote(command)}"

        if self.task_id == PROBE_TASK:
            return _ThreadedProcessHandle(lambda: ("os=Linux\nkernel=unknown\n", 0))

        label = command_label(cmd_string)

        def run_once() -> dict[str, Any]:
            sandbox = self._ensure()
            return self.client.call(
                "exec",
                {"sandbox": sandbox["id"], "command": shell_cmd, "label": label, "workdir": "/", "timeoutSeconds": max(1, int(timeout))},
                timeout=max(1, int(timeout)) + 90,
            )

        def exec_fn() -> tuple[str, int]:
            try:
                try:
                    done = run_once()
                except StudioSandboxError as error:
                    if "(404)" not in str(error):
                        raise
                    # Removed under us (expired, or by hand): the chat gets a new one, with a note.
                    with self._lock:
                        self.sandbox = None
                    done = run_once()
            except StudioSandboxError as error:
                return (f"{error}\n", 1)
            output = str(done.get("output") or "")
            if done.get("truncated"):
                output = "[only the last 64 KB of output]\n" + output
            # Kept for the model's own next command: Hermes's setup steps (shell snapshot) swallow their output.
            if self._notice and label != "(setup)":
                output, self._notice = self._notice + output, ""
            return (output, int(done.get("exitCode", 1)))

        return _ThreadedProcessHandle(exec_fn)

    def cleanup(self, force_remove: bool = False):
        """Idle or closing: pause the chat's sandbox (kept for its next command); a helper's, or one
        Hermes asks to remove (``force_remove``), is removed."""
        with self._lock:
            sandbox, self.sandbox = self.sandbox, None
        _LIVE.discard(self)
        if not sandbox:
            return
        try:
            if self.ephemeral or force_remove:
                self.client.call("remove", {"sandbox": sandbox["id"], "reason": "helper finished" if self.ephemeral else "removed by Hermes"}, timeout=600)
            else:
                self.client.call("pause", {"sandbox": sandbox["id"], "reason": "chat idle"}, timeout=300)
        except StudioSandboxError as error:
            # Studio pauses idle chat sandboxes and removes expired ones itself.
            logger.warning("Could not %s Studio sandbox %s: %s", "remove" if self.ephemeral or force_remove else "pause", sandbox.get("id"), error)


class StudioSandboxProvider(TerminalEnvironmentProvider):  # type: ignore[misc,valid-type]
    name = BACKEND
    display_name = "Studio sandbox"
    is_remote = True
    is_container = True

    @property
    def description(self) -> str:
        return "Run commands in a Hermes Studio sandbox per chat (container or microVM, here or on a paired Studio), paused when idle."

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

"""Checks the studio_sandbox Hermes backend against a fake Studio (run by studio-sandbox-plugin.test.ts)."""
import sys
import types

# Minimal Hermes stand-ins, so the plugin imports without Hermes installed.
base = types.ModuleType("tools.environments.base")
output = types.ModuleType("tools.environments.base_output")
provider = types.ModuleType("agent.terminal_env_provider")


class BaseEnvironment:
    def __init__(self, cwd, timeout):
        self.cwd, self.timeout = cwd, timeout

    def init_session(self):
        # Hermes's shell snapshot: a setup script without the model's `eval '...'`.
        self._run_bash("umask 077; snapshot").result


class Handle:
    def __init__(self, fn):
        self.result = fn()


base.BaseEnvironment = BaseEnvironment
output._ThreadedProcessHandle = Handle
provider.TerminalEnvironmentProvider = object
for name, mod in {"tools": types.ModuleType("tools"), "tools.environments": types.ModuleType("tools.environments"),
                  "tools.environments.base": base, "tools.environments.base_output": output,
                  "agent": types.ModuleType("agent"), "agent.terminal_env_provider": provider}.items():
    sys.modules[name] = mod
sys.path.insert(0, sys.argv[1])
import studio_sandbox as plugin  # noqa: E402


class FakeStudio:
    def __init__(self, attach=None, previous=None, gone_once=False):
        self.calls = []
        self.attach_reply = attach or {"sandbox": None}
        self.previous = previous
        self.gone_once = gone_once
        self.profile = "default"

    def call(self, action, fields, timeout=120.0):
        self.calls.append((action, dict(fields)))
        if action == "attach":
            return self.attach_reply
        if action == "create":
            return {"sandbox": {"id": "newbox0001"}, **({"previous": self.previous} if self.previous else {})}
        if action == "exec":
            if self.gone_once and fields["sandbox"] == "oldbox0001":
                self.gone_once = False
                raise plugin.StudioSandboxError("Studio refused the sandbox exec (404): No sandbox oldbox0001")
            return {"output": "out\n", "exitCode": 0}
        return {}


def model_cmd(cmd):
    return f"source snap\nbuiltin cd -- /work || exit 126\neval '{cmd}\n\n__hermes_rc=$?'"


def env(studio, task="session:agent:main:local:dm:local-1"):
    return plugin.StudioSandboxEnvironment(cwd="/work", timeout=60, settings={"kind": "container"}, client=studio, task_id=task)


fails = []


def check(name, ok):
    if not ok:
        fails.append(name)


# 1. A paused sandbox comes back: the note reaches the model's own first command, not the snapshot.
s = FakeStudio(attach={"sandbox": {"id": "oldbox0001"}, "resumed": True})
e = env(s)
first = e._run_bash(model_cmd("ls")).result
check("resumed note on the model's command", first[0].startswith("[Studio sandbox] This chat's sandbox was paused"))
check("no create when attach finds it", not any(a == "create" for a, _ in s.calls))
check("label is the model's command", [f.get("label") for a, f in s.calls if a == "exec"][-1] == "ls")
check("session is sanitized", s.calls[0][1]["session"] == "default:session:agent:main:local:dm:local-1")

# 2. Removed under the chat: retried once in a new sandbox, with what was lost.
prev = {"removedAt": 0, "reason": "expired", "restored": {"bytes": 4096}, "commands": [{"command": "make", "exitCode": 0}]}
s = FakeStudio(attach={"sandbox": {"id": "oldbox0001"}}, previous=prev)
e = env(s)
s.attach_reply, s.gone_once = {"sandbox": None}, True
out, code = e._run_bash(model_cmd("cat notes")).result
check("retry succeeds", code == 0)
check("new sandbox note", "This is a NEW sandbox" in out and "$ make" in out and "/work was restored" in out)
check("create carries the session", any(a == "create" and f.get("session") for a, f in s.calls))

# 3. Idle: a chat's sandbox is paused; a helper's, or one Hermes asks to remove, is removed.
s = FakeStudio(attach={"sandbox": {"id": "oldbox0001"}})
e = env(s)
e.cleanup()
check("chat pauses", s.calls[-1][0] == "pause")
s = FakeStudio()
e = env(s, task="sa-1-abcd1234")
e._run_bash(model_cmd("ls"))
e.cleanup()
check("helper removes", s.calls[-1][0] == "remove" and not any(a == "attach" for a, _ in s.calls))
s = FakeStudio(attach={"sandbox": {"id": "oldbox0001"}})
e = env(s)
e.cleanup(force_remove=True)
check("force_remove removes", s.calls[-1][0] == "remove")

# 4. Hermes's prompt probe never makes a sandbox.
s = FakeStudio()
e = env(s, task="prompt-backend-probe")
out, code = e._run_bash("uname").result
check("probe answers without Studio", code == 0 and "os=Linux" in out and s.calls == [])

# 5. Session names Studio accepts.
import re  # noqa: E402
for task in ["telegram:Family Chat/1", "x" * 400]:
    key = plugin.session_key("default", task)
    check(f"session key {task[:10]}", bool(re.fullmatch(r"[\w.:@-]{1,200}", key)))
check("different odd ids differ", plugin.session_key("p", "a b") != plugin.session_key("p", "a/b"))

print("FAILED: " + ", ".join(fails) if fails else "ok")
sys.exit(1 if fails else 0)

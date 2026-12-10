"""Shell batching help in Studio's Hermes chats (docs/bash-help.md).

Studio's prompt teaches the model to do several lookups in one shell call with
``studio-batch``. Hermes's own ``terminal`` tool description says the opposite
("Use read_file, search_files ... instead of cat/head/tail, grep/find/ls"), and
a tool-trained model follows the tool description over the system prompt: in
Studio's A/B runs Gemma 4 26B never called the script until that sentence was
changed.

So while a run's instructions carry Studio's block, the chat's ``terminal``
description says: one lookup with the file tools, several in one terminal call
with studio-batch. When the block goes (the switch is off), the original
sentence comes back. The tool list changes only when the state flips, so the
prompt cache misses once.
"""
from __future__ import annotations

from typing import Any

MARKER = "Shell batching (Studio):"
ORIGINAL = (
    "Use read_file, search_files, patch and write_file instead of cat/head/tail, "
    "grep/find/ls, sed/awk and echo/heredoc."
)
BATCHED = (
    "For one lookup, use read_file or search_files. For several lookups at once, or the "
    "checks after an edit (build, tests, grep for leftovers), run them in ONE terminal call "
    "with studio-batch, one command per line, as the system prompt shows. Change files with "
    "patch and write_file, not echo/heredoc or sed -i."
)


def _terminal_function(tool: Any) -> dict | None:
    if not isinstance(tool, dict):
        return None
    fn = tool.get("function")
    if isinstance(fn, dict) and fn.get("name") == "terminal" and isinstance(fn.get("description"), str):
        return fn
    return None


def apply_bash_help(agent: Any, instructions: Any) -> bool:
    """Make the chat's terminal description match the run's instructions. True when it changed."""
    tools = getattr(agent, "tools", None)
    if not isinstance(tools, list):
        return False
    wanted = isinstance(instructions, str) and MARKER in instructions
    old, new = (ORIGINAL, BATCHED) if wanted else (BATCHED, ORIGINAL)
    changed = False
    for tool in tools:
        fn = _terminal_function(tool)
        if fn and old in fn["description"]:
            fn["description"] = fn["description"].replace(old, new)
            changed = True
    return changed

"""Per-chat Connectors switches (docs/chat-tools.md): the bridge rebuilds an idle chat's tools."""
import sys
import unittest
from contextlib import ExitStack, nullcontext
from importlib.machinery import ModuleSpec
from pathlib import Path
from types import ModuleType, SimpleNamespace
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'packages/server/src/modules/hermes/services/bridge/python'))
import bridge_pool
import bridge_runtime
from bridge_pool import AgentPool
from bridge_runtime import _chat_tools_off, _with_chat_tools_off


class OffListTests(unittest.TestCase):
    def test_names_are_cleaned_and_sorted(self):
        self.assertIsNone(_chat_tools_off(None))
        self.assertEqual(_chat_tools_off('web'), [])
        self.assertEqual(_chat_tools_off(['web', ' mcp-unraid ', 'web', '', 3, 'bad name', '../x']), ['mcp-unraid', 'web'])
        self.assertEqual(len(_chat_tools_off([f'ts{i}' for i in range(500)])), 200)

    def test_profile_list_comes_first(self):
        self.assertEqual(_with_chat_tools_off(['browser'], ['mcp-a', 'browser']), ['browser', 'mcp-a'])
        self.assertIsNone(_with_chat_tools_off(None, []))
        self.assertEqual(_with_chat_tools_off(None, ['web']), ['web'])


class RebuildTests(unittest.TestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        native = ModuleType('run_agent')
        native.__spec__ = ModuleSpec(native.__name__, loader=None)
        self.built = []
        built = self.built

        class Agent:
            def __init__(self, **kwargs):
                self.kwargs = kwargs
                self.tools = []
                built.append(self)
        native.AIAgent = Agent
        self.pinned = []
        snapshot = ModuleType('tools.mcp_tool_agent')
        snapshot.persist_agent_tool_names = lambda agent: self.pinned.append(agent)
        package = ModuleType('tools'); package.__path__ = []
        self.stack.enter_context(patch.dict(sys.modules, {'run_agent': native, 'tools': package, 'tools.mcp_tool_agent': snapshot}))
        self.stack.enter_context(patch.multiple(bridge_pool,
            _refresh_worker_profile_env=Mock(), _ensure_agent_imports=Mock(), _suppress_bridge_platform_hint=Mock(),
            _refresh_approval_allowlist=Mock(), _profile_env=lambda profile: nullcontext(), _discover_bridge_mcp_tools=lambda: [],
            _load_cfg=lambda: {}, _resolve_model=lambda cfg: 'test-model', _resolve_runtime=lambda *args: {'provider': 'test'},
            _load_fallback_model=lambda cfg: None, _cfg_max_turns=lambda *args: 90, _load_reasoning_config=lambda model: {},
            _load_service_tier=lambda: None, _load_enabled_toolsets=lambda: None, _load_disabled_toolsets=lambda: ['browser'],
        ))
        self.pool = AgentPool()
        self.pool._db = SimpleNamespace(get_for_profile=lambda profile: None, error=None)
        self.pool.has_active_background_for_session = Mock(return_value=False)
        for method in ['_install_compression_hook', '_install_prepersist_dedup_hook', '_install_boundary_interrupt']:
            setattr(self.pool, method, Mock())

    def test_switches_reach_the_agent_and_rebuild_only_on_change(self):
        session = self.pool.get_or_create('chat-1', 'default', tools_off=['mcp-unraid', 'web'])
        self.assertEqual(self.built[-1].kwargs['disabled_toolsets'], ['browser', 'mcp-unraid', 'web'])
        self.assertEqual(session.config['tools_off'], ['mcp-unraid', 'web'])

        # Same switches, or a caller that sends none: the chat keeps its agent (and its prompt cache).
        self.assertIs(self.pool.get_or_create('chat-1', 'default', tools_off=['web', 'mcp-unraid']).agent, self.built[-1])
        self.assertIs(self.pool.get_or_create('chat-1', 'default').agent, self.built[-1])
        self.assertEqual(len(self.built), 1)

        # Turned back on: same session and history, new tools, pinned again.
        again = self.pool.get_or_create('chat-1', 'default', tools_off=['web'])
        self.assertIs(again, session)
        self.assertEqual(len(self.built), 2)
        self.assertEqual(self.built[-1].kwargs['disabled_toolsets'], ['browser', 'web'])
        self.assertEqual(self.pinned, [self.built[-1]])

    def test_a_running_chat_keeps_its_tools_until_the_run_ends(self):
        session = self.pool.get_or_create('chat-2', 'default', tools_off=[])
        session.running = True
        self.pool.get_or_create('chat-2', 'default', tools_off=['web'])
        self.assertEqual(len(self.built), 1)
        session.running = False
        self.pool.get_or_create('chat-2', 'default', tools_off=['web'])
        self.assertEqual(len(self.built), 2)
        self.assertEqual(self.built[-1].kwargs['disabled_toolsets'], ['browser', 'web'])

    def test_other_chats_are_not_touched(self):
        self.pool.get_or_create('a', 'default', tools_off=['web'])
        self.pool.get_or_create('b', 'default')
        self.assertEqual(self.built[-1].kwargs['disabled_toolsets'], ['browser'])


class ChoicesTests(unittest.TestCase):
    def test_lists_what_the_profile_has_on(self):
        config = ModuleType('hermes_cli.config')
        config.load_config = lambda: {'mcp_servers': {'unraid': {}, 'faith': {}, 'n8n': {'enabled': False}}}
        cli = ModuleType('hermes_cli'); cli.__path__ = []
        toolsets = ModuleType('toolsets')
        tools = {'web': ['web_search', 'web_extract'], 'terminal': ['terminal'], 'empty': [], 'browser': ['browser_open'],
                 'mcp-unraid': ['u1', 'u2', 'u3'], 'mcp-faith': [], 'hermes-cli': ['terminal', 'web_search']}
        toolsets.resolve_toolset = lambda name: tools.get(name, [])
        toolsets.get_toolset = lambda name: {'description': f'{name} tools'} if name in tools else None
        tools_pkg = ModuleType('tools'); tools_pkg.__path__ = []
        tools_ts = ModuleType('tools.toolsets')
        tools_ts.enabled_mcp_server_names = lambda cfg: {n for n, c in cfg['mcp_servers'].items() if c.get('enabled', True)}
        with patch.dict(sys.modules, {'hermes_cli': cli, 'hermes_cli.config': config, 'toolsets': toolsets,
                                      'tools': tools_pkg, 'tools.toolsets': tools_ts}), \
                patch.multiple(bridge_runtime, _ensure_agent_imports=Mock(),
                               _load_enabled_toolsets=lambda: ['browser', 'empty', 'faith', 'hermes-cli', 'terminal', 'unraid', 'web'],
                               _load_disabled_toolsets=lambda: ['browser']):
            result = bridge_runtime._chat_tool_choices()
        self.assertEqual([t['name'] for t in result['toolsets']], ['terminal', 'web'])
        self.assertEqual(result['toolsets'][1], {'name': 'web', 'description': 'web tools', 'tools': 2})
        self.assertEqual(result['mcp'], [{'name': 'faith', 'toolset': 'mcp-faith', 'tools': 0},
                                         {'name': 'unraid', 'toolset': 'mcp-unraid', 'tools': 3}])

    def test_counts_only_tools_a_chat_gets_and_lists_everything_when_all_is_on(self):
        config = ModuleType('hermes_cli.config')
        config.load_config = lambda: {'mcp_servers': {'ha': {}}}
        cli = ModuleType('hermes_cli'); cli.__path__ = []
        toolsets = ModuleType('toolsets')
        tools = {'web': ['web_search', 'web_extract'], 'terminal': ['terminal'], 'mcp-ha': ['ha1', 'ha2']}
        toolsets.resolve_toolset = lambda name: tools.get(name, [])
        toolsets.get_toolset = lambda name: {'description': name}
        toolsets.get_all_toolsets = lambda: {'web': {}, 'terminal': {}, 'hermes-cli': {}, 'mcp-ha': {}}
        tools_pkg = ModuleType('tools'); tools_pkg.__path__ = []
        tools_ts = ModuleType('tools.toolsets')
        tools_ts.enabled_mcp_server_names = lambda cfg: {'ha'}
        schemas = ModuleType('tools.schemas')
        # web_search's check failed and the ha server never connected
        schemas.get_tool_definitions = lambda **_k: [{'function': {'name': n}} for n in ('web_extract', 'terminal')]
        with patch.dict(sys.modules, {'hermes_cli': cli, 'hermes_cli.config': config, 'toolsets': toolsets,
                                      'tools': tools_pkg, 'tools.toolsets': tools_ts, 'tools.schemas': schemas}), \
                patch.multiple(bridge_runtime, _ensure_agent_imports=Mock(),
                               _load_enabled_toolsets=lambda: None, _load_disabled_toolsets=lambda: None):
            result = bridge_runtime._chat_tool_choices()
        self.assertEqual([(t['name'], t['tools']) for t in result['toolsets']], [('terminal', 1), ('web', 1)])
        self.assertEqual(result['mcp'], [{'name': 'ha', 'toolset': 'mcp-ha', 'tools': 0}])


if __name__ == '__main__':
    result = unittest.main(exit=False, verbosity=0).result
    if result.wasSuccessful():
        print('Hermes bridge chat tools verified')
    sys.exit(0 if result.wasSuccessful() else 1)

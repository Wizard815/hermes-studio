"""Studio's shell batching block flips Hermes's terminal hint, and back."""
import sys
import types
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'packages/server/src/modules/hermes/services/bridge/python'))
from bridge_bash_help import BATCHED, MARKER, ORIGINAL, apply_bash_help


def terminal():
    return {'type': 'function', 'function': {'name': 'terminal', 'description': 'Run shell commands.\n\n' + ORIGINAL + ' Output is cut.'}}


class BashHelpTests(unittest.TestCase):
    def test_block_in_instructions_rewrites_terminal_only(self):
        other = {'type': 'function', 'function': {'name': 'read_file', 'description': ORIGINAL}}
        agent = types.SimpleNamespace(tools=[terminal(), other])
        self.assertTrue(apply_bash_help(agent, 'rules\n\n' + MARKER + ' batch it'))
        self.assertIn(BATCHED, agent.tools[0]['function']['description'])
        self.assertNotIn(ORIGINAL, agent.tools[0]['function']['description'])
        self.assertEqual(other['function']['description'], ORIGINAL)
        self.assertFalse(apply_bash_help(agent, MARKER), 'no change the second time')

    def test_block_gone_restores_the_original(self):
        agent = types.SimpleNamespace(tools=[terminal()])
        apply_bash_help(agent, MARKER)
        self.assertTrue(apply_bash_help(agent, 'no block here'))
        self.assertIn(ORIGINAL, agent.tools[0]['function']['description'])
        self.assertFalse(apply_bash_help(agent, None))

    def test_odd_agents_are_left_alone(self):
        self.assertFalse(apply_bash_help(types.SimpleNamespace(tools=None), MARKER))
        self.assertFalse(apply_bash_help(types.SimpleNamespace(tools=['x', {'function': 'y'}]), MARKER))
        changed = types.SimpleNamespace(tools=[{'function': {'name': 'terminal', 'description': 'Hermes reworded it.'}}])
        self.assertFalse(apply_bash_help(changed, MARKER))


if __name__ == '__main__':
    unittest.main(verbosity=2)

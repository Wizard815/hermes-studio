package com.ekkostudio.own

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test

class StudioCliTest {
    @Test
    fun opensStudioCliInAVisibleTermuxSessionAtHome() {
        assertEquals("command -v ithaca >/dev/null && exec ithaca; exec studio-cli", StudioCli.OPEN.script)
        assertEquals(Termux.HOME, StudioCli.OPEN.workdir)
        // On screen: the person types in it, so it must not run in the background.
        assertEquals(false, StudioCli.OPEN.background)
        val extras = Termux.extras(StudioCli.OPEN)
        assertEquals(Termux.BASH, extras[Termux.EXTRA_PATH])
        assertArrayEquals(arrayOf("-c", "command -v ithaca >/dev/null && exec ithaca; exec studio-cli"), extras[Termux.EXTRA_ARGUMENTS] as Array<*>)
        assertEquals(false, extras[Termux.EXTRA_BACKGROUND])
    }

    @Test
    fun onlyNotFoundAndTermuxRefusalsAreProblems() {
        assertEquals(StudioCli.Outcome.Done, StudioCli.outcome(mapOf("exitCode" to 0)))
        // Leaving the chat with Ctrl-C is not a failure to report.
        assertEquals(StudioCli.Outcome.Done, StudioCli.outcome(mapOf("exitCode" to 130, "stderr" to "interrupt")))
        assertEquals(StudioCli.Outcome.Done, StudioCli.outcome(emptyMap()))
        assertEquals(StudioCli.Outcome.NotInstalled, StudioCli.outcome(mapOf("exitCode" to 127, "stderr" to "bash: ithaca: command not found")))
        assertEquals(
            StudioCli.Outcome.TermuxNotSetUp,
            StudioCli.outcome(mapOf("error" to "RUN_COMMAND requires allow-external-apps property to be set to true")),
        )
        assertEquals(StudioCli.Outcome.Failed("Termux is busy"), StudioCli.outcome(mapOf("error" to "Termux is busy")))
    }
}

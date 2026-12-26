package com.ekkostudio.own

/**
 * Ithaca (docs/ithaca.md), the terminal agent, on this phone: it is a
 * program inside Termux, opened in a Termux session on screen so the person
 * types in a real terminal. Like every Termux command from this app, opening
 * it is confirmed first. With the phone AI running it can use the phone's own
 * model (127.0.0.1:8081), so nothing has to leave the phone.
 */
object StudioCli {
    /** Falls back to the old name on a phone whose Termux copy is from before the rename. */
    private const val SCRIPT = "command -v ithaca >/dev/null && exec ithaca; exec studio-cli"

    /** `ithaca` in a visible Termux session, in Termux's home folder. */
    val OPEN: Termux.Command = checkNotNull(Termux.command(SCRIPT, null, background = false))

    sealed interface Outcome {
        data object Done : Outcome

        /** Termux refused because `allow-external-apps` is not enabled. */
        data object TermuxNotSetUp : Outcome

        /** bash could not find `ithaca`: it was never installed in Termux. */
        data object NotInstalled : Outcome

        data class Failed(val message: String) : Outcome
    }

    /**
     * Maps a Termux result (see [Termux.result]) to what the person is told. The session's own exit
     * code is the chat ending (Ctrl-C gives a non-zero one), so only "not found" (127) is a failure.
     */
    fun outcome(result: Map<String, Any?>): Outcome {
        val error = (result["error"] as? String)?.takeIf { it.isNotBlank() }
        if (error != null) return if (error.contains("allow-external-apps", ignoreCase = true)) Outcome.TermuxNotSetUp else Outcome.Failed(error)
        return if (result["exitCode"] as? Int == 127) Outcome.NotInstalled else Outcome.Done
    }
}

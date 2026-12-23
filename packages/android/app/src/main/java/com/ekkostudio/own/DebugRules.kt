package com.ekkostudio.own

/**
 * The rules of the debugging switch, free of Android so they can be tested off-device
 * (docs/debug-switch.md). Times are `SystemClock.elapsedRealtime()` milliseconds.
 */
object DebugRules {
    enum class Kind { USB, WIFI }

    /** Minutes debugging may stay on; [NEVER] means until the person turns it off. */
    const val NEVER = 0
    val CHOICES = listOf(15, 30, 60, 240, NEVER)
    const val DEFAULT_MINUTES = 30

    /** Wi-Fi debugging listens on the network, so it always ends, whatever the person picked. */
    const val WIFI_MAX_MINUTES = 60

    fun minutes(kind: Kind, chosen: Int): Int {
        val picked = if (chosen in CHOICES) chosen else DEFAULT_MINUTES
        if (kind == Kind.USB) return picked
        return if (picked == NEVER) WIFI_MAX_MINUTES else minOf(picked, WIFI_MAX_MINUTES)
    }

    sealed interface Step {
        /** It is off: forget any deadline. */
        data object Clear : Step
        /** Time is up. */
        data object TurnOff : Step
        /** Leave it on, until [until] (null: no deadline). */
        data class Keep(val until: Long?) : Step
    }

    /**
     * What to do with one kind of debugging now. Something turned on outside the app (Android's
     * settings, or the adb session that granted the permission) has no deadline yet and gets one.
     */
    fun next(on: Boolean, until: Long?, now: Long, minutes: Int): Step {
        if (!on) return Step.Clear
        if (minutes == NEVER) return Step.Keep(null)
        val limit = minutes * 60_000L
        // A deadline further away than the limit is from before a restart or a shorter choice.
        if (until == null || until - now > limit) return Step.Keep(now + limit)
        return if (until <= now) Step.TurnOff else Step.Keep(until)
    }

    /**
     * After a restart the old deadlines mean nothing (the clock starts at zero), so whatever has a
     * limit goes off. That leaves only USB debugging the person chose to keep on.
     */
    fun offAfterRestart(kind: Kind, chosen: Int): Boolean = minutes(kind, chosen) != NEVER

    /**
     * True when this Android lets any computer in without asking: adbd skips the "Allow USB
     * debugging?" question, and the Wi-Fi pairing code, unless `ro.adb.secure` is 1. Some custom
     * ROMs ship it that way. An unreadable value counts as open.
     */
    fun openToAnyone(roAdbSecure: String?): Boolean = roAdbSecure?.trim() != "1"

    /**
     * True when a computer that was let in may also get root (`adb root`). Only Android's "user"
     * builds always leave that out; many custom ROMs are "userdebug", and one of them allowed root
     * with `ro.debuggable` at 0, so that value proves nothing. An app can't tell whether root really
     * works, so this warns and blocks nothing.
     */
    fun mayGiveRoot(buildType: String?): Boolean = buildType?.trim() != "user"

    enum class Block { NO_PERMISSION, NOT_SUPPORTED, OPEN_TO_ANYONE }

    /** Why [kind] can't be turned on here, or null when it can. Turning off is never blocked. */
    fun block(kind: Kind, granted: Boolean, supported: Boolean, open: Boolean): Block? = when {
        !supported -> Block.NOT_SUPPORTED
        !granted -> Block.NO_PERMISSION
        kind == Kind.WIFI && open -> Block.OPEN_TO_ANYONE
        else -> null
    }
}

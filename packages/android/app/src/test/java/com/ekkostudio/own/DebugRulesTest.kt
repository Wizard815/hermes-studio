package com.ekkostudio.own

import com.ekkostudio.own.DebugRules.Block
import com.ekkostudio.own.DebugRules.Kind
import com.ekkostudio.own.DebugRules.Step
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DebugRulesTest {
    private val minute = 60_000L

    @Test
    fun wifiAlwaysHasALimit() {
        assertEquals(DebugRules.NEVER, DebugRules.minutes(Kind.USB, DebugRules.NEVER))
        assertEquals(60, DebugRules.minutes(Kind.WIFI, DebugRules.NEVER))
        assertEquals(60, DebugRules.minutes(Kind.WIFI, 240))
        assertEquals(15, DebugRules.minutes(Kind.WIFI, 15))
        // A value the app never offers falls back to the default.
        assertEquals(30, DebugRules.minutes(Kind.USB, 100_000))
    }

    @Test
    fun turnsOffWhenTimeIsUpAndNotBefore() {
        val until = 30 * minute
        assertEquals(Step.Keep(until), DebugRules.next(true, until, until - 1, 30))
        assertEquals(Step.TurnOff, DebugRules.next(true, until, until, 30))
        assertEquals(Step.TurnOff, DebugRules.next(true, until, until + 5 * minute, 30))
        assertEquals(Step.Clear, DebugRules.next(false, until, until, 30))
    }

    @Test
    fun debuggingTurnedOnElsewhereGetsALimit() {
        assertEquals(Step.Keep(100 + 30 * minute), DebugRules.next(true, null, 100, 30))
        assertEquals(Step.Keep(null), DebugRules.next(true, null, 100, DebugRules.NEVER))
    }

    @Test
    fun aDeadlineBeyondTheLimitIsShortened() {
        assertEquals(Step.Keep(15 * minute), DebugRules.next(true, 240 * minute, 0, 15))
    }

    @Test
    fun aRestartTurnsOffWhateverHasALimit() {
        assertTrue(DebugRules.offAfterRestart(Kind.USB, 30))
        assertFalse(DebugRules.offAfterRestart(Kind.USB, DebugRules.NEVER))
        assertTrue(DebugRules.offAfterRestart(Kind.WIFI, DebugRules.NEVER))
    }

    @Test
    fun onlyAnExplicitOneCountsAsSecure() {
        assertFalse(DebugRules.openToAnyone("1\n"))
        for (value in listOf("0", "", "true", null)) assertTrue(DebugRules.openToAnyone(value))
    }

    @Test
    fun onlyAUserBuildIsFreeOfTheRootWarning() {
        assertFalse(DebugRules.mayGiveRoot("user"))
        for (value in listOf("userdebug", "eng", "", null)) assertTrue(DebugRules.mayGiveRoot(value))
    }

    @Test
    fun wifiIsBlockedWhereAndroidLetsAnyoneIn() {
        assertEquals(Block.OPEN_TO_ANYONE, DebugRules.block(Kind.WIFI, granted = true, supported = true, open = true))
        assertNull(DebugRules.block(Kind.USB, granted = true, supported = true, open = true))
        assertNull(DebugRules.block(Kind.WIFI, granted = true, supported = true, open = false))
        assertEquals(Block.NO_PERMISSION, DebugRules.block(Kind.USB, granted = false, supported = true, open = false))
        assertEquals(Block.NOT_SUPPORTED, DebugRules.block(Kind.WIFI, granted = true, supported = false, open = false))
    }

    @Test
    fun theStudioPageCanOnlyOpenTheScreen() {
        assertEquals(StudioBridge.Request.DebugPanel, StudioBridge.parse("""{"type":"debug.panel","on":true}"""))
        for (type in listOf("debug.on", "debug.usb", "debug.wifi", "debug.off")) assertNull(StudioBridge.parse("""{"type":"$type"}"""))
        assertTrue(StudioBridge.documentStartScript(termuxInstalled = false).contains("openDebugSwitch"))
    }
}

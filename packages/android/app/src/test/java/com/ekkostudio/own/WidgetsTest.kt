package com.ekkostudio.own

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WidgetsTest {
    private val water = """{"id":"w_water12345","title":"Cups today","kind":"counter","color":"blue","background":"#1e3a78","icon":"drop","view":{"kind":"counter","value":5,"goal":8,"unit":"Cup","canUndo":true},"error":""}"""
    private val shopping = """{"id":"w_shop123456","title":"Shopping","kind":"list","background":"#2a3d1c","icon":"bag","view":{"kind":"list","left":4,"items":[{"id":"a1","title":"Milk","done":true},{"id":"../x","title":"Bad"},{"id":"b2","title":"Eggs","done":false},{"id":"c3","title":"Bread"},{"id":"d4","title":"Jam"},{"id":"e5","title":"Tea"}]},"error":""}"""
    private val broken = """{"id":"w_next1234567","title":"Next","kind":"next","background":"javascript:x","icon":"nope","view":{"kind":"empty","text":"Can't load right now"},"error":"ALLGlance is unreachable"}"""

    @Test
    fun parsesTheListAndSkipsBadEntries() {
        val widgets = Widgets.parseList("""{"widgets":[$water,{"id":"bad","kind":"counter"},{"id":"w_kind123456","kind":"shell"},$shopping,$broken]}""")!!
        assertEquals(listOf("w_water12345", "w_shop123456", "w_next1234567"), widgets.map { it.id })
        assertEquals("5 of 8", Widgets.headline(widgets[0]))
        assertTrue(widgets[0].canUndo)
        assertEquals(0xFF1E3A78.toInt(), widgets[0].color)
        // Bad item ids are dropped and at most four rows are kept.
        assertEquals(listOf("a1", "b2", "c3", "d4"), widgets[1].items.map { it.id })
        assertEquals("4 left", Widgets.headline(widgets[1]))
        // A bad colour or icon falls back; the error is shown small.
        assertEquals(0xFF26313D.toInt(), widgets[2].color)
        assertEquals("⭐", Widgets.glyph(widgets[2].icon))
        assertEquals("Can't load right now", Widgets.headline(widgets[2]))
        assertEquals("ALLGlance is unreachable", widgets[2].error)
        assertNull(Widgets.parseList("not json"))
        assertNull(Widgets.parseList("""{"items":[]}"""))
    }

    @Test
    fun sendsOnlyListedActions() {
        assertEquals("/api/studio/widgets/device/w_water12345/act", Widgets.actPath("w_water12345"))
        assertNull(Widgets.actPath("../make"))
        assertEquals("add", JSONObject(Widgets.actBody("add")!!).getString("action"))
        assertEquals("b2", JSONObject(Widgets.actBody("toggle", item = "b2")!!).getString("item"))
        assertEquals("Milk 2%", JSONObject(Widgets.actBody("add", text = "  Milk\n2%  ")!!).getString("text").replace("  ", " "))
        assertNull(Widgets.actBody("exec"))
        assertNull(Widgets.actBody("toggle", item = "../x"))
    }

    @Test
    fun readsOneWidgetAfterATap() {
        assertEquals(5, Widgets.parseOne("""{"widget":$water}""")!!.value)
        assertNull(Widgets.parseOne("""{"error":"Nothing to undo."}"""))
    }

    @Test
    fun countdownWords() {
        val now = 1_000_000_000L
        assertEquals("Now", Widgets.countdown(now, now))
        assertEquals("In 49 min", Widgets.countdown(now + 49 * 60_000L, now))
        assertEquals("In 3 h 10 min", Widgets.countdown(now + 190 * 60_000L, now))
        assertEquals("In 4 days", Widgets.countdown(now + 4 * 86_400_000L + 1, now))
    }

    @Test
    fun remembersWhichWidgetEachHomeScreenWidgetShows() {
        val links = mapOf(7 to "w_water12345", 9 to "w_shop123456", 11 to "bad id")
        val encoded = Widgets.encodeLinks(links)
        assertEquals(mapOf(7 to "w_water12345", 9 to "w_shop123456"), Widgets.decodeLinks(encoded))
        assertEquals(emptyMap<Int, String>(), Widgets.decodeLinks(null))
        assertEquals(mapOf(3 to "w_abcdefgh"), Widgets.decodeLinks("x=w_bad,3=w_abcdefgh,4=../x"))
    }
}

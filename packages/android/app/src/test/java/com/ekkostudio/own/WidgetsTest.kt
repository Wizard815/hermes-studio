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

    private val custom = """{"id":"w_day12345678","title":"Today","kind":"custom","background":"#0f3d3a","icon":"home","view":{"kind":"custom","root":
        {"id":"0","type":"column","gap":99,"pad":-4,"children":[
          {"id":"0.0","type":"text","text":"9:30 AM  Dentist","size":"l","bold":true,"color":"muted","lines":9},
          {"id":"0.1","type":"webview","text":"<script>"},
          {"id":"../0","type":"text","text":"bad id"},
          {"id":"0.3","type":"row","children":[
            {"id":"0.3.0","type":"button","text":"+ Cup","tap":true,"bg":"blue"},
            {"id":"0.3.1","type":"chip","text":"Open","tap":true,"open":"/hermes/chat"},
            {"id":"0.3.2","type":"chip","text":"Sneaky","tap":true,"open":"//evil.example/x"}
          ]},
          {"id":"0.4","type":"progress","progress":4000},
          {"id":"0.5","type":"spark","points":[1,2,"x",3]},
          {"id":"0.6","type":"list","checkable":true,"items":[{"id":"i1","title":"Milk"},{"id":"bad id","title":"Gone"}]},
          {"id":"0.7","type":"list","checkable":false,"items":[{"id":"Dentist at 9","title":"Dentist","sub":"9:30 AM"}]}
        ]}}}"""

    @Test
    fun parsesACustomLayoutAndDropsWhatItCannotDraw() {
        val widget = Widgets.parseWidget(JSONObject(custom))!!
        assertEquals("custom", widget.view)
        val root = widget.root!!
        assertEquals(listOf("0.0", "0.3", "0.4", "0.5", "0.6", "0.7"), root.children.map { it.id })
        assertEquals(24, root.gap)
        assertEquals(0, root.pad)
        val text = root.children[0]
        assertEquals(19f, text.size)
        assertEquals(6, text.lines)
        assertEquals(0xFFC9D1D9.toInt(), text.color)
        val row = root.children[1]
        assertEquals(0xFF60A5FA.toInt(), row.children[0].bg)
        assertEquals("/hermes/chat", row.children[1].open)
        assertEquals("", row.children[2].open)
        assertEquals(1000, root.children[2].progress)
        assertEquals(listOf(1f, 2f, 3f), root.children[3].points)
        assertEquals(listOf("i1"), root.children[4].items.map { it.id })
        // Items that are only shown keep their words without an id.
        assertEquals("", root.children[5].items[0].id)
        assertEquals("9:30 AM", root.children[5].items[0].sub)
        assertEquals(10, Widgets.walk(root).size)
    }

    @Test
    fun aCustomWidgetWithNoTreeShowsWords() {
        val widget = Widgets.parseWidget(JSONObject("""{"id":"w_day12345678","title":"T","kind":"custom","view":{"kind":"custom","root":{"id":"1","type":"text"}}}"""))!!
        assertEquals("empty", widget.view)
        assertNull(widget.root)
    }

    @Test
    fun capsHowManyPiecesAndHowDeep() {
        var deep = """{"id":"0.0.0.0.0.0.0","type":"text","text":"deep"}"""
        for (depth in 6 downTo 0) {
            val id = "0" + ".0".repeat(depth)
            deep = """{"id":"$id","type":"column","children":[$deep]}"""
        }
        val root = Widgets.parseNode(JSONObject(deep), 0, intArrayOf(Widgets.MAX_NODES))!!
        assertEquals(Widgets.MAX_DEPTH, Widgets.walk(root).size)
        val kids = (0 until 12).joinToString(",") { """{"id":"0.$it","type":"text","text":"x"}""" }
        val wide = Widgets.parseNode(JSONObject("""{"id":"0","type":"column","children":[$kids]}"""), 0, intArrayOf(5))!!
        assertEquals(5, Widgets.walk(wide).size)
    }

    @Test
    fun tapsSendOnlyAPlace() {
        val tap = JSONObject(Widgets.actBody("tap", node = "0.3.0")!!)
        assertEquals(setOf("action", "node"), tap.keys().asSequence().toSet())
        assertEquals("0.3.0", tap.getString("node"))
        val tick = JSONObject(Widgets.actBody("tap", item = "i1", node = "0.6")!!)
        assertEquals("i1", tick.getString("item"))
        assertNull(Widgets.actBody("tap"))
        assertNull(Widgets.actBody("tap", node = "../0"))
        assertNull(Widgets.actBody("tap", node = "0.123"))
        assertNull(Widgets.actBody("add", node = "0.1"))
    }

    @Test
    fun linksStayOnTheStudioServer() {
        assertEquals("studio-own://open?url=https%3A%2F%2Fstudio.example%2F%23%2Fhermes%2Fchat", Widgets.openLink("https://studio.example/", "/hermes/chat"))
        assertNull(Widgets.openLink("https://studio.example", "//evil.example"))
        assertNull(Widgets.openLink("https://studio.example", "/../x"))
        assertNull(Widgets.openLink("javascript:alert(1)", "/hermes"))
        assertNull(Widgets.openLink(null, "/hermes"))
        assertEquals("ekkostudio-own://chat?text=How%20are%20the%20GPUs%3F", Widgets.chatLink("How are the GPUs?"))
        assertNull(Widgets.chatLink("  "))
        assertEquals("In 100%% %s", Widgets.timerFormat("In 100%"))
        assertEquals("%s", Widgets.timerFormat(""))
        assertEquals(listOf(1f, 0.5f, 0f), Widgets.sparkline(listOf(0f, 5f, 10f)))
        assertEquals(listOf(0.5f, 0.5f), Widgets.sparkline(listOf(3f, 3f)))
    }

    @Test
    fun linkTapsTryTheAppThenTheWebsiteAndOnlyWhatStudioCouldSend() {
        assertEquals(
            listOf(
                Widgets.LinkTry("app-link", "https://faith.example/board", "family.faith.app"),
                Widgets.LinkTry("app", "", "family.faith.app"),
                Widgets.LinkTry("web", "https://faith.example/board", ""),
            ),
            Widgets.linkTries("https://faith.example/board", "family.faith.app"),
        )
        assertEquals(listOf(Widgets.LinkTry("app", "", "dash.app")), Widgets.linkTries("", "dash.app"))
        assertEquals(listOf(Widgets.LinkTry("web", "http://10.0.0.5:8097/", "")), Widgets.linkTries("http://10.0.0.5:8097/", "not a package"))
        assertEquals("", Widgets.webLink("javascript:alert(1)"))
        assertEquals("", Widgets.webLink("intent://x#Intent;end"))
        assertEquals("", Widgets.webLink("https://user:pw@site.example/"))
        assertEquals("", Widgets.webLink("https://site.example/a b"))
        val node = Widgets.parseNode(JSONObject("""{"id":"0","type":"button","text":"Go","tap":true,"link":"file:///sdcard/x","app":"family.faith.app"}"""), 0, intArrayOf(60))
        assertEquals("", node?.link)
        assertEquals("family.faith.app", node?.app)
    }
}

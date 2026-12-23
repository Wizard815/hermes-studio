package com.ekkostudio.own

import org.json.JSONArray
import org.json.JSONObject

/**
 * Home screen widgets (docs/widgets.md): what Studio sends the phone and
 * what the phone sends back. A widget is data: a kind the app has a layout
 * for, a colour, an icon and a few values. Taps send one of four listed
 * actions. No Android classes here, so it is unit tested on the JVM.
 */
object Widgets {
    const val LIST_PATH = "/api/studio/widgets/device"
    const val MAX_ITEMS = 4

    val KINDS = setOf("counter", "list", "next", "countdown", "note", "approvals", "custom", "empty")
    val ACTIONS = setOf("add", "undo", "toggle", "clear-done", "tap")

    /** The pieces a custom layout is made of (shared/widget-layout.ts). Anything else is dropped. */
    val NODE_TYPES = setOf("column", "row", "stack", "text", "icon", "chip", "progress", "spark", "list", "button", "timer", "spacer", "divider")
    const val MAX_NODES = 80
    const val MAX_DEPTH = 7
    private val nodeId = Regex("^0(\\.\\d{1,2}){0,6}$")
    private val pagePath = Regex("^/[A-Za-z0-9/_.?=&%-]{0,119}$")
    val TEXT_SP = mapOf("xs" to 11f, "s" to 13f, "m" to 15f, "l" to 19f, "xl" to 26f, "xxl" to 38f)
    val NODE_COLORS: Map<String, Int> = mapOf<String, Long>(
        "auto" to 0xFFFFFFFF, "muted" to 0xFFC9D1D9, "white" to 0xFFFFFFFF, "black" to 0xFF111111, "green" to 0xFF4ADE80,
        "red" to 0xFFF87171, "amber" to 0xFFFBBF24, "blue" to 0xFF60A5FA, "purple" to 0xFFC084FC, "teal" to 0xFF2DD4BF,
        "pink" to 0xFFF472B6, "glass" to 0x33FFFFFF,
    ).mapValues { it.value.toInt() }

    private val widgetId = Regex("^w_[A-Za-z0-9_-]{6,40}$")
    private val itemId = Regex("^[A-Za-z0-9_-]{1,40}$")
    private val hex = Regex("^#[0-9a-fA-F]{6}$")

    private val ICONS = mapOf(
        "calendar" to "📅", "drop" to "💧", "bag" to "🛍️", "clock" to "⏰", "check" to "✅", "star" to "⭐",
        "note" to "📝", "bolt" to "⚡", "home" to "🏠", "heart" to "❤️", "pill" to "💊", "dumbbell" to "🏋️",
    )

    fun glyph(icon: String): String = ICONS[icon] ?: "⭐"

    data class Item(val id: String, val title: String, val done: Boolean, val sub: String = "")

    /**
     * One piece of a custom layout, with every value filled in by Studio.
     * [id] is its place in the tree ("0.2.1"); a tap sends only that back.
     */
    data class Node(
        val id: String,
        val type: String,
        val text: String = "",
        val size: Float? = null,
        val bold: Boolean = false,
        val color: Int? = null,
        val bg: Int? = null,
        val align: String = "start",
        val gap: Int = 0,
        val pad: Int? = null,
        val lines: Int = 0,
        val icon: String = "",
        /** progress: 0-1000 */
        val progress: Int = 0,
        val points: List<Float> = emptyList(),
        val items: List<Item> = emptyList(),
        val checkable: Boolean = false,
        val at: Long = 0,
        val tap: Boolean = false,
        val confirm: String = "",
        val input: String = "",
        val open: String = "",
        val chat: String = "",
        /** link: a website to open (http or https). */
        val link: String = "",
        /** link: an app to open first, when it is on the phone. */
        val app: String = "",
        val children: List<Node> = emptyList(),
    )

    data class Widget(
        val id: String,
        val title: String,
        /** The widget's kind (what it is), as Studio keeps it. */
        val kind: String,
        /** What to draw now; `empty` when there is nothing (or the source failed). */
        val view: String,
        val color: Int,
        val icon: String,
        val value: Int = 0,
        val goal: Int = 0,
        val unit: String = "",
        val canUndo: Boolean = false,
        val items: List<Item> = emptyList(),
        val left: Int = 0,
        val headline: String = "",
        val at: Long = 0,
        val end: Long = 0,
        val allDay: Boolean = false,
        val lines: List<String> = emptyList(),
        val count: Int = 0,
        val text: String = "",
        val error: String = "",
        val root: Node? = null,
    )

    /** `#rrggbb` as an opaque colour; a slate grey for anything else. */
    fun color(value: String): Int =
        if (hex.matches(value)) (0xFF000000 or value.substring(1).toLong(16)).toInt() else 0xFF26313D.toInt()

    private fun line(value: String, max: Int): String = value.replace(Regex("[\\u0000-\\u001f\\u007f]"), " ").trim().take(max)

    private fun lines(array: JSONArray?, max: Int): List<String> =
        if (array == null) emptyList() else (0 until array.length()).map { line(array.optString(it), 60) }.filter { it.isNotEmpty() }.take(max)

    fun parseWidget(json: JSONObject): Widget? {
        val id = json.optString("id")
        val kind = json.optString("kind")
        if (!widgetId.matches(id) || kind !in KINDS) return null
        val view = json.optJSONObject("view") ?: JSONObject()
        val viewKind = view.optString("kind").takeIf { it in KINDS } ?: "empty"
        val base = Widget(
            id = id,
            title = line(json.optString("title"), 40).ifEmpty { "Widget" },
            kind = kind,
            view = viewKind,
            color = color(json.optString("background")),
            icon = json.optString("icon"),
            error = line(json.optString("error"), 160),
        )
        return when (viewKind) {
            "counter" -> base.copy(
                value = view.optInt("value").coerceIn(0, 99_999),
                goal = view.optInt("goal").coerceIn(0, 999),
                unit = line(view.optString("unit"), 12),
                canUndo = view.optBoolean("canUndo"),
            )
            "list" -> {
                val array = view.optJSONArray("items") ?: JSONArray()
                val items = (0 until array.length()).mapNotNull { index ->
                    val item = array.optJSONObject(index) ?: return@mapNotNull null
                    val itemKey = item.optString("id")
                    if (!itemId.matches(itemKey)) null else Item(itemKey, line(item.optString("title"), 60), item.optBoolean("done"))
                }
                base.copy(items = items.take(MAX_ITEMS), left = view.optInt("left").coerceAtLeast(0))
            }
            "next" -> base.copy(headline = line(view.optString("title"), 80), at = view.optLong("at"), end = view.optLong("end"), allDay = view.optBoolean("allDay"), lines = lines(view.optJSONArray("lines"), 3))
            "countdown" -> base.copy(headline = line(view.optString("title"), 80), at = view.optLong("at"))
            "note" -> base.copy(text = line(view.optString("text"), 280))
            "approvals" -> base.copy(count = view.optInt("count").coerceAtLeast(0), lines = lines(view.optJSONArray("lines"), 3))
            "custom" -> {
                val root = view.optJSONObject("root")?.let { parseNode(it, 0, intArrayOf(MAX_NODES)) }
                if (root == null) base.copy(view = "empty", text = "Nothing to show yet") else base.copy(root = root)
            }
            else -> base.copy(text = line(view.optString("text"), 120))
        }
    }

    /**
     * One piece of a custom layout. Unknown types, bad ids and anything past
     * [MAX_NODES] or [MAX_DEPTH] are dropped; numbers are kept in range.
     */
    fun parseNode(json: JSONObject, depth: Int, budget: IntArray): Node? {
        val id = json.optString("id")
        val type = json.optString("type")
        if (depth >= MAX_DEPTH || budget[0] <= 0 || !nodeId.matches(id) || type !in NODE_TYPES) return null
        budget[0]--
        val kids = json.optJSONArray("children")
        val children = if (kids == null || type !in setOf("column", "row", "stack")) emptyList()
        else (0 until minOf(kids.length(), 12)).mapNotNull { kids.optJSONObject(it)?.let { kid -> parseNode(kid, depth + 1, budget) } }
        val rawItems = json.optJSONArray("items")
        val checkable = json.optBoolean("checkable")
        val items = if (rawItems == null) emptyList() else (0 until minOf(rawItems.length(), 8)).mapNotNull { index ->
            val item = rawItems.optJSONObject(index) ?: return@mapNotNull null
            val key = item.optString("id")
            // Items that can be ticked need an id Studio could have sent; others are only shown.
            if (checkable && !itemId.matches(key)) return@mapNotNull null
            Item(if (itemId.matches(key)) key else "", line(item.optString("title"), 60), item.optBoolean("done"), line(item.optString("sub"), 40))
        }
        val rawPoints = json.optJSONArray("points")
        val points = if (rawPoints == null) emptyList() else (0 until minOf(rawPoints.length(), 40)).mapNotNull { rawPoints.optDouble(it).takeIf { v -> v.isFinite() }?.toFloat() }
        val open = json.optString("open").takeIf { pagePath.matches(it) && !it.contains("//") && !it.contains("..") }.orEmpty()
        return Node(
            id = id,
            type = type,
            text = line(json.optString("text"), 200),
            size = TEXT_SP[json.optString("size")],
            bold = json.optBoolean("bold"),
            color = NODE_COLORS[json.optString("color")],
            bg = NODE_COLORS[json.optString("bg")],
            align = json.optString("align").takeIf { it in setOf("start", "center", "end") } ?: "start",
            gap = json.optInt("gap").coerceIn(0, 24),
            pad = if (json.has("pad")) json.optInt("pad").coerceIn(0, 24) else null,
            lines = json.optInt("lines").coerceIn(0, 6),
            icon = json.optString("icon").take(16),
            progress = json.optInt("progress").coerceIn(0, 1000),
            points = points,
            items = items,
            checkable = checkable,
            at = json.optLong("at").coerceAtLeast(0),
            tap = json.optBoolean("tap"),
            confirm = line(json.optString("confirm"), 120),
            input = line(json.optString("input"), 60),
            open = open,
            chat = line(json.optString("chat"), 400),
            link = webLink(json.optString("link")),
            app = json.optString("app").takeIf { appId.matches(it) }.orEmpty(),
            children = children,
        )
    }

    private val appId = Regex("^[a-zA-Z][a-zA-Z0-9_]*(\\.[a-zA-Z][a-zA-Z0-9_]*)+$")

    /** A website Studio could have sent: http(s), a host, no user or password, one line; else "". */
    fun webLink(raw: String): String {
        if (raw.length > 400 || raw.any { it.isWhitespace() || it == '"' || it == '<' || it == '>' }) return ""
        val uri = try { java.net.URI(raw) } catch (e: Exception) { return "" }
        val scheme = uri.scheme?.lowercase()
        if ((scheme != "http" && scheme != "https") || uri.host.isNullOrEmpty() || uri.rawUserInfo != null) return ""
        return raw
    }

    /** One way to open a link tap: the app at the website's address, the app itself, or the website in the browser. */
    data class LinkTry(val how: String, val url: String, val app: String)

    /** The order a link tap tries: the app (at the address, then plain), then the browser. Only what Studio could have sent. */
    fun linkTries(url: String, app: String): List<LinkTry> {
        val web = webLink(url)
        val pkg = app.takeIf { appId.matches(it) }.orEmpty()
        return buildList {
            if (pkg.isNotEmpty() && web.isNotEmpty()) add(LinkTry("app-link", web, pkg))
            if (pkg.isNotEmpty()) add(LinkTry("app", "", pkg))
            if (web.isNotEmpty()) add(LinkTry("web", web, ""))
        }
    }

    /** The link that opens a Studio page in the app; null for a path Studio could not have sent. */
    fun openLink(server: String?, path: String): String? {
        val base = server?.trimEnd('/')?.takeIf { it.startsWith("http://") || it.startsWith("https://") } ?: return null
        if (!pagePath.matches(path) || path.contains("//") || path.contains("..")) return null
        return "studio-own://open?url=" + java.net.URLEncoder.encode("$base/#$path", "UTF-8")
    }

    /** The link that starts a new chat with [text] in the composer (you press Send). */
    fun chatLink(text: String): String? =
        line(text, 400).takeIf { it.isNotEmpty() }?.let { "ekkostudio-own://chat?text=" + java.net.URLEncoder.encode(it, "UTF-8").replace("+", "%20") }

    /** A Chronometer format: the timer's words, then the time. `%` in the words is kept as text. */
    fun timerFormat(text: String): String = (if (text.isBlank()) "" else text.replace("%", "%%") + " ") + "%s"

    /** Where the sparkline goes: y from 0 (top) to 1 (bottom) for each point, flat when they are all the same. */
    fun sparkline(points: List<Float>): List<Float> {
        if (points.isEmpty()) return emptyList()
        val low = points.min()
        val high = points.max()
        return if (high - low < 1e-6f) points.map { 0.5f } else points.map { 1f - (it - low) / (high - low) }
    }

    /** Every piece in a tree, the root first. */
    fun walk(node: Node): List<Node> = listOf(node) + node.children.flatMap { walk(it) }

    /** `{"widgets":[…]}` from the list route. Bad entries are skipped; null when it is not that shape. */
    fun parseList(body: String?): List<Widget>? {
        val json = try { JSONObject(body ?: return null) } catch (_: Exception) { return null }
        val array = json.optJSONArray("widgets") ?: return null
        return (0 until array.length()).mapNotNull { index -> array.optJSONObject(index)?.let(::parseWidget) }
    }

    /** `{"widget":{…}}` from an action. */
    fun parseOne(body: String?): Widget? {
        if (body == null) return null
        return try { JSONObject(body).optJSONObject("widget")?.let(::parseWidget) } catch (_: Exception) { null }
    }

    /** The action route for one widget; null for an id Studio could not have sent. */
    fun actPath(id: String): String? = if (widgetId.matches(id)) "$LIST_PATH/$id/act" else null

    /** The action body; null for an action that is not on the list. */
    fun actBody(action: String, item: String? = null, text: String? = null, node: String? = null): String? {
        if (action !in ACTIONS) return null
        if ((action == "tap") != (node != null)) return null
        val body = JSONObject().put("action", action)
        if (node != null) { if (!nodeId.matches(node)) return null; body.put("node", node) }
        if (item != null) { if (!itemId.matches(item)) return null; body.put("item", item) }
        if (text != null) body.put("text", line(text, 120))
        return body.toString()
    }

    /** The big line: "5 of 8", "4 to buy", "2 waiting". */
    fun headline(widget: Widget): String = when (widget.view) {
        "counter" -> if (widget.goal > 0) "${widget.value} of ${widget.goal}" else "${widget.value}"
        "list" -> if (widget.left == 0) "All done" else "${widget.left} left"
        "next", "countdown" -> widget.headline
        "note" -> widget.text
        "approvals" -> if (widget.count == 0) "All clear" else "${widget.count} waiting"
        else -> widget.text.ifEmpty { "Nothing yet" }
    }

    /** "In 48:59", "In 3 h 10 min", "In 2 days" until [at]. */
    fun countdown(at: Long, now: Long): String {
        val minutes = ((at - now) / 60_000L).coerceAtLeast(0)
        return when {
            minutes < 1 -> "Now"
            minutes < 60 -> "In $minutes min"
            minutes < 48 * 60 -> "In ${minutes / 60} h ${minutes % 60} min"
            else -> "In ${minutes / (24 * 60)} days"
        }
    }

    // --- which Studio widget each home screen widget shows ----------------------

    /** `appWidgetId=studioId` pairs, kept in the app's private preferences. */
    fun encodeLinks(links: Map<Int, String>): String =
        links.entries.filter { widgetId.matches(it.value) }.joinToString(",") { "${it.key}=${it.value}" }

    fun decodeLinks(value: String?): Map<Int, String> =
        value.orEmpty().split(',').mapNotNull { pair ->
            val parts = pair.split('=')
            val key = parts.getOrNull(0)?.toIntOrNull()
            val id = parts.getOrNull(1)
            if (key == null || id == null || !widgetId.matches(id)) null else key to id
        }.toMap()
}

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

    val KINDS = setOf("counter", "list", "next", "countdown", "note", "approvals", "empty")
    val ACTIONS = setOf("add", "undo", "toggle", "clear-done")

    private val widgetId = Regex("^w_[A-Za-z0-9_-]{6,40}$")
    private val itemId = Regex("^[A-Za-z0-9_-]{1,40}$")
    private val hex = Regex("^#[0-9a-fA-F]{6}$")

    private val ICONS = mapOf(
        "calendar" to "📅", "drop" to "💧", "bag" to "🛍️", "clock" to "⏰", "check" to "✅", "star" to "⭐",
        "note" to "📝", "bolt" to "⚡", "home" to "🏠", "heart" to "❤️", "pill" to "💊", "dumbbell" to "🏋️",
    )

    fun glyph(icon: String): String = ICONS[icon] ?: "⭐"

    data class Item(val id: String, val title: String, val done: Boolean)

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
            else -> base.copy(text = line(view.optString("text"), 120))
        }
    }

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
    fun actBody(action: String, item: String? = null, text: String? = null): String? {
        if (action !in ACTIONS) return null
        val body = JSONObject().put("action", action)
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

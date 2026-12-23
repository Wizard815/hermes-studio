package com.ekkostudio.own

import android.app.Activity
import android.app.AlertDialog
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.text.InputType
import android.text.SpannableString
import android.text.Spanned
import android.text.style.StyleSpan
import android.util.TypedValue
import android.view.Gravity
import android.text.format.DateFormat
import android.view.View
import android.widget.ArrayAdapter
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ListView
import android.widget.RemoteViews
import android.widget.TextView
import android.widget.Toast
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import org.json.JSONArray
import org.json.JSONObject
import java.util.Date
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

/**
 * Home screen widgets (docs/widgets.md). Each home screen widget shows one of
 * the widgets made in Studio (Settings → Android app → Widgets). Studio sends
 * what to show with the phone's key; the app draws it with one fixed layout
 * and sends back only the listed actions. Refreshed every 15 minutes, after
 * each tap, when approvals change, and when the app opens.
 */
object StudioWidgets {
    const val ACTION_TAP = "com.ekkostudio.own.WIDGET_TAP"
    const val EXTRA_STUDIO_ID = "studio_widget_id"
    const val EXTRA_ACTION = "widget_action"
    const val EXTRA_ITEM = "widget_item"
    const val EXTRA_NODE = "widget_node"
    const val EXTRA_CONFIRM = "widget_confirm"
    const val EXTRA_INPUT = "widget_input"
    private const val PREFS = "studio_widgets"
    private const val KEY_CACHE = "cache"
    private const val KEY_LINKS = "links"
    private const val WORK_NAME = "studio-widgets-refresh"
    private val ITEM_VIEWS = intArrayOf(R.id.widget_item0, R.id.widget_item1, R.id.widget_item2, R.id.widget_item3)

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun links(context: Context): Map<Int, String> = Widgets.decodeLinks(prefs(context).getString(KEY_LINKS, null))

    fun link(context: Context, appWidgetId: Int, studioId: String) {
        val next = links(context).toMutableMap().apply { put(appWidgetId, studioId) }
        prefs(context).edit().putString(KEY_LINKS, Widgets.encodeLinks(next)).apply()
    }

    fun unlink(context: Context, appWidgetIds: IntArray) {
        val next = links(context).toMutableMap().apply { appWidgetIds.forEach { remove(it) } }
        prefs(context).edit().putString(KEY_LINKS, Widgets.encodeLinks(next)).apply()
    }

    fun cached(context: Context): List<Widgets.Widget> = Widgets.parseList(prefs(context).getString(KEY_CACHE, null)).orEmpty()

    private fun saveCache(context: Context, body: String) = prefs(context).edit().putString(KEY_CACHE, body).apply()

    /** Put one widget Studio sent back after a tap into the cached list. */
    private fun replaceCached(context: Context, body: String) {
        val one = try { JSONObject(body).optJSONObject("widget") } catch (_: Exception) { null } ?: return
        val list = try { JSONObject(prefs(context).getString(KEY_CACHE, null) ?: "{}") } catch (_: Exception) { JSONObject() }
        val array = list.optJSONArray("widgets") ?: JSONArray()
        val next = JSONArray()
        var found = false
        for (i in 0 until array.length()) {
            val entry = array.optJSONObject(i) ?: continue
            if (entry.optString("id") == one.optString("id")) { next.put(one); found = true } else next.put(entry)
        }
        if (!found) next.put(one)
        saveCache(context, list.put("widgets", next).toString())
    }

    private fun ids(context: Context): IntArray =
        AppWidgetManager.getInstance(context).getAppWidgetIds(ComponentName(context, StudioWidgetProvider::class.java))

    fun drawAll(context: Context) {
        val manager = AppWidgetManager.getInstance(context)
        val widgets = cached(context).associateBy { it.id }
        val linked = links(context)
        for (id in ids(context)) manager.updateAppWidget(id, views(context, id, linked[id]?.let { widgets[it] }, linked.containsKey(id)))
    }

    /** Ask Studio for every widget and draw them. Runs on the caller's thread (never the main one). */
    fun refresh(context: Context): Boolean {
        val client = ApprovalAlertStore(context).client()
        if (client == null) { drawAll(context); return true }
        val response = client.widgets()
        if (response.status in 200..299 && Widgets.parseList(response.body) != null) saveCache(context, response.body)
        drawAll(context)
        return response.status in 200..299 || response.status == 401 || response.status == 403
    }

    fun refreshAsync(context: Context, done: () -> Unit = {}) {
        val app = context.applicationContext
        if (ids(app).isEmpty()) { done(); return }
        thread(name = "studio-widgets") { try { refresh(app) } catch (_: Exception) { } finally { done() } }
    }

    /** A tap on a widget button: send the action, then draw what Studio sent back. */
    fun act(context: Context, studioId: String, action: String, item: String? = null, text: String? = null, node: String? = null) {
        val app = context.applicationContext
        val client = ApprovalAlertStore(app).client()
        if (client == null) { toast(app, app.getString(R.string.widget_pair_first)); return }
        val response = client.widgetAct(studioId, action, item, text, node)
        if (response.status in 200..299 && Widgets.parseOne(response.body) != null) {
            replaceCached(app, response.body)
            drawAll(app)
        } else {
            val reason = try { JSONObject(response.body).optString("error") } catch (_: Exception) { "" }
            toast(app, reason.ifBlank { app.getString(R.string.widget_failed) }.take(160))
            refresh(app)
        }
    }

    private fun toast(context: Context, text: String) {
        Handler(Looper.getMainLooper()).post { Toast.makeText(context, text, Toast.LENGTH_SHORT).show() }
    }

    fun schedule(context: Context) {
        val request = PeriodicWorkRequestBuilder<WidgetRefreshWorker>(15, TimeUnit.MINUTES)
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .build()
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(WORK_NAME, ExistingPeriodicWorkPolicy.KEEP, request)
    }

    fun cancelSchedule(context: Context) {
        WorkManager.getInstance(context).cancelUniqueWork(WORK_NAME)
    }

    // --- drawing ------------------------------------------------------------------

    private fun broadcast(context: Context, appWidgetId: Int, slot: Int, studioId: String, action: String, item: String? = null): PendingIntent {
        val intent = Intent(context, StudioWidgetProvider::class.java).setAction(ACTION_TAP)
            .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
            .putExtra(EXTRA_STUDIO_ID, studioId)
            .putExtra(EXTRA_ACTION, action)
        if (item != null) intent.putExtra(EXTRA_ITEM, item)
        return PendingIntent.getBroadcast(context, appWidgetId * 16 + slot, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    private fun activity(context: Context, appWidgetId: Int, slot: Int, intent: Intent): PendingIntent =
        PendingIntent.getActivity(context, appWidgetId * 16 + slot, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

    private fun time(context: Context, at: Long): String = DateFormat.getTimeFormat(context).format(Date(at))

    fun views(context: Context, appWidgetId: Int, widget: Widgets.Widget?, linked: Boolean): RemoteViews {
        val views = RemoteViews(context.packageName, R.layout.widget_studio)
        for (id in intArrayOf(R.id.widget_timer, R.id.widget_sub, R.id.widget_items, R.id.widget_error, R.id.widget_buttons, R.id.widget_undo, R.id.widget_custom)) views.setViewVisibility(id, View.GONE)
        views.setViewVisibility(R.id.widget_big, View.VISIBLE)
        val open = activity(context, appWidgetId, 0, Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        if (widget == null) {
            views.setInt(R.id.widget_bg, "setColorFilter", Widgets.color(""))
            views.setTextViewText(R.id.widget_title, context.getString(R.string.app_name))
            val paired = ApprovalAlertStore(context).paired
            views.setTextViewText(R.id.widget_big, context.getString(if (!paired) R.string.widget_pair_first else if (linked) R.string.widget_loading else R.string.widget_pick))
            val pick = Intent(context, WidgetPickActivity::class.java)
                .setAction(AppWidgetManager.ACTION_APPWIDGET_CONFIGURE)
                .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            views.setOnClickPendingIntent(R.id.widget_root, if (paired && !linked) activity(context, appWidgetId, 1, pick) else open)
            return views
        }
        views.setInt(R.id.widget_bg, "setColorFilter", widget.color)
        views.setTextViewText(R.id.widget_title, "${Widgets.glyph(widget.icon)}  ${widget.title}")
        views.setOnClickPendingIntent(R.id.widget_root, open)
        views.setTextViewText(R.id.widget_big, Widgets.headline(widget))
        if (widget.error.isNotEmpty()) {
            views.setViewVisibility(R.id.widget_error, View.VISIBLE)
            views.setTextViewText(R.id.widget_error, widget.error)
        }
        when (widget.view) {
            "counter" -> {
                views.setViewVisibility(R.id.widget_buttons, View.VISIBLE)
                views.setTextViewText(R.id.widget_add, "+ ${widget.unit}".trim())
                views.setContentDescription(R.id.widget_add, context.getString(R.string.widget_add_one, widget.unit))
                views.setOnClickPendingIntent(R.id.widget_add, broadcast(context, appWidgetId, 2, widget.id, "add"))
                if (widget.canUndo) {
                    views.setViewVisibility(R.id.widget_undo, View.VISIBLE)
                    views.setOnClickPendingIntent(R.id.widget_undo, broadcast(context, appWidgetId, 3, widget.id, "undo"))
                }
            }
            "list" -> {
                views.setViewVisibility(R.id.widget_items, if (widget.items.isEmpty()) View.GONE else View.VISIBLE)
                widget.items.forEachIndexed { index, item ->
                    val id = ITEM_VIEWS[index]
                    views.setViewVisibility(id, View.VISIBLE)
                    views.setTextViewText(id, "${if (item.done) "☑" else "☐"}  ${item.title}")
                    views.setContentDescription(id, context.getString(if (item.done) R.string.widget_item_done else R.string.widget_item_open, item.title))
                    views.setOnClickPendingIntent(id, broadcast(context, appWidgetId, 4 + index, widget.id, "toggle", item.id))
                }
                for (index in widget.items.size until ITEM_VIEWS.size) views.setViewVisibility(ITEM_VIEWS[index], View.GONE)
                views.setViewVisibility(R.id.widget_buttons, View.VISIBLE)
                views.setTextViewText(R.id.widget_add, "+")
                views.setContentDescription(R.id.widget_add, context.getString(R.string.widget_add_item))
                val add = Intent(context, WidgetAddActivity::class.java)
                    .putExtra(EXTRA_STUDIO_ID, widget.id)
                    .putExtra("title", widget.title)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
                views.setOnClickPendingIntent(R.id.widget_add, activity(context, appWidgetId, 2, add))
            }
            "next" -> {
                views.setTextViewText(R.id.widget_big, if (widget.allDay) context.getString(R.string.widget_all_day) else time(context, widget.at))
                val sub = (listOf(widget.headline) + widget.lines.map { "•  $it" }).joinToString("\n")
                views.setViewVisibility(R.id.widget_sub, View.VISIBLE)
                views.setTextViewText(R.id.widget_sub, sub)
            }
            "countdown" -> {
                views.setTextViewText(R.id.widget_big, time(context, widget.at))
                views.setViewVisibility(R.id.widget_sub, View.VISIBLE)
                views.setTextViewText(R.id.widget_sub, widget.headline)
                val left = widget.at - System.currentTimeMillis()
                if (left in 1 until 24 * 3_600_000L) {
                    // A live "In 48:59" Android ticks itself.
                    views.setViewVisibility(R.id.widget_timer, View.VISIBLE)
                    views.setChronometer(R.id.widget_timer, SystemClock.elapsedRealtime() + left, context.getString(R.string.widget_in), true)
                    views.setChronometerCountDown(R.id.widget_timer, true)
                } else {
                    views.setViewVisibility(R.id.widget_error, View.VISIBLE)
                    views.setTextViewText(R.id.widget_error, Widgets.countdown(widget.at, System.currentTimeMillis()))
                }
            }
            "approvals" -> if (widget.lines.isNotEmpty()) {
                views.setViewVisibility(R.id.widget_sub, View.VISIBLE)
                views.setTextViewText(R.id.widget_sub, widget.lines.joinToString("\n") { "•  $it" })
            }
            "note" -> views.setFloat(R.id.widget_big, "setTextSize", if (widget.text.length > 40) 16f else 22f)
            "custom" -> widget.root?.let { root ->
                views.setViewVisibility(R.id.widget_big, View.GONE)
                // The layout is the whole widget: no title bar over it, and less edge.
                views.setViewVisibility(R.id.widget_title, View.GONE)
                val pad = (10 * context.resources.displayMetrics.density).toInt()
                views.setViewPadding(R.id.widget_body, pad, pad, pad, pad)
                views.setViewVisibility(R.id.widget_custom, View.VISIBLE)
                views.removeAllViews(R.id.widget_custom)
                views.addView(R.id.widget_custom, Drawer(context, appWidgetId, widget.id).draw(root, inRow = false))
            }
        }
        return views
    }
}

/**
 * Draws a custom layout (docs/widgets.md) with real views: one small layout
 * file per piece, nested with addView. Only values are set; a tap sends the
 * piece's place in the tree, and Studio looks up what it does.
 */
class Drawer(private val context: Context, private val appWidgetId: Int, private val studioId: String) {
    private val density = context.resources.displayMetrics.density
    private val server = ApprovalAlertStore(context).server

    private fun dp(value: Int): Int = (value * density).toInt()

    /**
     * [inRow]: the piece sits in a row. [fill]: it shares the row's width
     * (pieces in a row without a spacer do; with a spacer, the spacer takes
     * the room and the others keep their own size).
     */
    fun draw(node: Widgets.Node, inRow: Boolean, fill: Boolean = inRow): RemoteViews = when (node.type) {
        "column", "row", "stack" -> box(node, inRow)
        "text" -> text(node, if (fill) "fill" else if (inRow) "own" else "")
        "icon" -> text(node, if (inRow) "own" else "")
        "chip", "button" -> pill(node)
        "progress" -> progress(node, inRow)
        "spark" -> spark(node, inRow)
        "list" -> list(node, inRow)
        "timer" -> timer(node)
        "spacer" -> RemoteViews(context.packageName, R.layout.node_spacer)
        else -> RemoteViews(context.packageName, if (inRow) R.layout.node_divider_v else R.layout.node_divider_h)
    }

    private fun box(node: Widgets.Node, inRow: Boolean): RemoteViews {
        val layout = when (node.type) {
            "row" -> if (inRow) R.layout.node_row_w else R.layout.node_row
            "stack" -> R.layout.node_stack
            else -> if (inRow) R.layout.node_column_w else R.layout.node_column
        }
        val views = RemoteViews(context.packageName, layout)
        if (node.bg != null) {
            views.setViewVisibility(R.id.node_bg, View.VISIBLE)
            tint(views, R.id.node_bg, node.bg)
        }
        val pad = dp(node.pad ?: if (node.bg != null) 8 else 0)
        views.setViewPadding(R.id.node_box, pad, pad, pad, pad)
        val row = node.type == "row"
        val spacer = node.children.any { it.type == "spacer" }
        if (node.type != "stack") views.setInt(R.id.node_box, "setGravity", gravity(node.align, row))
        node.children.forEachIndexed { index, kid ->
            if (index > 0 && node.gap > 0 && node.type != "stack") {
                val gap = RemoteViews(context.packageName, R.layout.node_gap)
                if (row) gap.setViewPadding(R.id.node_gap, dp(node.gap), 0, 0, 0) else gap.setViewPadding(R.id.node_gap, 0, dp(node.gap), 0, 0)
                views.addView(R.id.node_box, gap)
            }
            views.addView(R.id.node_box, draw(kid, inRow = row, fill = row && !spacer))
        }
        tap(views, R.id.node_frame, node)
        return views
    }

    /** Colour a white shape. A colour filter keeps the shape's own alpha, so see-through colours ("glass") set the image's alpha too. */
    private fun tint(views: RemoteViews, viewId: Int, color: Int) {
        views.setInt(viewId, "setColorFilter", color or 0xFF000000.toInt())
        views.setInt(viewId, "setImageAlpha", (color ushr 24) and 0xFF)
    }

    private fun gravity(align: String, row: Boolean): Int {
        val along = when (align) { "center" -> if (row) Gravity.CENTER_VERTICAL else Gravity.CENTER_HORIZONTAL; "end" -> if (row) Gravity.BOTTOM else Gravity.END; else -> if (row) Gravity.TOP else Gravity.START }
        return if (row) along or Gravity.START else along or Gravity.TOP
    }

    private fun styled(text: String, bold: Boolean): CharSequence =
        if (!bold) text else SpannableString(text).apply { setSpan(StyleSpan(Typeface.BOLD), 0, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE) }

    /** [width]: "" the whole width, "fill" a share of a row, "own" just the text's width. */
    private fun text(node: Widgets.Node, width: String): RemoteViews {
        // TextView.setGravity is not a RemoteViews call, so each alignment has its own layout.
        val fill = width == "fill"
        val layout = when {
            width == "own" -> R.layout.node_text_r
            node.align == "center" -> if (fill) R.layout.node_text_c_w else R.layout.node_text_c
            node.align == "end" -> if (fill) R.layout.node_text_e_w else R.layout.node_text_e
            else -> if (fill) R.layout.node_text_w else R.layout.node_text
        }
        val views = RemoteViews(context.packageName, layout)
        val icon = node.type == "icon"
        val words = if (icon) Widgets.glyph(node.icon) else node.text
        views.setTextViewText(R.id.node_text, styled(words, node.bold))
        views.setTextViewTextSize(R.id.node_text, TypedValue.COMPLEX_UNIT_SP, node.size ?: if (icon) 19f else 15f)
        views.setTextColor(R.id.node_text, node.color ?: Widgets.NODE_COLORS.getValue("auto"))
        views.setInt(R.id.node_text, "setMaxLines", if (node.lines > 0) node.lines else 2)
        if (icon) views.setContentDescription(R.id.node_text, node.icon)
        tap(views, R.id.node_text, node)
        return views
    }

    private fun pill(node: Widgets.Node): RemoteViews {
        val views = RemoteViews(context.packageName, if (node.type == "button") R.layout.node_button else R.layout.node_chip)
        val button = node.type == "button"
        // A button with no colours is white with dark text, like the + on the list widgets.
        val bg = node.bg ?: if (button) 0xFFFFFFFF.toInt() else Widgets.NODE_COLORS.getValue("glass")
        val ink = node.color ?: if (button && node.bg == null) 0xFF1E3A78.toInt() else Widgets.NODE_COLORS.getValue("auto")
        tint(views, R.id.node_bg, bg)
        views.setTextViewText(R.id.node_text, styled(node.text, node.bold || button))
        views.setTextViewTextSize(R.id.node_text, TypedValue.COMPLEX_UNIT_SP, node.size ?: if (button) 15f else 13f)
        views.setTextColor(R.id.node_text, ink)
        tap(views, R.id.node_frame, node)
        return views
    }

    private fun progress(node: Widgets.Node, inRow: Boolean): RemoteViews {
        val views = RemoteViews(context.packageName, if (inRow) R.layout.node_progress_w else R.layout.node_progress)
        views.setProgressBar(R.id.node_progress, 1000, node.progress, false)
        if (Build.VERSION.SDK_INT >= 31) views.setColorStateList(R.id.node_progress, "setProgressTintList", ColorStateList.valueOf(node.color ?: Widgets.NODE_COLORS.getValue("auto")))
        views.setContentDescription(R.id.node_progress, "${node.progress / 10}%")
        tap(views, R.id.node_progress, node)
        return views
    }

    private fun spark(node: Widgets.Node, inRow: Boolean): RemoteViews {
        val views = RemoteViews(context.packageName, if (inRow) R.layout.node_spark_w else R.layout.node_spark)
        val width = dp(if (inRow) 120 else 240).coerceAtMost(720)
        val height = dp(36).coerceAtMost(144)
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val ys = Widgets.sparkline(node.points)
        if (ys.isNotEmpty()) {
            val stroke = 2f * density
            val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = node.color ?: Widgets.NODE_COLORS.getValue("auto")
                style = Paint.Style.STROKE
                strokeWidth = stroke
                strokeJoin = Paint.Join.ROUND
                strokeCap = Paint.Cap.ROUND
            }
            val path = Path()
            val step = if (ys.size > 1) (width - 2 * stroke) / (ys.size - 1) else 0f
            ys.forEachIndexed { index, y ->
                val x = stroke + step * index
                val py = stroke + y * (height - 2 * stroke)
                if (index == 0) path.moveTo(x, py) else path.lineTo(x, py)
            }
            if (ys.size == 1) path.lineTo(width - stroke, stroke + ys[0] * (height - 2 * stroke))
            Canvas(bitmap).drawPath(path, paint)
        }
        views.setImageViewBitmap(R.id.node_spark, bitmap)
        views.setContentDescription(R.id.node_spark, node.points.lastOrNull()?.let { "Last ${"%.0f".format(it)}" } ?: "No data")
        tap(views, R.id.node_spark, node)
        return views
    }

    private fun list(node: Widgets.Node, inRow: Boolean): RemoteViews {
        val views = RemoteViews(context.packageName, if (inRow) R.layout.node_list_w else R.layout.node_list)
        if (node.items.isEmpty()) {
            val empty = RemoteViews(context.packageName, R.layout.node_item)
            empty.setTextViewText(R.id.node_text, context.getString(R.string.widget_list_empty))
            views.addView(R.id.node_box, empty)
        }
        for (item in node.items) {
            val row = RemoteViews(context.packageName, R.layout.node_item)
            val mark = if (!node.checkable) "•" else if (item.done) "☑" else "☐"
            val sub = if (item.sub.isEmpty()) "" else "  ·  ${item.sub}"
            row.setTextViewText(R.id.node_text, "$mark  ${item.title}$sub")
            if (node.checkable && item.id.isNotEmpty()) {
                row.setContentDescription(R.id.node_text, context.getString(if (item.done) R.string.widget_item_done else R.string.widget_item_open, item.title))
                row.setOnClickPendingIntent(R.id.node_text, broadcast(node.id, item.id))
            }
            views.addView(R.id.node_box, row)
        }
        return views
    }

    private fun timer(node: Widgets.Node): RemoteViews {
        val left = node.at - System.currentTimeMillis()
        if (left !in 1 until 24 * 3_600_000L) {
            // Past, unset or more than a day off: words, refreshed with the widget.
            val words = if (node.at <= 0) "—" else Widgets.countdown(node.at, System.currentTimeMillis())
            return text(node.copy(type = "text", text = if (node.text.isBlank()) words else "${node.text} ${words.removePrefix("In ")}"), "")
        }
        val views = RemoteViews(context.packageName, R.layout.node_timer)
        views.setChronometer(R.id.node_timer, SystemClock.elapsedRealtime() + left, Widgets.timerFormat(node.text), true)
        views.setChronometerCountDown(R.id.node_timer, true)
        views.setTextViewTextSize(R.id.node_timer, TypedValue.COMPLEX_UNIT_SP, node.size ?: 15f)
        views.setTextColor(R.id.node_timer, node.color ?: Widgets.NODE_COLORS.getValue("auto"))
        tap(views, R.id.node_timer, node)
        return views
    }

    /** A unique link per piece, so Android keeps each tap's PendingIntent apart. */
    private fun key(node: String, item: String?): Uri = Uri.parse("studio-own-widget://w/$appWidgetId/$studioId/$node/${item.orEmpty()}")

    private fun broadcast(node: String, item: String? = null): PendingIntent {
        val intent = Intent(context, StudioWidgetProvider::class.java).setAction(StudioWidgets.ACTION_TAP).setData(key(node, item))
            .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
            .putExtra(StudioWidgets.EXTRA_STUDIO_ID, studioId)
            .putExtra(StudioWidgets.EXTRA_ACTION, "tap")
            .putExtra(StudioWidgets.EXTRA_NODE, node)
        if (item != null) intent.putExtra(StudioWidgets.EXTRA_ITEM, item)
        return PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    private fun activity(intent: Intent): PendingIntent =
        PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

    private fun tap(views: RemoteViews, viewId: Int, node: Widgets.Node) {
        if (!node.tap) return
        val link = when {
            node.open.isNotEmpty() -> Widgets.openLink(server, node.open)
            node.chat.isNotEmpty() -> Widgets.chatLink(node.chat)
            else -> null
        }
        val pending = when {
            node.link.isNotEmpty() || node.app.isNotEmpty() -> activity(
                Intent(context, WidgetLinkActivity::class.java).setData(key(node.id, null))
                    .putExtra(WidgetLinkActivity.EXTRA_URL, node.link)
                    .putExtra(WidgetLinkActivity.EXTRA_APP, node.app)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_HISTORY),
            )
            link != null -> activity(Intent(Intent.ACTION_VIEW, Uri.parse(link)).setClass(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            node.open.isNotEmpty() || node.chat.isNotEmpty() -> return
            node.confirm.isNotEmpty() || node.input.isNotEmpty() -> activity(
                Intent(context, WidgetAddActivity::class.java).setData(key(node.id, null))
                    .putExtra(StudioWidgets.EXTRA_STUDIO_ID, studioId)
                    .putExtra(StudioWidgets.EXTRA_NODE, node.id)
                    .putExtra(StudioWidgets.EXTRA_CONFIRM, node.confirm)
                    .putExtra(StudioWidgets.EXTRA_INPUT, node.input)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK),
            )
            else -> broadcast(node.id)
        }
        views.setOnClickPendingIntent(viewId, pending)
    }
}

class StudioWidgetProvider : AppWidgetProvider() {
    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
        StudioWidgets.drawAll(context)
        StudioWidgets.schedule(context)
        val pending = goAsync()
        StudioWidgets.refreshAsync(context) { pending.finish() }
    }

    override fun onDeleted(context: Context, appWidgetIds: IntArray) {
        StudioWidgets.unlink(context, appWidgetIds)
    }

    override fun onDisabled(context: Context) {
        StudioWidgets.cancelSchedule(context)
    }

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != StudioWidgets.ACTION_TAP) { super.onReceive(context, intent); return }
        val studioId = intent.getStringExtra(StudioWidgets.EXTRA_STUDIO_ID) ?: return
        val action = intent.getStringExtra(StudioWidgets.EXTRA_ACTION) ?: return
        val item = intent.getStringExtra(StudioWidgets.EXTRA_ITEM)
        val node = intent.getStringExtra(StudioWidgets.EXTRA_NODE)
        val pending = goAsync()
        thread(name = "studio-widget-tap") {
            try { StudioWidgets.act(context, studioId, action, item, node = node) } catch (_: Exception) { } finally { pending.finish() }
        }
    }
}

/** Refreshes the widgets every 15 minutes while any is on the home screen. */
class WidgetRefreshWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
    override fun doWork(): Result = if (StudioWidgets.refresh(applicationContext)) Result.success() else Result.retry()
}

/** Placing a widget: pick which Studio widget it shows. */
class WidgetPickActivity : Activity() {
    private var appWidgetId = AppWidgetManager.INVALID_APPWIDGET_ID

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        appWidgetId = intent?.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID) ?: AppWidgetManager.INVALID_APPWIDGET_ID
        setResult(RESULT_CANCELED, Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId))
        if (appWidgetId == AppWidgetManager.INVALID_APPWIDGET_ID) { finish(); return }
        val padding = (16 * resources.displayMetrics.density).toInt()
        val layout = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(padding, padding, padding, padding) }
        val status = TextView(this).apply { text = getString(R.string.widget_loading); textSize = 16f; setPadding(0, 0, 0, padding) }
        val list = ListView(this)
        layout.addView(status)
        layout.addView(list, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f))
        setContentView(layout)
        if (!ApprovalAlertStore(this).paired) { status.text = getString(R.string.widget_pair_first); return }
        thread(name = "studio-widgets-pick") {
            StudioWidgets.refresh(this)
            val widgets = StudioWidgets.cached(this)
            runOnUiThread {
                if (isFinishing) return@runOnUiThread
                if (widgets.isEmpty()) { status.text = getString(R.string.widget_none); return@runOnUiThread }
                status.text = getString(R.string.widget_pick)
                list.adapter = ArrayAdapter(this, android.R.layout.simple_list_item_1, widgets.map { "${Widgets.glyph(it.icon)}  ${it.title}" })
                list.setOnItemClickListener { _, _, position, _ ->
                    StudioWidgets.link(this, appWidgetId, widgets[position].id)
                    StudioWidgets.drawAll(this)
                    StudioWidgets.schedule(this)
                    setResult(RESULT_OK, Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId))
                    finish()
                }
            }
        }
    }
}

/**
 * The + on a list widget (type what to add), and a custom widget piece that
 * asks first: a line of text (list.add) or a Yes (Home Assistant, clearing,
 * resetting).
 */
class WidgetAddActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val studioId = intent?.getStringExtra(StudioWidgets.EXTRA_STUDIO_ID)
        if (studioId == null || Widgets.actPath(studioId) == null) { finish(); return }
        val node = intent.getStringExtra(StudioWidgets.EXTRA_NODE)
        val confirm = intent.getStringExtra(StudioWidgets.EXTRA_CONFIRM).orEmpty()
        val app = applicationContext
        if (node != null && confirm.isNotEmpty()) {
            val dialog = AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert)
                .setMessage(confirm.take(120))
                .setPositiveButton(R.string.widget_yes) { _, _ ->
                    thread(name = "studio-widget-tap") { try { StudioWidgets.act(app, studioId, "tap", node = node) } catch (_: Exception) { } }
                }
                .setNegativeButton(android.R.string.cancel, null)
                .create()
            dialog.setOnDismissListener { finish() }
            dialog.show()
            return
        }
        val input = EditText(this).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
            hint = getString(R.string.widget_add_hint)
            setSingleLine()
        }
        val dialog = AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert)
            .setTitle((intent.getStringExtra(StudioWidgets.EXTRA_INPUT)?.takeIf { it.isNotBlank() } ?: intent.getStringExtra("title"))?.take(60) ?: getString(R.string.widget_add_item))
            .setView(input)
            .setPositiveButton(R.string.widget_add) { _, _ ->
                val text = input.text.toString().trim()
                if (text.isNotEmpty()) {
                    thread(name = "studio-widget-add") {
                        try {
                            if (node != null) StudioWidgets.act(app, studioId, "tap", text = text, node = node)
                            else StudioWidgets.act(app, studioId, "add", text = text)
                        } catch (_: Exception) { }
                    }
                }
            }
            .setNegativeButton(android.R.string.cancel, null)
            .create()
        dialog.setOnDismissListener { finish() }
        dialog.show()
        input.requestFocus()
    }
}

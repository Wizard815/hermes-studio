package com.ekkostudio.own

import android.app.Activity
import android.app.AlertDialog
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.text.InputType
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
    fun act(context: Context, studioId: String, action: String, item: String? = null, text: String? = null) {
        val app = context.applicationContext
        val client = ApprovalAlertStore(app).client()
        if (client == null) { toast(app, app.getString(R.string.widget_pair_first)); return }
        val response = client.widgetAct(studioId, action, item, text)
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
        for (id in intArrayOf(R.id.widget_timer, R.id.widget_sub, R.id.widget_items, R.id.widget_error, R.id.widget_buttons, R.id.widget_undo)) views.setViewVisibility(id, View.GONE)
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
        }
        return views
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
        val pending = goAsync()
        thread(name = "studio-widget-tap") {
            try { StudioWidgets.act(context, studioId, action, item) } catch (_: Exception) { } finally { pending.finish() }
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

/** The + on a list widget: type what to add. */
class WidgetAddActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val studioId = intent?.getStringExtra(StudioWidgets.EXTRA_STUDIO_ID)
        if (studioId == null || Widgets.actPath(studioId) == null) { finish(); return }
        val input = EditText(this).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
            hint = getString(R.string.widget_add_hint)
            setSingleLine()
        }
        val dialog = AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert)
            .setTitle(intent.getStringExtra("title")?.take(40) ?: getString(R.string.widget_add_item))
            .setView(input)
            .setPositiveButton(R.string.widget_add) { _, _ ->
                val text = input.text.toString().trim()
                if (text.isNotEmpty()) {
                    val app = applicationContext
                    thread(name = "studio-widget-add") { try { StudioWidgets.act(app, studioId, "add", text = text) } catch (_: Exception) { } }
                }
            }
            .setNegativeButton(android.R.string.cancel, null)
            .create()
        dialog.setOnDismissListener { finish() }
        dialog.show()
        input.requestFocus()
    }
}

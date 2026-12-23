package com.ekkostudio.own

import android.annotation.SuppressLint
import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import android.text.format.DateFormat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.ekkostudio.own.DebugRules.Kind
import java.util.Date

/**
 * Turns Android's own USB and Wi-Fi debugging on and off, and off again by itself
 * (docs/debug-switch.md). Android lets an app do this once a computer has granted it
 * WRITE_SECURE_SETTINGS; no root and no device owner.
 *
 * Only this app's own screens, tiles, widget and notification reach it. The Studio page can open
 * the screen, never flip a switch.
 */
object DebugSwitch {
    private const val PREFS = "debug_switch"
    private const val KEY_MINUTES = "minutes"
    private const val KEY_ASK_PIN = "ask_pin"
    private const val CHANNEL = "debug_switch"
    private const val NOTIFICATION_ID = 0x0ADB
    /** Far from WorkManager's own job ids, which count up from 0. */
    private const val WATCH_JOB_ID = 0x5ADB0001

    const val GRANT_COMMAND = "adb shell pm grant com.ekkostudio.own android.permission.WRITE_SECURE_SETTINGS"

    /** Settings.Global.ADB_WIFI_ENABLED is hidden from the SDK; the name is the same since Android 11. */
    private fun setting(kind: Kind) = if (kind == Kind.USB) Settings.Global.ADB_ENABLED else "adb_wifi_enabled"

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private fun untilKey(kind: Kind) = "until_${kind.name}"

    // --- State ----------------------------------------------------------------

    fun granted(context: Context): Boolean =
        ContextCompat.checkSelfPermission(context, android.Manifest.permission.WRITE_SECURE_SETTINGS) == PackageManager.PERMISSION_GRANTED

    fun supported(context: Context, kind: Kind): Boolean =
        kind == Kind.USB || (Build.VERSION.SDK_INT >= 30 && context.packageManager.hasSystemFeature(PackageManager.FEATURE_WIFI))

    fun isOn(context: Context, kind: Kind): Boolean = Settings.Global.getInt(context.contentResolver, setting(kind), 0) != 0

    /** See [DebugRules.openToAnyone]. */
    val openToAnyone: Boolean by lazy {
        DebugRules.openToAnyone(runCatching {
            ProcessBuilder("/system/bin/getprop", "ro.adb.secure").start().inputStream.bufferedReader().use { it.readText() }
        }.getOrNull())
    }

    fun block(context: Context, kind: Kind) = DebugRules.block(kind, granted(context), supported(context, kind), openToAnyone)

    fun chosenMinutes(context: Context): Int = prefs(context).getInt(KEY_MINUTES, DebugRules.DEFAULT_MINUTES)

    fun chooseMinutes(context: Context, minutes: Int) {
        // The new limit counts from now for whatever is on.
        prefs(context).edit().putInt(KEY_MINUTES, minutes).remove(untilKey(Kind.USB)).remove(untilKey(Kind.WIFI)).apply()
        refresh(context)
    }

    fun askPin(context: Context): Boolean = prefs(context).getBoolean(KEY_ASK_PIN, true)
    fun setAskPin(context: Context, ask: Boolean) = prefs(context).edit().putBoolean(KEY_ASK_PIN, ask).apply()

    private fun until(context: Context, kind: Kind): Long? = prefs(context).getLong(untilKey(kind), -1L).takeIf { it >= 0 }

    /** "Off", "On" or "On until 15:30". */
    fun label(context: Context, kind: Kind): String {
        if (!isOn(context, kind)) return context.getString(R.string.debug_off)
        val until = until(context, kind) ?: return context.getString(R.string.debug_on)
        return context.getString(R.string.debug_on_until, clock(context, until))
    }

    private fun clock(context: Context, until: Long): String =
        DateFormat.getTimeFormat(context).format(Date(System.currentTimeMillis() + until - SystemClock.elapsedRealtime()))

    // --- Changes --------------------------------------------------------------

    /** Turning on is for [DebugTurnOnActivity] only, which checks the block and asks for the PIN first. */
    fun turnOn(context: Context, kind: Kind): Boolean {
        if (block(context, kind) != null) return false
        prefs(context).edit().remove(untilKey(kind)).apply()
        return write(context, kind, true).also { refresh(context) }
    }

    fun turnOff(context: Context, kind: Kind): Boolean = write(context, kind, false).also { refresh(context) }

    private fun write(context: Context, kind: Kind, on: Boolean): Boolean = try {
        Settings.Global.putInt(context.contentResolver, setting(kind), if (on) 1 else 0)
    } catch (_: SecurityException) { false }

    /**
     * Applies the rules to the real settings and redraws everything that shows them. Safe to call
     * at any time; it writes a setting only when its time is up.
     */
    fun refresh(context: Context, afterRestart: Boolean = false) {
        val app = context.applicationContext
        if (granted(app)) {
            val now = SystemClock.elapsedRealtime()
            val chosen = chosenMinutes(app)
            var next: Long? = null
            val edit = prefs(app).edit()
            for (kind in Kind.entries) {
                if (!supported(app, kind)) continue
                val expired = afterRestart && isOn(app, kind) && DebugRules.offAfterRestart(kind, chosen)
                val step = if (expired) DebugRules.Step.TurnOff
                else DebugRules.next(isOn(app, kind), until(app, kind), now, DebugRules.minutes(kind, chosen))
                when (step) {
                    DebugRules.Step.Clear -> edit.remove(untilKey(kind))
                    DebugRules.Step.TurnOff -> { write(app, kind, false); edit.remove(untilKey(kind)) }
                    is DebugRules.Step.Keep -> {
                        if (step.until == null) edit.remove(untilKey(kind)) else edit.putLong(untilKey(kind), step.until)
                        next = listOfNotNull(next, step.until).minOrNull()
                    }
                }
            }
            edit.apply()
            setAlarm(app, next)
            watch(app)
        }
        showNotification(app)
        DebugSwitchWidget.redraw(app)
        DebugTile.redraw(app)
    }

    private fun setAlarm(context: Context, at: Long?) {
        val alarms = context.getSystemService(AlarmManager::class.java) ?: return
        val pending = broadcast(context, DebugSwitchReceiver.ACTION_EXPIRE, 0)
        if (at == null) { alarms.cancel(pending); return }
        if (Build.VERSION.SDK_INT < 31 || alarms.canScheduleExactAlarms()) alarms.setExactAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, at, pending)
        else alarms.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, at, pending)
    }

    /** Android wakes the app when either setting changes, so debugging turned on elsewhere gets a time limit too. */
    fun watch(context: Context) {
        val jobs = context.getSystemService(JobScheduler::class.java) ?: return
        val job = JobInfo.Builder(WATCH_JOB_ID, ComponentName(context, DebugWatchJob::class.java)).setTriggerContentUpdateDelay(200).setTriggerContentMaxDelay(1_000)
        for (kind in Kind.entries) job.addTriggerContentUri(JobInfo.TriggerContentUri(Settings.Global.getUriFor(setting(kind)), 0))
        jobs.schedule(job.build())
    }

    private fun broadcast(context: Context, action: String, requestCode: Int): PendingIntent = PendingIntent.getBroadcast(
        context, requestCode, Intent(context, DebugSwitchReceiver::class.java).setAction(action),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    /** One tap: turns it off when it is on, asks to turn it on when it is off. */
    fun tapIntent(context: Context, kind: Kind): PendingIntent {
        if (isOn(context, kind) && granted(context)) {
            return broadcast(context, if (kind == Kind.USB) DebugSwitchReceiver.ACTION_USB_OFF else DebugSwitchReceiver.ACTION_WIFI_OFF, 1)
        }
        return turnOnIntent(context, kind)
    }

    fun turnOnIntent(context: Context, kind: Kind): PendingIntent =
        PendingIntent.getActivity(context, 10 + kind.ordinal, DebugTurnOnActivity.intent(context, kind), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

    // --- Notification while on ------------------------------------------------

    @SuppressLint("MissingPermission")
    private fun showNotification(context: Context) {
        val manager = NotificationManagerCompat.from(context)
        val on = if (granted(context)) Kind.entries.filter { supported(context, it) && isOn(context, it) } else emptyList()
        if (on.isEmpty()) { manager.cancel(NOTIFICATION_ID); return }
        if (!manager.areNotificationsEnabled()) return
        context.getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, context.getString(R.string.debug_title), NotificationManager.IMPORTANCE_LOW).apply {
                description = context.getString(R.string.debug_channel_hint)
                setShowBadge(false)
            },
        )
        val text = on.joinToString(" · ") { "${context.getString(name(it))}: ${label(context, it)}" }
        val panel = PendingIntent.getActivity(context, 20, Intent(context, DebugSwitchActivity::class.java), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        manager.notify(NOTIFICATION_ID, NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_debug)
            .setContentTitle(context.getString(R.string.debug_notification_title))
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setContentIntent(panel)
            .addAction(0, context.getString(R.string.debug_turn_off), broadcast(context, DebugSwitchReceiver.ACTION_ALL_OFF, 1))
            .build())
    }

    fun name(kind: Kind) = if (kind == Kind.USB) R.string.debug_usb else R.string.debug_wifi
}

/** The time limit, a restart, and the "turn off" taps. Nothing here can turn debugging on. */
class DebugSwitchReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            Intent.ACTION_BOOT_COMPLETED -> DebugSwitch.refresh(context, afterRestart = true)
            Intent.ACTION_MY_PACKAGE_REPLACED, ACTION_EXPIRE -> DebugSwitch.refresh(context)
            ACTION_USB_OFF -> DebugSwitch.turnOff(context, Kind.USB)
            ACTION_WIFI_OFF -> DebugSwitch.turnOff(context, Kind.WIFI)
            ACTION_ALL_OFF -> Kind.entries.forEach { if (DebugSwitch.isOn(context, it)) DebugSwitch.turnOff(context, it) }
        }
    }

    companion object {
        const val ACTION_EXPIRE = "com.ekkostudio.own.DEBUG_EXPIRE"
        const val ACTION_USB_OFF = "com.ekkostudio.own.DEBUG_USB_OFF"
        const val ACTION_WIFI_OFF = "com.ekkostudio.own.DEBUG_WIFI_OFF"
        const val ACTION_ALL_OFF = "com.ekkostudio.own.DEBUG_ALL_OFF"
    }
}

/** Runs when Android's debugging settings change, wherever they were changed. */
class DebugWatchJob : JobService() {
    override fun onStartJob(params: JobParameters): Boolean {
        // refresh() schedules the next watch before this one ends, so no change is missed.
        DebugSwitch.refresh(this)
        return false
    }

    override fun onStopJob(params: JobParameters): Boolean = false
}

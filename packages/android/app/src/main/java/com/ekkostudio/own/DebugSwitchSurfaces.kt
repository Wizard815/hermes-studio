package com.ekkostudio.own

import android.annotation.SuppressLint
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import android.view.View
import android.widget.RemoteViews
import com.ekkostudio.own.DebugRules.Kind

/** Home screen widget: one button for USB and one for Wi-Fi debugging. */
class DebugSwitchWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        DebugSwitch.refresh(context)
    }

    companion object {
        fun redraw(context: Context) {
            val manager = AppWidgetManager.getInstance(context) ?: return
            val ids = manager.getAppWidgetIds(ComponentName(context, DebugSwitchWidget::class.java))
            if (ids.isNotEmpty()) manager.updateAppWidget(ids, views(context))
        }

        fun views(context: Context): RemoteViews = RemoteViews(context.packageName, R.layout.debug_widget).apply {
            button(context, Kind.USB, R.id.debug_usb, R.id.debug_usb_name, R.id.debug_usb_state)
            button(context, Kind.WIFI, R.id.debug_wifi, R.id.debug_wifi_name, R.id.debug_wifi_state)
        }

        private fun RemoteViews.button(context: Context, kind: Kind, root: Int, name: Int, state: Int) {
            if (!DebugSwitch.supported(context, kind)) { setViewVisibility(root, View.GONE); return }
            val on = DebugSwitch.isOn(context, kind)
            val label = stateLabel(context, kind)
            setViewVisibility(root, View.VISIBLE)
            setTextViewText(state, label)
            setInt(root, "setBackgroundResource", if (on) R.drawable.debug_button_on else R.drawable.debug_button_off)
            val ink = context.getColor(if (on) R.color.debug_on_ink else R.color.debug_off_ink)
            setTextColor(name, ink)
            setTextColor(state, ink)
            setContentDescription(root, "${context.getString(DebugSwitch.name(kind))}: $label")
            setOnClickPendingIntent(root, DebugSwitch.tapIntent(context, kind))
        }
    }
}

/** "Off", "On until 15:30", or why it can't be turned on. */
fun stateLabel(context: Context, kind: Kind): String {
    if (DebugSwitch.isOn(context, kind)) return DebugSwitch.label(context, kind)
    return when (DebugSwitch.block(context, kind)) {
        null -> DebugSwitch.label(context, kind)
        DebugRules.Block.NO_PERMISSION -> context.getString(R.string.debug_needs_setup)
        DebugRules.Block.NOT_SUPPORTED -> context.getString(R.string.debug_unsupported)
        DebugRules.Block.OPEN_TO_ANYONE -> context.getString(R.string.debug_blocked)
    }
}

/** Quick Settings tile. Off works from the lock screen; on needs the device unlocked, then the PIN. */
abstract class DebugTile(private val kind: Kind) : TileService() {
    override fun onStartListening() {
        val tile = qsTile ?: return
        val supported = DebugSwitch.supported(this, kind)
        tile.state = when {
            !supported -> Tile.STATE_UNAVAILABLE
            DebugSwitch.isOn(this, kind) -> Tile.STATE_ACTIVE
            else -> Tile.STATE_INACTIVE
        }
        if (Build.VERSION.SDK_INT >= 29) tile.subtitle = stateLabel(this, kind)
        tile.updateTile()
    }

    override fun onClick() {
        if (DebugSwitch.isOn(this, kind) && DebugSwitch.granted(this)) {
            DebugSwitch.turnOff(this, kind)
            onStartListening()
        } else if (isLocked) unlockAndRun { askToTurnOn() } else askToTurnOn()
    }

    @SuppressLint("StartActivityAndCollapseDeprecated")
    private fun askToTurnOn() {
        if (Build.VERSION.SDK_INT >= 34) startActivityAndCollapse(DebugSwitch.turnOnIntent(this, kind))
        else @Suppress("DEPRECATION") startActivityAndCollapse(DebugTurnOnActivity.intent(this, kind))
    }

    companion object {
        fun redraw(context: Context) {
            for (tile in listOf(UsbDebugTile::class.java, WifiDebugTile::class.java)) {
                runCatching { requestListeningState(context, ComponentName(context, tile)) }
            }
        }
    }
}

class UsbDebugTile : DebugTile(Kind.USB)
class WifiDebugTile : DebugTile(Kind.WIFI)

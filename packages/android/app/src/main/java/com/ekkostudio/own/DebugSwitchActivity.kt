package com.ekkostudio.own

import android.annotation.SuppressLint
import android.app.Activity
import android.app.KeyguardManager
import android.app.StatusBarManager
import android.appwidget.AppWidgetManager
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Typeface
import android.graphics.drawable.Icon
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.LinearLayout
import android.widget.RadioButton
import android.widget.RadioGroup
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.widget.SwitchCompat
import androidx.core.content.ContextCompat
import com.ekkostudio.own.DebugRules.Kind

/** The debugging switch's screen: both switches, the time limit, the PIN rule and the one-time setup. */
class DebugSwitchActivity : AppCompatActivity() {
    private val handler = Handler(Looper.getMainLooper())
    private val redraw = object : Runnable {
        // Android can change the settings under us (it turns Wi-Fi debugging off when Wi-Fi drops).
        override fun run() {
            val granted = DebugSwitch.granted(this@DebugSwitchActivity)
            // The computer's command just ran: whatever is on gets its time limit now.
            if (granted && !wasGranted) DebugSwitch.refresh(this@DebugSwitchActivity)
            wasGranted = granted
            drawIfChanged()
            handler.postDelayed(this, 1_000)
        }
    }
    private var drawn = ""
    private var wasGranted = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        title = getString(R.string.debug_title)
    }

    override fun onResume() {
        super.onResume()
        DebugSwitch.refresh(this)
        wasGranted = DebugSwitch.granted(this)
        drawn = ""
        handler.post(redraw)
    }

    override fun onPause() {
        super.onPause()
        handler.removeCallbacks(redraw)
    }

    private fun drawIfChanged() {
        val now = Kind.entries.joinToString { stateLabel(this, it) } + DebugSwitch.granted(this) + DebugSwitch.askPin(this) + DebugSwitch.chosenMinutes(this)
        if (now != drawn) { drawn = now; draw() }
    }

    private fun draw() {
        val pad = (16 * resources.displayMetrics.density).toInt()
        val layout = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(pad, pad, pad, pad * 2) }
        fun add(view: View) = layout.addView(view, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
        fun text(value: String, size: Float = 14f, bold: Boolean = false) = TextView(this).apply {
            text = value
            textSize = size
            if (bold) typeface = Typeface.DEFAULT_BOLD
            setPadding(0, pad / 2, 0, 0)
        }
        fun button(label: Int, action: () -> Unit) = add(Button(this).apply { setText(label); isAllCaps = false; setOnClickListener { action() } })

        val granted = DebugSwitch.granted(this)
        add(text(getString(R.string.debug_title), 22f, true))
        add(text(getString(R.string.debug_intro)))
        if (DebugSwitch.openToAnyone) add(text(getString(R.string.debug_open_warning), 14f, true))
        if (DebugRules.mayGiveRoot(Build.TYPE)) add(text(getString(R.string.debug_root_warning), 14f, true))

        if (!granted) {
            add(text(getString(R.string.debug_setup_title), 18f, true))
            add(text(getString(R.string.debug_setup_body)))
            add(text(DebugSwitch.GRANT_COMMAND).apply { typeface = Typeface.MONOSPACE; setTextIsSelectable(true) })
            button(R.string.debug_copy) {
                getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("adb", DebugSwitch.GRANT_COMMAND))
                if (Build.VERSION.SDK_INT < 33) toast(R.string.debug_copied)
            }
        }

        for (kind in Kind.entries) {
            if (!DebugSwitch.supported(this, kind)) continue
            val on = DebugSwitch.isOn(this, kind)
            add(SwitchCompat(this).apply {
                text = getString(R.string.debug_switch_label, getString(DebugSwitch.name(kind)), stateLabel(this@DebugSwitchActivity, kind))
                textSize = 17f
                minHeight = pad * 4
                isChecked = on
                isEnabled = granted && (on || DebugSwitch.block(this@DebugSwitchActivity, kind) == null)
                setOnClickListener {
                    // The real setting decides what the switch shows, so put it back until that changes.
                    val wanted = isChecked
                    isChecked = on
                    if (wanted) startActivity(DebugTurnOnActivity.intent(context, kind)) else DebugSwitch.turnOff(context, kind)
                    drawIfChanged()
                }
            })
            if (kind == Kind.WIFI && DebugSwitch.block(this, kind) == DebugRules.Block.OPEN_TO_ANYONE) add(text(getString(R.string.debug_blocked_why)))
        }

        if (granted) {
            add(text(getString(R.string.debug_limit_title), 18f, true))
            add(RadioGroup(this).apply {
                for (minutes in DebugRules.CHOICES) addView(RadioButton(context).apply {
                    id = View.generateViewId()
                    text = minutesLabel(minutes)
                    minHeight = pad * 3
                    isChecked = minutes == DebugSwitch.chosenMinutes(context)
                    setOnClickListener { DebugSwitch.chooseMinutes(context, minutes); drawIfChanged() }
                })
            })
            add(text(getString(R.string.debug_limit_hint)))
            add(SwitchCompat(this).apply {
                text = getString(R.string.debug_ask_pin)
                textSize = 17f
                minHeight = pad * 4
                isChecked = DebugSwitch.askPin(context)
                setOnClickListener {
                    if (isChecked) DebugSwitch.setAskPin(context, true)
                    else { isChecked = true; startActivity(DebugTurnOnActivity.stopAskingIntent(context)) }
                }
            })
            if (getSystemService(KeyguardManager::class.java)?.isDeviceSecure != true) add(text(getString(R.string.debug_no_lock), 14f, true))
        }

        add(text(getString(R.string.debug_quick_title), 18f, true))
        val widgets = AppWidgetManager.getInstance(this)
        if (widgets?.isRequestPinAppWidgetSupported == true) button(R.string.debug_add_widget) {
            widgets.requestPinAppWidget(ComponentName(this, DebugSwitchWidget::class.java), null, null)
        }
        if (Build.VERSION.SDK_INT >= 33) {
            button(R.string.debug_add_usb_tile) { addTile(UsbDebugTile::class.java, R.string.debug_usb) }
            if (DebugSwitch.supported(this, Kind.WIFI)) button(R.string.debug_add_wifi_tile) { addTile(WifiDebugTile::class.java, R.string.debug_wifi) }
        } else add(text(getString(R.string.debug_tile_hint)))
        if (granted && Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(this, android.Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            button(R.string.debug_allow_notification) { requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), 1) }
        }
        button(R.string.debug_open_android) {
            try { startActivity(Intent(Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS)) } catch (_: Exception) { toast(R.string.debug_no_dev_options) }
        }

        // Keep the place on the page when a switch redraws it.
        val scroll = (findViewById<ViewGroup>(android.R.id.content).getChildAt(0) as? ScrollView)?.scrollY ?: 0
        setContentView(ScrollView(this).apply { fitsSystemWindows = true; addView(layout); post { scrollTo(0, scroll) } })
    }

    @SuppressLint("NewApi")
    private fun addTile(tile: Class<*>, label: Int) {
        getSystemService(StatusBarManager::class.java)
            .requestAddTileService(ComponentName(this, tile), getString(label), Icon.createWithResource(this, R.drawable.ic_debug), mainExecutor) {}
    }

    private fun minutesLabel(minutes: Int): String = when {
        minutes == DebugRules.NEVER -> getString(R.string.debug_limit_never)
        minutes < 60 -> getString(R.string.debug_limit_minutes, minutes)
        else -> resources.getQuantityString(R.plurals.debug_limit_hours, minutes / 60, minutes / 60)
    }

    private fun toast(text: Int) = Toast.makeText(this, text, Toast.LENGTH_LONG).show()
}

/**
 * The only way to turn debugging on: an invisible screen that asks for the device's PIN, pattern,
 * password or fingerprint first (unless the person switched that off, which asks for it too).
 * Not exported, so no other app can start it.
 */
class DebugTurnOnActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState != null) return
        val kind = kind()
        if (kind != null && DebugSwitch.block(this, kind) != null) {
            // The screen says what is missing.
            startActivity(Intent(this, DebugSwitchActivity::class.java))
            finish()
            return
        }
        @Suppress("DEPRECATION")
        val confirm = if (kind != null && !DebugSwitch.askPin(this)) null
        else getSystemService(KeyguardManager::class.java)?.createConfirmDeviceCredentialIntent(
            getString(R.string.debug_title),
            if (kind == null) getString(R.string.debug_pin_stop) else getString(R.string.debug_pin_turn_on, getString(DebugSwitch.name(kind))),
        )
        // Null means the device has no screen lock, so there is nothing to ask for.
        @Suppress("DEPRECATION")
        if (confirm == null) confirmed() else startActivityForResult(confirm, REQUEST_PIN)
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode == REQUEST_PIN && resultCode == RESULT_OK) confirmed() else finish()
    }

    private fun confirmed() {
        val kind = kind()
        if (kind == null) DebugSwitch.setAskPin(this, false)
        else if (!DebugSwitch.turnOn(this, kind)) toast(getString(R.string.debug_failed))
        else {
            val app = applicationContext
            // Android switches it straight back off without Wi-Fi, or until this network is allowed.
            Handler(Looper.getMainLooper()).postDelayed({
                DebugSwitch.refresh(app)
                val message = if (DebugSwitch.isOn(app, kind)) "${app.getString(DebugSwitch.name(kind))}: ${DebugSwitch.label(app, kind)}"
                else app.getString(if (kind == Kind.WIFI) R.string.debug_wifi_refused else R.string.debug_failed)
                Toast.makeText(app, message, Toast.LENGTH_LONG).show()
            }, 1_000)
        }
        finish()
    }

    private fun kind(): Kind? = intent.getStringExtra(EXTRA_KIND)?.let { name -> Kind.entries.firstOrNull { it.name == name } }

    private fun toast(text: String) = Toast.makeText(applicationContext, text, Toast.LENGTH_LONG).show()

    companion object {
        private const val EXTRA_KIND = "kind"
        private const val REQUEST_PIN = 1

        fun intent(context: Context, kind: Kind): Intent = Intent(context, DebugTurnOnActivity::class.java)
            .setAction("com.ekkostudio.own.DEBUG_ON_${kind.name}")
            .putExtra(EXTRA_KIND, kind.name)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

        /** Turning the PIN question off asks for the PIN once more. */
        fun stopAskingIntent(context: Context): Intent = Intent(context, DebugTurnOnActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
}

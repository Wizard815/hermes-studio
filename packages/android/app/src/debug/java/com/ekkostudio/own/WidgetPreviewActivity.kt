package com.ekkostudio.own

import android.app.Activity
import android.os.Bundle
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import org.json.JSONObject

/**
 * Debug builds only: draws sample custom widgets with the same RemoteViews
 * the home screen gets (RemoteViews.apply checks every view and call the
 * launcher would). `adb shell am start -n com.ekkostudio.own/.WidgetPreviewActivity`
 */
class WidgetPreviewActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val density = resources.displayMetrics.density
        val column = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(24, 24, 24, 24) }
        for ((index, sample) in SAMPLES.withIndex()) {
            val widget = Widgets.parseWidget(JSONObject(sample))
            val frame = FrameLayout(this)
            try {
                val views = StudioWidgets.views(this, 9000 + index, widget, linked = true)
                frame.addView(views.apply(this, frame))
            } catch (error: Exception) {
                frame.addView(TextView(this).apply { text = "Could not draw: $error" })
            }
            column.addView(frame, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, ((if (index == 0) 330 else 300) * density).toInt()).apply { bottomMargin = 24 })
        }
        setContentView(ScrollView(this).apply { addView(column) })
        // Also saved as a picture (adb pull /sdcard/Android/data/com.ekkostudio.own/files/widgets.png), past any system dialog.
        column.postDelayed({
            try {
                val bitmap = android.graphics.Bitmap.createBitmap(column.width, column.height, android.graphics.Bitmap.Config.ARGB_8888)
                column.draw(android.graphics.Canvas(bitmap).apply { drawColor(0xFF808890.toInt()) })
                java.io.File(getExternalFilesDir(null), "widgets.png").outputStream().use { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
            } catch (_: Exception) { }
        }, 3000)
    }

    companion object {
        private val now = System.currentTimeMillis()
        val SAMPLES = listOf(
            """{"id":"w_day12345678","title":"Today","kind":"custom","background":"#0f3d3a","icon":"home","view":{"kind":"custom","root":
              {"id":"0","type":"column","gap":6,"children":[
                {"id":"0.0","type":"text","text":"Sat, Dec 20","size":"s","color":"muted"},
                {"id":"0.1","type":"text","text":"9:30 AM  Dentist","size":"l","bold":true,"lines":2},
                {"id":"0.2","type":"timer","text":"Starts in","at":${now + 2 * 3_600_000L},"size":"s","color":"muted"},
                {"id":"0.3","type":"divider"},
                {"id":"0.4","type":"row","align":"center","gap":8,"children":[
                  {"id":"0.4.0","type":"text","text":"💧 5 of 8","size":"m","bold":true},
                  {"id":"0.4.1","type":"spacer"},
                  {"id":"0.4.2","type":"button","text":"+ Cup","tap":true}
                ]},
                {"id":"0.5","type":"progress","progress":625,"color":"blue"},
                {"id":"0.6","type":"list","checkable":true,"items":[{"id":"i1","title":"Milk","done":false},{"id":"i2","title":"Eggs","done":true}]},
                {"id":"0.7","type":"text","text":"3 tasks open · 1 approvals","size":"xs","color":"muted"}
              ]}}}""",
            """{"id":"w_gpu12345678","title":"Argos","kind":"custom","background":"#26313d","icon":"bolt","view":{"kind":"custom","root":
              {"id":"0","type":"column","gap":6,"children":[
                {"id":"0.0","type":"row","gap":6,"align":"center","children":[
                  {"id":"0.0.0","type":"icon","icon":"bolt"},
                  {"id":"0.0.1","type":"text","text":"MI50 #1  82%","size":"m","bold":true},
                  {"id":"0.0.2","type":"chip","text":"12 models","bg":"glass"}
                ]},
                {"id":"0.1","type":"progress","progress":820,"color":"green"},
                {"id":"0.2","type":"spark","points":[3,8,5,12,9,15,11,18,14,20],"color":"teal"},
                {"id":"0.3","type":"row","gap":8,"children":[
                  {"id":"0.3.0","type":"column","bg":"glass","pad":6,"children":[{"id":"0.3.0.0","type":"text","text":"1,204","bold":true},{"id":"0.3.0.1","type":"text","text":"requests","size":"xs","color":"muted"}]},
                  {"id":"0.3.1","type":"column","bg":"glass","pad":6,"children":[{"id":"0.3.1.0","type":"text","text":"3","bold":true,"color":"red"},{"id":"0.3.1.1","type":"text","text":"errors","size":"xs","color":"muted"}]}
                ]},
                {"id":"0.4","type":"row","gap":8,"children":[
                  {"id":"0.4.0","type":"button","text":"Movie scene","bg":"purple","tap":true,"confirm":"Run scene.turn_on on scene.movie?"},
                  {"id":"0.4.1","type":"button","text":"Ask","tap":true,"chat":"How are the GPUs?"}
                ]}
              ]}}}""",
        )
    }
}

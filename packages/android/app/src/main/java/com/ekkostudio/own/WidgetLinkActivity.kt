package com.ekkostudio.own

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.widget.Toast

/**
 * A widget's "open an app or website" tap (docs/widgets.md, "Links").
 * Studio sent only a listed app and website; this tries the app first, then
 * the website in the browser, and says so when neither is on the phone.
 */
class WidgetLinkActivity : Activity() {
    companion object {
        const val EXTRA_URL = "com.ekkostudio.own.widget.LINK_URL"
        const val EXTRA_APP = "com.ekkostudio.own.widget.LINK_APP"
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val url = Widgets.webLink(intent.getStringExtra(EXTRA_URL).orEmpty())
        val app = intent.getStringExtra(EXTRA_APP).orEmpty()
        val opened = Widgets.linkTries(url, app).any { open(it) }
        if (!opened) Toast.makeText(this, if (url.isEmpty()) getString(R.string.widget_link_no_app) else getString(R.string.widget_link_failed), Toast.LENGTH_LONG).show()
        finish()
    }

    private fun open(step: Widgets.LinkTry): Boolean {
        val target = when (step.how) {
            "app-link" -> Intent(Intent.ACTION_VIEW, Uri.parse(step.url)).setPackage(step.app)
            "app" -> Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER).setPackage(step.app)
            else -> Intent(Intent.ACTION_VIEW, Uri.parse(step.url)).addCategory(Intent.CATEGORY_BROWSABLE)
        }.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return try { startActivity(target); true } catch (e: ActivityNotFoundException) { false } catch (e: SecurityException) { false }
    }
}

package io.github.bcmyguest.temmo

import android.Manifest
import android.annotation.SuppressLint
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.webkit.WebView
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.app.NotificationManagerCompat
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.unifiedpush.android.connector.UnifiedPush

// What the page reads as window.temmoAppFeatures: the messages this app understands.
private const val FEATURES_SCRIPT = "window.temmoAppFeatures = ['change-server'];"

/** Answers the page's push requests; only the server's own main page can reach it. */
class PushBridge(private val activity: ComponentActivity, private val settings: Settings, private val changeServer: () -> Unit) {
    private var page: JavaScriptReplyProxy? = null
    private var wantedKey = ""
    private var reported = ""
    private val permission = activity.registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        settings.asked = true
        if (granted) register(wantedKey) else report(null)
    }

    @SuppressLint("RequiresFeature") // Checked on the first line.
    fun attach(webView: WebView, server: String) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return
        WebViewCompat.addWebMessageListener(webView, "temmoApp", setOf(server)) { _, message, _, isMainFrame, reply ->
            val request = message.data?.let(::readPageMessage)
            if (isMainFrame && request != null) {
                page = reply
                answer(request)
            }
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) WebViewCompat.addDocumentStartJavaScript(webView, FEATURES_SCRIPT, setOf(server))
    }

    fun start() {
        TemmoPushService.listener = ::report
    }

    /** The operator may come back from Android's settings, where notifications were just allowed. */
    fun resumed() {
        if (reported == "blocked") report(null)
    }

    fun stop() {
        TemmoPushService.listener = null
    }

    /** The page was left or reloaded: its reply channel is dead. */
    fun detach() {
        page = null
    }

    /** Whether the open page took the request to show this path. */
    fun open(path: String): Boolean = send(openMessage(path))

    fun turnOff() {
        if (settings.publicKey.isNotEmpty()) UnifiedPush.unregister(activity)
        settings.publicKey = ""
        settings.subscription = null
    }

    private fun answer(request: PageMessage) {
        when (request) {
            is PageMessage.PushOn -> turnOn(request.publicKey)
            // Posted: the page's own listener must not tear down the WebView it is running in.
            is PageMessage.ChangeServer -> Handler(Looper.getMainLooper()).post(changeServer)
            is PageMessage.PushOff -> { turnOff(); report(null) }
            is PageMessage.PushState -> {
                val current = settings.publicKey
                // The server's key changed: the old subscription can never be delivered to.
                if (current.isNotEmpty() && request.publicKey.isNotEmpty() && current != request.publicKey) {
                    turnOff()
                    turnOn(request.publicKey)
                } else {
                    report(null)
                }
            }
        }
    }

    private fun turnOn(key: String) {
        val needed = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        wantedKey = key
        if (needed) permission.launch(Manifest.permission.POST_NOTIFICATIONS) else register(key)
    }

    private fun register(key: String) {
        UnifiedPush.tryUseCurrentOrDefaultDistributor(activity) { found ->
            if (found) {
                settings.publicKey = key
                UnifiedPush.register(activity, vapid = key)
            } else {
                report("unsupported")
            }
        }
    }

    private fun report(state: String?) {
        reported = state ?: currentState()
        send(pushMessage(reported, settings.subscription))
    }

    private fun currentState(): String {
        val allowed = NotificationManagerCompat.from(activity).areNotificationsEnabled()
        val askedAlready = settings.asked || Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU
        return when {
            !allowed && askedAlready -> "blocked"
            allowed && settings.subscription != null -> "on"
            else -> "off"
        }
    }

    @SuppressLint("RequiresFeature") // A reply channel exists only where the feature does.
    private fun send(message: String): Boolean {
        val target = page ?: return false
        target.postMessage(message)
        return true
    }
}

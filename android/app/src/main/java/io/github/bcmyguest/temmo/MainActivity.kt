package io.github.bcmyguest.temmo

import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.webkit.CookieManager
import android.webkit.WebStorage
import android.webkit.WebView
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import androidx.core.net.toUri
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

/** One screen: the address form, the server's web page, or the page that says it cannot be reached. */
class MainActivity : ComponentActivity(), ServerPage.Host {
    private lateinit var settings: Settings
    private lateinit var root: FrameLayout
    private lateinit var bridge: PushBridge
    private lateinit var files: FilePicker
    private var webView: WebView? = null
    // The demo is no saved server: its first page has no history, so Back returns to the form.
    private var inDemo = false

    private val back = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() {
            val page = webView
            if (inDemo && page?.canGoBack() != true) return showForm()
            page?.goBack()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(SystemBarStyle.dark(Color.TRANSPARENT), SystemBarStyle.dark(Color.TRANSPARENT))
        settings = Settings(this)
        bridge = PushBridge(this, settings, ::showForm)
        bridge.start()
        files = FilePicker(this)
        root = FrameLayout(this).apply { setBackgroundColor(getColor(R.color.background)) }
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val kinds = WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime()
            val bars = insets.getInsets(kinds)
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }
        setContentView(root)
        onBackPressedDispatcher.addCallback(this, back)
        val server = settings.server
        if (server == null || intent.action == ACTION_CHANGE_SERVER) showForm() else showServer(server, intent.getStringExtra(Notifications.EXTRA_PATH))
    }

    override fun onStart() {
        super.onStart()
        bridge.resumed()
    }

    override fun onStop() {
        CookieManager.getInstance().flush()
        super.onStop()
    }

    override fun onDestroy() {
        bridge.stop()
        closePage()
        super.onDestroy()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (intent.action == ACTION_CHANGE_SERVER) return showForm()
        val path = safePath(intent.getStringExtra(Notifications.EXTRA_PATH) ?: return)
        val server = settings.server ?: return
        if (!bridge.open(path)) showServer(server, path)
    }

    /** A long press on the app's icon offers "Change server" while the server works. */
    private fun addShortcut() {
        val label = getString(R.string.change_server)
        val open = Intent(this, MainActivity::class.java).setAction(ACTION_CHANGE_SERVER)
        val shortcut = ShortcutInfoCompat.Builder(this, "server").setShortLabel(label)
            .setIcon(IconCompat.createWithResource(this, R.mipmap.ic_launcher)).setIntent(open).build()
        ShortcutManagerCompat.setDynamicShortcuts(this, listOf(shortcut))
    }

    private fun show(view: View) {
        root.removeAllViews()
        root.addView(view, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
    }

    private fun closePage() {
        back.isEnabled = false
        bridge.detach()
        webView?.destroy()
        webView = null
    }

    private fun showForm() {
        closePage()
        inDemo = false
        show(Screens.form(this, settings.server.orEmpty(), { server ->
            if (settings.server != server) forgetServer()
            settings.server = server
            addShortcut()
            showServer(server, null)
        }, { openInBrowser(PRIVACY_URL.toUri()) }, ::showDemo))
    }

    /** The static demo: not saved as the server, and no bridge, so no push or shortcut. */
    private fun showDemo() {
        closePage()
        inDemo = true
        val page = ServerPage.create(this, DEMO_ORIGIN, this, files, demo = true)
        webView = page
        show(page)
        back.isEnabled = true
        page.loadUrl(DEMO_URL)
    }

    /** The old server's sign-in and subscription must not follow the operator to another one. */
    private fun forgetServer() {
        bridge.turnOff()
        CookieManager.getInstance().removeAllCookies(null)
        WebStorage.getInstance().deleteAllData()
    }

    private fun showServer(server: String, path: String?) {
        closePage()
        inDemo = false
        val page = ServerPage.create(this, server, this, files)
        webView = page
        bridge.attach(page, server)
        show(page)
        page.loadUrl(server + safePath(path))
    }

    override fun onPageStarted() = bridge.detach()

    override fun onHistoryChanged(canGoBack: Boolean) {
        back.isEnabled = canGoBack || inDemo
    }

    override fun onUnreachable() {
        if (inDemo) {
            closePage()
            return show(Screens.unreachable(this, DEMO_ORIGIN.toUri().authority.orEmpty(), ::showDemo, ::showForm))
        }
        val server = settings.server ?: return showForm()
        val host = server.toUri().authority.orEmpty()
        closePage()
        show(Screens.unreachable(this, host, { showServer(server, null) }, ::showForm))
    }

    override fun openInBrowser(url: Uri) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE))
        } catch (_: ActivityNotFoundException) {
            // A phone without a browser: the link does nothing.
        }
    }

    private companion object {
        const val ACTION_CHANGE_SERVER = "io.github.bcmyguest.temmo.CHANGE_SERVER"
        const val PRIVACY_URL = "https://bcmyguest.github.io/temmo/android-privacy/"
    }
}

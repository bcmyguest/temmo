package io.github.bcmyguest.temmo

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.net.Uri
import android.net.http.SslError
import android.webkit.RenderProcessGoneDetail
import android.webkit.SslErrorHandler
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient

/** The WebView that shows the operator's own server and nothing else. */
object ServerPage {
    /** Answers of a proxy, such as `tailscale serve`, whose Temmo is down. */
    private val GATEWAY_ERRORS = 502..504

    interface Host {
        fun onPageStarted()
        fun onHistoryChanged(canGoBack: Boolean)
        fun onUnreachable()
        fun openInBrowser(url: Uri)
    }

    @SuppressLint("SetJavaScriptEnabled") // Temmo is a web app; only its own origin loads here.
    fun create(context: Context, server: String, host: Host, files: FilePicker, demo: Boolean = false): WebView = WebView(context).apply {
        setBackgroundColor(context.getColor(R.color.background))
        settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        }
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        webViewClient = Client(server, host, demo)
        webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                files.pick(callback, params)
                return true
            }
        }
    }

    private class Client(private val server: String, private val host: Host, private val demo: Boolean) : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            if (!request.isForMainFrame) return false
            val url = request.url.toString()
            return when (if (demo) demoLinkTarget(url) else linkTarget(url, server)) {
                Link.APP -> false
                Link.BROWSER -> { host.openInBrowser(request.url); true }
                Link.REFUSED -> true
            }
        }

        override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) = host.onPageStarted()

        override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) = host.onHistoryChanged(view.canGoBack())

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (request.isForMainFrame) host.onUnreachable()
        }

        override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
            if (request.isForMainFrame && response.statusCode in GATEWAY_ERRORS) host.onUnreachable()
        }

        override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
            handler.cancel()
            if (originOf(error.url) == server) host.onUnreachable()
        }

        // Without this answer Android ends the whole app when the page's process dies.
        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            host.onUnreachable()
            return true
        }
    }
}

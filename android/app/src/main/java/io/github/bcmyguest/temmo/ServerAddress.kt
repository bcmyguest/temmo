package io.github.bcmyguest.temmo

import java.net.URI
import java.net.URISyntaxException

/** Where a link opens. */
enum class Link { APP, BROWSER, REFUSED }

/** What the operator typed as the server address. */
sealed interface Address {
    data class Valid(val origin: String) : Address
    data object NotHttps : Address
    data object Invalid : Address
}

private val PARTS = Regex("^([a-zA-Z][a-zA-Z0-9+.-]*)://([^/?#\\\\]*)(.*)$", RegexOption.DOT_MATCHES_ALL)

/** GitHub's own sign-in pages, which Temmo's optional sign-in passes through. */
private val SIGN_IN = listOf("/login", "/session", "/sessions")

private fun authority(scheme: String, authority: String): URI? = try {
    URI("$scheme://$authority").takeIf { !it.host.isNullOrEmpty() }
} catch (_: URISyntaxException) {
    null
}

/** Scheme, host and port of a web URL, without a default port; null for anything else. */
fun originOf(url: String): String? {
    val (schemeText, hostText) = PARTS.find(url)?.destructured ?: return null
    val scheme = schemeText.lowercase()
    if (scheme != "https" && scheme != "http") return null
    val uri = authority(scheme, hostText) ?: return null
    val default = if (scheme == "https") 443 else 80
    val port = if (uri.port == -1 || uri.port == default) "" else ":${uri.port}"
    return "$scheme://${uri.host.lowercase()}$port"
}

/** Reads a typed address: https only, reduced to its origin; the scheme may be left out. */
fun readAddress(typed: String): Address {
    val text = typed.trim()
    val url = if ("://" in text) text else "https://$text"
    val (scheme, host) = PARTS.find(url)?.destructured ?: return Address.Invalid
    if (scheme.lowercase() == "http") return Address.NotHttps
    if (scheme.lowercase() != "https" || '@' in host) return Address.Invalid
    return originOf(url)?.let { Address.Valid(it) } ?: Address.Invalid
}

/** The server and GitHub's sign-in stay in the app, other web links open in the browser, the rest is refused. */
fun linkTarget(url: String, server: String): Link {
    val origin = originOf(url) ?: return Link.REFUSED
    if (origin == server) return Link.APP
    val path = PARTS.find(url)!!.groupValues[3].substringBefore('?').substringBefore('#')
    val signIn = origin == "https://github.com" && SIGN_IN.any { path == it || path.startsWith("$it/") }
    return if (signIn) Link.APP else Link.BROWSER
}

/** A notification's path on the server; anything that could leave the server becomes "/". */
fun safePath(path: String?): String =
    if (path != null && path.startsWith("/") && !path.startsWith("//") && !path.startsWith("/\\")) path else "/"

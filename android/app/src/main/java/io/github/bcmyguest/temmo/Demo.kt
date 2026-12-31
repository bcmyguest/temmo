package io.github.bcmyguest.temmo

import java.net.URI
import java.net.URISyntaxException

/** The static demo on GitHub Pages: it has no server, so it is never saved as one. */
const val DEMO_ORIGIN = "https://bcmyguest.github.io"
const val DEMO_PATH = "/temmo/demo/"
const val DEMO_URL = DEMO_ORIGIN + DEMO_PATH

/** The demo's own pages stay in the app; other web links open in the browser, and non-web links are refused. */
fun demoLinkTarget(url: String): Link {
    val origin = originOf(url) ?: return Link.REFUSED
    val path = try {
        URI(url).normalize().rawPath.orEmpty()
    } catch (_: URISyntaxException) {
        return Link.REFUSED
    }
    val inDemo = path == DEMO_PATH.trimEnd('/') || path.startsWith(DEMO_PATH)
    return if (origin == DEMO_ORIGIN && inDemo) Link.APP else Link.BROWSER
}

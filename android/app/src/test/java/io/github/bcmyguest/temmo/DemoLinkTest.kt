package io.github.bcmyguest.temmo

import org.junit.Assert.assertEquals
import org.junit.Test

class DemoLinkTest {
    @Test fun `the demo's own pages stay in the app`() {
        for (url in listOf(DEMO_URL, "$DEMO_ORIGIN/temmo/demo", "$DEMO_ORIGIN/temmo/demo/#home", "$DEMO_ORIGIN/temmo/demo/?x=1#project=a")) {
            assertEquals(url, Link.APP, demoLinkTarget(url))
        }
    }

    @Test fun `other pages on the site open in the browser`() {
        val others = listOf(
            "$DEMO_ORIGIN/temmo/", "$DEMO_ORIGIN/temmo/android-privacy/", "$DEMO_ORIGIN/temmo/demo-other/",
            "$DEMO_ORIGIN/temmo/demo/../android-privacy/", "http://bcmyguest.github.io/temmo/demo/",
            "https://bcmyguest.github.io.evil.com/temmo/demo/", "https://github.com/bcmyguest/temmo",
        )
        for (url in others) assertEquals(url, Link.BROWSER, demoLinkTarget(url))
    }

    @Test fun `non-web links are refused`() {
        for (url in listOf("mailto:someone@example.com", "javascript:alert(1)", "intent://example", "")) {
            assertEquals(url, Link.REFUSED, demoLinkTarget(url))
        }
    }
}

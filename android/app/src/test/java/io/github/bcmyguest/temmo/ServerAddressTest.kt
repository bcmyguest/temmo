package io.github.bcmyguest.temmo

import org.junit.Assert.assertEquals
import org.junit.Test

class ServerAddressTest {
    private val server = "https://box.tail1.ts.net"

    @Test fun `a typed address becomes its origin`() {
        for (typed in listOf(server, "box.tail1.ts.net", " HTTPS://Box.Tail1.ts.net:443/#x ", "$server/a?b#c")) {
            assertEquals(typed, Address.Valid(server), readAddress(typed))
        }
        assertEquals(Address.Valid("$server:8443"), readAddress("box.tail1.ts.net:8443"))
    }

    @Test fun `http and nonsense are refused`() {
        assertEquals(Address.NotHttps, readAddress("http://box.tail1.ts.net"))
        for (typed in listOf("", "https://", "ftp://box", "https://a b", "https://me@box.tail1.ts.net")) {
            assertEquals(typed, Address.Invalid, readAddress(typed))
        }
    }

    @Test fun `only the server itself stays in the app`() {
        for (url in listOf(server, "$server/", "$server/x?a|b#c", "$server:443/x", "https://BOX.tail1.ts.net/")) {
            assertEquals(url, Link.APP, linkTarget(url, server))
        }
        val others = listOf(
            "http://box.tail1.ts.net/", "$server.evil.com/", "$server@evil.com/", "$server:8443/",
            "https://evil.com/$server", "https://evil.com\\@box.tail1.ts.net/",
        )
        for (url in others) assertEquals(url, Link.BROWSER, linkTarget(url, server))
    }

    @Test fun `github sign-in stays in the app and the rest of github does not`() {
        for (path in listOf("/login", "/login/oauth/authorize?x=1", "/sessions/two-factor/app", "/session")) {
            assertEquals(path, Link.APP, linkTarget("https://github.com$path", server))
        }
        for (path in listOf("", "/", "/loginx", "/bcmyguest/temmo", "/x?/login")) {
            assertEquals(path, Link.BROWSER, linkTarget("https://github.com$path", server))
        }
        assertEquals(Link.BROWSER, linkTarget("http://github.com/login", server))
    }

    @Test fun `other schemes are refused`() {
        for (url in listOf("javascript:alert(1)", "intent://x#Intent;end", "file:///etc/hosts", "data:text/html,x", "tel:1", "")) {
            assertEquals(url, Link.REFUSED, linkTarget(url, server))
        }
    }

    @Test fun `a notification path cannot leave the server`() {
        assertEquals("/#project=a", safePath("/#project=a"))
        for (path in listOf(null, "", "x", "//evil.com", "/\\evil.com", "https://evil.com", ".evil.com", "@evil.com")) {
            assertEquals("/", safePath(path))
        }
    }
}

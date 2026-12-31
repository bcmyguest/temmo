package io.github.bcmyguest.temmo

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

class MessagesTest {
    private val subscription = Subscription("https://push.example/1", "key", "secret")

    @Test fun `the server's payload becomes a notice`() {
        val payload = """{"title":"Approve Bash · claude#1","body":"npm test","tag":"m1","important":true,"kind":"approval","url":"/#project=a"}"""
        assertEquals(Notice("Approve Bash · claude#1", "npm test", "m1", true, "/#project=a"), readNotice(payload))
    }

    @Test fun `a payload without a title or valid JSON shows nothing`() {
        for (payload in listOf("", "x", "[]", "{}", """{"body":"x"}""")) assertNull(payload, readNotice(payload))
    }

    @Test fun `a payload's foreign url is dropped`() {
        assertEquals("/", readNotice("""{"title":"x","url":"https://evil.com"}""")?.path)
    }

    @Test fun `page requests`() {
        assertEquals(PageMessage.PushState("k"), readPageMessage("""{"type":"push-state","publicKey":"k"}"""))
        assertEquals(PageMessage.PushOn("k"), readPageMessage("""{"type":"push-on","publicKey":"k"}"""))
        assertEquals(PageMessage.PushOff, readPageMessage("""{"type":"push-off"}"""))
        assertEquals(PageMessage.ChangeServer, readPageMessage("""{"type":"change-server"}"""))
        for (text in listOf("", "{}", """{"type":"other"}""", """{"type":"push-on"}""")) assertNull(text, readPageMessage(text))
    }

    @Test fun `a subscription goes to the page only when on`() {
        val sent = JSONObject(pushMessage("on", subscription)).getJSONObject("subscription")
        assertEquals("https://push.example/1", sent.getString("endpoint"))
        assertEquals("key", sent.getJSONObject("keys").getString("p256dh"))
        assertEquals("secret", sent.getJSONObject("keys").getString("auth"))
        assertFalse(JSONObject(pushMessage("blocked", subscription)).has("subscription"))
    }
}

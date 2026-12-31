package io.github.bcmyguest.temmo

import org.json.JSONException
import org.json.JSONObject

/** The part of the server's push payload the app shows (web/server/push.ts, `Notice`). */
data class Notice(val title: String, val body: String, val tag: String, val important: Boolean, val path: String)

/** What the page asks of the app (web/app/app-push.js). */
sealed interface PageMessage {
    data class PushState(val publicKey: String) : PageMessage
    data class PushOn(val publicKey: String) : PageMessage
    data object PushOff : PageMessage
    /** The page asks the app to show the address form; a changed server is forgotten only once saved. */
    data object ChangeServer : PageMessage
}

/** The three values the server needs to send one encrypted push. */
data class Subscription(val endpoint: String, val p256dh: String, val auth: String)

private fun parse(text: String): JSONObject? = try {
    JSONObject(text)
} catch (_: JSONException) {
    null
}

/** The notice in a decrypted payload, or null when it is not one. */
fun readNotice(payload: String): Notice? {
    val json = parse(payload) ?: return null
    val title = json.optString("title")
    if (title.isEmpty()) return null
    return Notice(title, json.optString("body"), json.optString("tag"), json.optBoolean("important"), safePath(json.optString("url")))
}

/** The page's request, or null for one the app does not know. */
fun readPageMessage(text: String): PageMessage? {
    val json = parse(text) ?: return null
    val key = json.optString("publicKey")
    return when (json.optString("type")) {
        "push-state" -> PageMessage.PushState(key)
        "push-on" -> if (key.isEmpty()) null else PageMessage.PushOn(key)
        "push-off" -> PageMessage.PushOff
        "change-server" -> PageMessage.ChangeServer
        else -> null
    }
}

/** The app's push state for the page; a subscription goes with "on" only. */
fun pushMessage(state: String, subscription: Subscription?): String {
    val json = JSONObject().put("type", "push").put("state", state)
    if (state == "on" && subscription != null) {
        val keys = JSONObject().put("p256dh", subscription.p256dh).put("auth", subscription.auth)
        json.put("subscription", JSONObject().put("endpoint", subscription.endpoint).put("keys", keys))
    }
    return json.toString()
}

/** Asks the page to show a notification's thread without a reload. */
fun openMessage(path: String): String = JSONObject().put("type", "open").put("path", path).toString()

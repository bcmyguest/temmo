package io.github.bcmyguest.temmo

import android.content.Context
import androidx.core.content.edit

/** What the app remembers: the server and this phone's push subscription. */
class Settings(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("temmo", Context.MODE_PRIVATE)

    var server: String?
        get() = prefs.getString("server", null)
        set(value) = prefs.edit { putString("server", value) }

    /** The server key the subscription was made with; empty when notifications are off. */
    var publicKey: String
        get() = prefs.getString("publicKey", "").orEmpty()
        set(value) = prefs.edit { putString("publicKey", value) }

    /** Whether Android's permission prompt was shown: before that, no permission means "off", not "blocked". */
    var asked: Boolean
        get() = prefs.getBoolean("asked", false)
        set(value) = prefs.edit { putBoolean("asked", value) }

    var subscription: Subscription?
        get() {
            val endpoint = prefs.getString("endpoint", null) ?: return null
            return Subscription(endpoint, prefs.getString("p256dh", "").orEmpty(), prefs.getString("auth", "").orEmpty())
        }
        set(value) = prefs.edit {
            putString("endpoint", value?.endpoint)
            putString("p256dh", value?.p256dh)
            putString("auth", value?.auth)
        }
}

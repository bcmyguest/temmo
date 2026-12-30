package io.github.bcmyguest.temmo

import android.os.Handler
import android.os.Looper
import org.unifiedpush.android.connector.FailedReason
import org.unifiedpush.android.connector.PushService
import org.unifiedpush.android.connector.data.PushEndpoint
import org.unifiedpush.android.connector.data.PushMessage

/** Receives the subscription and the decrypted pushes, with the app open or closed. */
class TemmoPushService : PushService() {
    override fun onNewEndpoint(endpoint: PushEndpoint, instance: String) {
        val keys = endpoint.pubKeySet ?: return ended("unsupported")
        Settings(this).subscription = Subscription(endpoint.url, keys.pubKey, keys.auth)
        changed(null)
    }

    override fun onMessage(message: PushMessage, instance: String) {
        if (!message.decrypted) return
        readNotice(message.content.toString(Charsets.UTF_8))?.let { Notifications.show(this, it) }
    }

    override fun onRegistrationFailed(reason: FailedReason, instance: String) = ended("off")

    override fun onUnregistered(instance: String) = ended("off")

    private fun ended(state: String) {
        Settings(this).apply { subscription = null; publicKey = "" }
        changed(state)
    }

    companion object {
        /** The open screen, told on the main thread; its argument is a state to report, or null to work it out. */
        var listener: ((String?) -> Unit)? = null

        private val main = Handler(Looper.getMainLooper())

        private fun changed(state: String?) {
            main.post { listener?.invoke(state) }
        }
    }
}

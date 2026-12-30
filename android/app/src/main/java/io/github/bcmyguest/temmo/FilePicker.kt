package io.github.bcmyguest.temmo

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.webkit.ValueCallback
import android.webkit.WebChromeClient.FileChooserParams
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts

/** Android's file chooser for the page's attachment button. */
class FilePicker(activity: ComponentActivity) {
    private var waiting: ValueCallback<Array<Uri>>? = null
    private val chooser = activity.registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        finish(if (result.resultCode == Activity.RESULT_OK) result.data?.let(::picked) else null)
    }

    fun pick(callback: ValueCallback<Array<Uri>>, params: FileChooserParams) {
        finish(null)
        waiting = callback
        val intent = params.createIntent()
            .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == FileChooserParams.MODE_OPEN_MULTIPLE)
        try {
            chooser.launch(intent)
        } catch (_: ActivityNotFoundException) {
            finish(null)
        }
    }

    // The page's file input stays dead until its callback is answered, also with nothing.
    private fun finish(files: Array<Uri>?) {
        waiting?.onReceiveValue(files)
        waiting = null
    }

    private fun picked(data: Intent): Array<Uri>? {
        val clip = data.clipData ?: return data.data?.let { arrayOf(it) }
        return Array(clip.itemCount) { clip.getItemAt(it).uri }
    }
}

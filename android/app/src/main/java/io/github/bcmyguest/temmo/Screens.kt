package io.github.bcmyguest.temmo

import android.content.Context
import android.content.res.ColorStateList
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.view.ViewCompat

/** The two screens the app draws itself. */
object Screens {
    private const val MAX_WIDTH = 480

    fun form(context: Context, server: String, connect: (String) -> Unit, privacy: () -> Unit, demo: () -> Unit): View = column(context) {
        val field = EditText(context).apply {
            id = View.generateViewId()
            hint = context.getString(R.string.address_hint)
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            imeOptions = EditorInfo.IME_ACTION_GO
            setSingleLine()
            setText(server)
        }
        val problem = label(context, "", 14f, R.color.error).apply {
            visibility = View.GONE
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
        fun submit() {
            val message = when (val address = readAddress(field.text.toString())) {
                is Address.Valid -> return connect(address.origin)
                Address.NotHttps -> R.string.address_http
                Address.Invalid -> R.string.address_invalid
            }
            problem.setText(message)
            problem.visibility = View.VISIBLE
        }
        field.setOnEditorActionListener { _, _, _ -> submit(); true }
        addView(heading(context, context.getString(R.string.connect_title)))
        addView(label(context, context.getString(R.string.address_label), 14f, R.color.muted).apply { labelFor = field.id })
        addView(field, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        addView(problem)
        addView(label(context, context.getString(R.string.address_help), 14f, R.color.muted))
        addView(button(context, R.string.connect, main = true) { submit() })
        addView(button(context, R.string.try_demo, main = false, demo))
        addView(button(context, R.string.privacy_policy, main = false, privacy))
    }

    fun unreachable(context: Context, host: String, retry: () -> Unit, change: () -> Unit): View = column(context) {
        addView(heading(context, context.getString(R.string.unreachable, host)))
        addView(label(context, context.getString(R.string.address_help), 14f, R.color.muted))
        addView(button(context, R.string.try_again, main = true, retry))
        addView(button(context, R.string.change_server, main = false, change))
    }

    private fun column(context: Context, fill: LinearLayout.() -> Unit): View {
        val pad = dp(context, 24)
        val column = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad, pad, pad)
            fill()
        }
        val width = minOf(context.resources.displayMetrics.widthPixels, dp(context, MAX_WIDTH))
        val centred = LinearLayout(context).apply {
            gravity = Gravity.CENTER
            addView(column, LinearLayout.LayoutParams(width, WRAP_CONTENT))
        }
        return ScrollView(context).apply {
            isFillViewport = true
            addView(centred, MATCH_PARENT, WRAP_CONTENT)
        }
    }

    private fun heading(context: Context, text: String) = label(context, text, 24f, R.color.text).apply {
        ViewCompat.setAccessibilityHeading(this, true)
        setPadding(0, 0, 0, dp(context, 16))
    }

    private fun label(context: Context, text: String, size: Float, color: Int) = TextView(context).apply {
        this.text = text
        textSize = size
        setTextColor(context.getColor(color))
        setPadding(0, dp(context, 4), 0, dp(context, 8))
    }

    private fun button(context: Context, text: Int, main: Boolean, press: () -> Unit) = Button(context).apply {
        setText(text)
        isAllCaps = false
        if (main) {
            backgroundTintList = ColorStateList.valueOf(context.getColor(R.color.accent))
            setTextColor(context.getColor(R.color.background))
        }
        minHeight = dp(context, 48)
        layoutParams = LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT)
        setOnClickListener { press() }
    }

    private fun dp(context: Context, value: Int) = (value * context.resources.displayMetrics.density).toInt()
}

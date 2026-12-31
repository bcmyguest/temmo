package io.github.bcmyguest.temmo

import android.content.Context
import android.graphics.Typeface
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.view.ViewCompat

/** The two screens the app draws itself, in the web UI's colours, shapes and spacing. */
object Screens {
    private const val MAX_WIDTH = 480
    private const val TILE_DP = 56
    private const val CONTROL_DP = 52
    private const val PLAIN_DP = 48

    fun form(context: Context, server: String, connect: (String) -> Unit, privacy: () -> Unit, demo: () -> Unit): View = column(context) {
        val field = EditText(context).apply {
            id = View.generateViewId()
            hint = context.getString(R.string.address_hint)
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            imeOptions = EditorInfo.IME_ACTION_GO
            setSingleLine()
            setText(server)
            textSize = 16f
            setTextColor(context.getColor(R.color.text))
            setHintTextColor(context.getColor(R.color.muted))
            setPadding(dp(context, 16), 0, dp(context, 16), 0)
            minimumHeight = dp(context, CONTROL_DP)
        }
        val problem = label(context, "", 14f, R.color.error).apply {
            visibility = View.GONE
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
        var refused = false
        fun paintField() {
            field.setBackgroundResource(
                when {
                    refused -> R.drawable.field_error
                    field.hasFocus() -> R.drawable.field_focus
                    else -> R.drawable.field_idle
                },
            )
        }
        fun refuse(message: Int) {
            refused = true
            problem.setText(message)
            problem.visibility = View.VISIBLE
            paintField()
        }
        fun submit() {
            when (val address = readAddress(field.text.toString())) {
                is Address.Valid -> return connect(address.origin)
                Address.NotHttps -> refuse(R.string.address_http)
                Address.Invalid -> refuse(R.string.address_invalid)
            }
        }
        // Typing clears a refusal, so the message never outlives the text it judged.
        field.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
            override fun afterTextChanged(s: Editable?) {
                if (!refused) return
                refused = false
                problem.visibility = View.GONE
                paintField()
            }
        })
        field.setOnFocusChangeListener { _, _ -> paintField() }
        paintField()
        field.setOnEditorActionListener { _, _, _ -> submit(); true }
        mark(context)
        addView(heading(context, context.getString(R.string.connect_title)))
        addView(label(context, context.getString(R.string.connect_lede), 16f, R.color.muted).apply { setPadding(0, 0, 0, dp(context, 24)) })
        addView(label(context, context.getString(R.string.address_label), 14f, R.color.muted).apply { labelFor = field.id })
        addView(field, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        addView(problem)
        addView(label(context, context.getString(R.string.address_help), 14f, R.color.muted))
        addView(primary(context, R.string.connect) { submit() }, spaced(context, top = 8))
        addView(outline(context, R.string.try_demo) { demo() }, spaced(context, top = 12))
        addView(label(context, context.getString(R.string.demo_note), 14f, R.color.muted))
        addView(plain(context, R.string.privacy_policy, privacy), spaced(context, top = 8))
    }

    fun unreachable(context: Context, host: String, retry: () -> Unit, change: () -> Unit): View = column(context) {
        mark(context)
        addView(heading(context, context.getString(R.string.unreachable, host)))
        addView(label(context, context.getString(R.string.address_help), 14f, R.color.muted))
        addView(primary(context, R.string.try_again, retry), spaced(context, top = 8))
        addView(outline(context, R.string.change_server, change), spaced(context, top = 12))
    }

    private fun column(context: Context, fill: LinearLayout.() -> Unit): View {
        val pad = dp(context, 24)
        val column = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.START
            setPadding(pad, pad, pad, pad)
            fill()
        }
        val width = minOf(context.resources.displayMetrics.widthPixels, dp(context, MAX_WIDTH))
        val centred = LinearLayout(context).apply {
            gravity = Gravity.CENTER_HORIZONTAL
            addView(column, LinearLayout.LayoutParams(width, WRAP_CONTENT))
        }
        return ScrollView(context).apply {
            isFillViewport = true
            addView(centred, MATCH_PARENT, WRAP_CONTENT)
        }
    }

    /** The Temmo mark on its tile; decorative, so no content description. */
    private fun LinearLayout.mark(context: Context) {
        val tile = FrameLayout(context).apply {
            setBackgroundResource(R.drawable.mark_tile)
            addView(ImageView(context).apply {
                setImageResource(R.drawable.ic_mark)
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            }, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        }
        addView(tile, LinearLayout.LayoutParams(dp(context, TILE_DP), dp(context, TILE_DP)).apply { bottomMargin = dp(context, 24) })
    }

    private fun heading(context: Context, text: String) = label(context, text, 28f, R.color.text).apply {
        typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        ViewCompat.setAccessibilityHeading(this, true)
        setPadding(0, 0, 0, dp(context, 8))
    }

    private fun label(context: Context, text: String, size: Float, color: Int) = TextView(context).apply {
        this.text = text
        textSize = size
        setTextColor(context.getColor(color))
        setPadding(0, dp(context, 4), 0, dp(context, 8))
    }

    private fun primary(context: Context, text: Int, press: () -> Unit) = control(context, text, R.drawable.button_primary, R.color.background, press)

    private fun outline(context: Context, text: Int, press: () -> Unit) = control(context, text, R.drawable.button_outline, R.color.text, press)

    private fun control(context: Context, text: Int, background: Int, color: Int, press: () -> Unit) = Button(context).apply {
        setText(text)
        isAllCaps = false
        textSize = 16f
        setBackgroundResource(background)
        setTextColor(context.getColor(color))
        stateListAnimator = null
        elevation = 0f
        minHeight = dp(context, CONTROL_DP)
        setOnClickListener { press() }
    }

    private fun plain(context: Context, text: Int, press: () -> Unit) = Button(context).apply {
        setText(text)
        isAllCaps = false
        textSize = 16f
        setBackgroundResource(R.drawable.button_plain)
        setTextColor(context.getColor(R.color.muted))
        stateListAnimator = null
        elevation = 0f
        minHeight = dp(context, PLAIN_DP)
        setOnClickListener { press() }
    }

    private fun spaced(context: Context, top: Int) = LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(context, top) }

    private fun dp(context: Context, value: Int) = (value * context.resources.displayMetrics.density).toInt()
}

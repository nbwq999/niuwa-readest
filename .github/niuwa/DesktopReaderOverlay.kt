package com.bilingify.readest

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityServiceInfo
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.webkit.JavascriptInterface
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import org.json.JSONObject
import kotlin.math.max
import kotlin.math.min

/**
 * 牛蛙小说桌面模式：把阅读器当前章节文字做成桌面歌词式悬浮窗。
 * 未固定时可拖动、按钮翻页；固定后窗口 FLAG_NOT_TOUCHABLE 触摸穿透，
 * 通过无障碍服务拦截音量键（音量+ 上一页 / 音量- 下一页）翻页。
 */
object DesktopOverlayManager {
    private const val PREFS = "niuwa_desktop_overlay"
    private const val KEY_X = "x"
    private const val KEY_Y = "y"
    private const val PAGE_CHARS = 110

    private val mainHandler = Handler(Looper.getMainLooper())

    @Volatile
    private var running = false

    @Volatile
    private var fixed = false

    private var appContext: Context? = null
    private var rootView: View? = null
    private var windowManager: WindowManager? = null
    private var windowParams: WindowManager.LayoutParams? = null
    private var headerText: TextView? = null
    private var contentText: TextView? = null
    private var infoText: TextView? = null
    private var controlsView: View? = null
    private var pages: List<String> = emptyList()
    private var pageIndex = 0
    private var bookTitle = ""

    private fun dp(context: Context, value: Float): Int =
        TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            value,
            context.resources.displayMetrics,
        ).toInt()

    private fun paginate(raw: String, maxChars: Int): List<String> {
        val text = raw
            .replace("\r", "")
            .replace(Regex("[\\t ]+\\n"), "\n")
            .replace(Regex("\\n{3,}"), "\n\n")
            .trim()
        if (text.isEmpty()) return listOf("")
        val result = ArrayList<String>()
        var start = 0
        while (start < text.length) {
            var end = min(start + maxChars, text.length)
            if (end < text.length) {
                val minBreak = start + (maxChars * 0.65f).toInt()
                var cut = -1
                for (j in end downTo minBreak) {
                    val ch = text[j - 1]
                    if (ch == '\n' || ch == '。' || ch == '！' || ch == '？' || ch == '；') {
                        cut = j
                        break
                    }
                }
                if (cut > start) end = cut
            }
            val page = text.substring(start, end).trim()
            if (page.isNotEmpty()) result.add(page)
            if (end <= start) break
            start = end
        }
        return if (result.isEmpty()) listOf(text) else result
    }

    fun start(context: Context, payload: String): String {
        val app = context.applicationContext
        appContext = app
        if (!Settings.canDrawOverlays(app)) return "no_overlay_permission"
        val title: String
        val content: String
        try {
            val obj = JSONObject(payload)
            title = obj.optString("title", "").trim().ifBlank { "牛蛙小说" }
            content = obj.optString("content", "").trim()
        } catch (_: Throwable) {
            return "invalid_payload"
        }
        if (content.isEmpty()) return "empty_content"
        bookTitle = title
        pages = paginate(content, PAGE_CHARS)
        pageIndex = 0
        running = true
        fixed = false
        mainHandler.post { showWindow(app) }
        return "ok"
    }

    fun stop() {
        running = false
        fixed = false
        mainHandler.post { removeWindowInternal() }
    }

    fun isRunning(): Boolean = running
    fun isFixed(): Boolean = fixed && running
    fun isFixedVisible(): Boolean = fixed && running

    fun pageNext() {
        mainHandler.post {
            if (!running || pageIndex >= pages.size - 1) return@post
            pageIndex++
            renderPage()
        }
    }

    fun pagePrev() {
        mainHandler.post {
            if (!running || pageIndex <= 0) return@post
            pageIndex--
            renderPage()
        }
    }

    private fun removeWindowInternal() {
        val root = rootView
        val wm = windowManager
        if (root != null && wm != null) {
            try {
                wm.removeView(root)
            } catch (_: Throwable) {
            }
        }
        rootView = null
        windowManager = null
        windowParams = null
        headerText = null
        contentText = null
        infoText = null
        controlsView = null
    }

    private fun makeActionButton(
        context: Context,
        label: String,
        textColor: Int,
        bgColor: Int,
        onClick: () -> Unit,
    ): TextView {
        return TextView(context).apply {
            text = label
            textSize = 12f
            gravity = Gravity.CENTER
            setTextColor(textColor)
            setPadding(dp(context, 4f), dp(context, 6f), dp(context, 4f), dp(context, 6f))
            maxLines = 1
            background = GradientDrawable().apply {
                setColor(bgColor)
                cornerRadius = dp(context, 8f).toFloat()
            }
            isClickable = true
            setOnClickListener { onClick() }
        }
    }

    private fun showWindow(app: Context) {
        if (!running) return
        removeWindowInternal()
        val wm = app.getSystemService(Context.WINDOW_SERVICE) as WindowManager
        windowManager = wm
        val metrics = app.resources.displayMetrics
        val screenW = metrics.widthPixels
        val screenH = metrics.heightPixels
        val width = min((screenW * 0.86f).toInt(), dp(app, 360f))

        val root = LinearLayout(app).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(app, 14f), dp(app, 10f), dp(app, 14f), dp(app, 10f))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#E61B1B1F"))
                cornerRadius = dp(app, 16f).toFloat()
            }
            elevation = dp(app, 8f).toFloat()
        }

        val header = LinearLayout(app).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val titleView = TextView(app).apply {
            textSize = 13f
            setTextColor(Color.parseColor("#FFD6D6DA"))
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        header.addView(titleView)
        headerText = titleView

        val textView = TextView(app).apply {
            textSize = 15.5f
            setTextColor(Color.WHITE)
            setLineSpacing(0f, 1.22f)
            maxLines = 8
            ellipsize = TextUtils.TruncateAt.END
            includeFontPadding = false
            setPadding(0, dp(app, 8f), 0, dp(app, 4f))
        }
        contentText = textView

        val infoView = TextView(app).apply {
            textSize = 10f
            setTextColor(Color.parseColor("#A8FFFFFF"))
            maxLines = 2
            setPadding(0, dp(app, 4f), 0, dp(app, 4f))
        }
        infoText = infoView

        val controls = LinearLayout(app).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
        }
        val prevBtn = makeActionButton(
            app, "上一页", Color.WHITE, Color.parseColor("#33FFFFFF"),
        ) { pagePrev() }
        val nextBtn = makeActionButton(
            app, "下一页", Color.WHITE, Color.parseColor("#33FFFFFF"),
        ) { pageNext() }
        val fixBtn = makeActionButton(
            app, "固定位置", Color.parseColor("#FF1B6EFF"), Color.parseColor("#CCFFFFFF"),
        ) {
            if (fixed) return@makeActionButton
            val ctx = appContext
            if (ctx != null && !NiuwaKeyAccessibilityService.isEnabled(ctx)) {
                Toast.makeText(ctx, "请先开启牛蛙小说按键翻页服务，再固定悬浮窗", Toast.LENGTH_LONG).show()
                NiuwaKeyAccessibilityService.openSettings(ctx)
                return@makeActionButton
            }
            fixed = true
            applyFixedMode()
        }
        val closeBtn = makeActionButton(
            app, "退出", Color.parseColor("#FFFF6B6B"), Color.parseColor("#33FFFFFF"),
        ) { stop() }
        val btnParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        btnParams.setMargins(dp(app, 2f), dp(app, 8f), dp(app, 2f), 0)
        controls.addView(prevBtn, btnParams)
        controls.addView(nextBtn, LinearLayout.LayoutParams(btnParams).also {
            it.setMargins(dp(app, 2f), dp(app, 8f), dp(app, 2f), 0)
        })
        controls.addView(fixBtn, LinearLayout.LayoutParams(btnParams).also {
            it.setMargins(dp(app, 2f), dp(app, 8f), dp(app, 2f), 0)
        })
        controls.addView(closeBtn, LinearLayout.LayoutParams(btnParams).also {
            it.setMargins(dp(app, 2f), dp(app, 8f), dp(app, 2f), 0)
        })
        controlsView = controls

        root.addView(header, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
        root.addView(textView, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
        root.addView(infoView, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
        root.addView(controls, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))

        val params = WindowManager.LayoutParams(
            width,
            WindowManager.LayoutParams.WRAP_CONTENT,
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
            } else {
                @Suppress("DEPRECATION")
                WindowManager.LayoutParams.TYPE_PHONE
            },
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.START
        }
        val prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val savedX = prefs.getInt(KEY_X, Int.MIN_VALUE)
        val savedY = prefs.getInt(KEY_Y, Int.MIN_VALUE)
        params.x = if (savedX != Int.MIN_VALUE && savedX in 0..max(0, screenW - width)) {
            savedX
        } else {
            (screenW - width) / 2
        }
        params.y = if (savedY != Int.MIN_VALUE && savedY in 0..max(0, screenH - dp(app, 80f))) {
            savedY
        } else {
            (screenH * 0.18f).toInt()
        }
        windowParams = params

        val dragListener = View.OnTouchListener { _, event ->
            val p = windowParams ?: return@OnTouchListener false
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    dragStartX = event.rawX
                    dragStartY = event.rawY
                    dragOriginX = p.x
                    dragOriginY = p.y
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = (event.rawX - dragStartX).toInt()
                    val dy = (event.rawY - dragStartY).toInt()
                    p.x = (dragOriginX + dx).coerceIn(0, max(0, screenW - width))
                    val maxY = max(0, screenH - (root.height.takeIf { it > 0 } ?: dp(app, 160f)))
                    p.y = (dragOriginY + dy).coerceIn(0, maxY)
                    try {
                        wm.updateViewLayout(root, p)
                    } catch (_: Throwable) {
                    }
                    true
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    prefs.edit().putInt(KEY_X, p.x).putInt(KEY_Y, p.y).apply()
                    true
                }
                else -> false
            }
        }
        header.setOnTouchListener(dragListener)
        textView.setOnTouchListener(dragListener)

        rootView = root
        try {
            wm.addView(root, params)
        } catch (t: Throwable) {
            running = false
            fixed = false
            rootView = null
            Toast.makeText(app, "悬浮窗创建失败：${t.message ?: "未知错误"}", Toast.LENGTH_LONG).show()
            return
        }
        renderPage()
    }

    private var dragStartX = 0f
    private var dragStartY = 0f
    private var dragOriginX = 0
    private var dragOriginY = 0

    private fun applyFixedMode() {
        val wm = windowManager ?: return
        val root = rootView ?: return
        val params = windowParams ?: return
        params.flags = params.flags or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
        try {
            wm.updateViewLayout(root, params)
        } catch (_: Throwable) {
        }
        controlsView?.visibility = View.GONE
        infoText?.text = "已固定 · 音量+ 上一页 · 音量- 下一页 · 回应用菜单可关闭"
        val ctx = appContext
        if (ctx != null) {
            Toast.makeText(ctx, "已固定位置，触摸会穿透到桌面/其他应用，可用音量键翻页", Toast.LENGTH_SHORT).show()
        }
    }

    private fun renderPage() {
        val page = pages.getOrElse(pageIndex) { "" }
        contentText?.text = page
        headerText?.text = "《$bookTitle》 ${pageIndex + 1}/${pages.size.coerceAtLeast(1)}"
        if (!fixed) {
            infoText?.text = "按住标题或正文可拖动位置 · 固定后触摸穿透，用音量键翻页"
        }
    }
}

class NovelOverlayBridge(context: Context) {
    private val appContext: Context = context.applicationContext

    @JavascriptInterface
    fun hasOverlayPermission(): Boolean = Settings.canDrawOverlays(appContext)

    @JavascriptInterface
    fun openOverlaySettings() {
        try {
            val intent = Intent(
                Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                Uri.parse("package:" + appContext.packageName),
            ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            appContext.startActivity(intent)
        } catch (_: Throwable) {
            try {
                appContext.startActivity(
                    Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                )
            } catch (_: Throwable) {
            }
        }
    }

    @JavascriptInterface
    fun isAccessibilityEnabled(): Boolean = NiuwaKeyAccessibilityService.isEnabled(appContext)

    @JavascriptInterface
    fun openAccessibilitySettings() {
        NiuwaKeyAccessibilityService.openSettings(appContext)
    }

    @JavascriptInterface
    fun start(payload: String): String = DesktopOverlayManager.start(appContext, payload)

    @JavascriptInterface
    fun stop() {
        DesktopOverlayManager.stop()
    }

    @JavascriptInterface
    fun isRunning(): Boolean = DesktopOverlayManager.isRunning()

    @JavascriptInterface
    fun isFixed(): Boolean = DesktopOverlayManager.isFixed()
}

/**
 * 固定悬浮窗后拦截音量键做上一页/下一页；未开启或未固定时不影响系统音量键。
 */
class NiuwaKeyAccessibilityService : AccessibilityService() {
    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
        try {
            val info = serviceInfo
            info.flags = info.flags or AccessibilityServiceInfo.FLAG_REQUEST_FILTER_KEY_EVENTS
            serviceInfo = info
        } catch (_: Throwable) {
        }
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
    }

    override fun onInterrupt() {
    }

    override fun onKeyEvent(event: KeyEvent?): Boolean {
        if (event == null) return false
        if (!DesktopOverlayManager.isFixedVisible()) return false
        val handled = event.keyCode == KeyEvent.KEYCODE_VOLUME_UP ||
            event.keyCode == KeyEvent.KEYCODE_VOLUME_DOWN ||
            event.keyCode == KeyEvent.KEYCODE_PAGE_UP ||
            event.keyCode == KeyEvent.KEYCODE_PAGE_DOWN
        if (!handled) return false
        if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
            when (event.keyCode) {
                KeyEvent.KEYCODE_VOLUME_UP, KeyEvent.KEYCODE_PAGE_UP ->
                    DesktopOverlayManager.pagePrev()
                KeyEvent.KEYCODE_VOLUME_DOWN, KeyEvent.KEYCODE_PAGE_DOWN ->
                    DesktopOverlayManager.pageNext()
            }
        }
        return true
    }

    override fun onDestroy() {
        if (instance === this) instance = null
        super.onDestroy()
    }

    companion object {
        @Volatile
        var instance: NiuwaKeyAccessibilityService? = null

        fun isEnabled(context: Context): Boolean {
            if (instance != null) return true
            return try {
                val enabled = Settings.Secure.getString(
                    context.contentResolver,
                    Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES,
                ) ?: return false
                val full = context.packageName + "/" + NiuwaKeyAccessibilityService::class.java.name
                val short = context.packageName + "/" + NiuwaKeyAccessibilityService::class.java.simpleName
                enabled.split(':').any {
                    it.equals(full, true) ||
                        it.equals(short, true) ||
                        it.endsWith("/" + NiuwaKeyAccessibilityService::class.java.name)
                }
            } catch (_: Throwable) {
                false
            }
        }

        fun openSettings(context: Context) {
            try {
                context.startActivity(
                    Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                )
            } catch (_: Throwable) {
            }
        }
    }
}

package com.bilingify.readest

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
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/**
 * 牛蛙小说桌面模式：把阅读器当前章节文字做成悬浮窗。
 * 未固定：按住标题拖动位置，按钮「固定位置 / 退出」。
 * 固定后：只显示正文和一个锁定按钮，其余全部透明不可见；手指上下滑动正文阅读；
 * 长按悬浮窗 2 秒隐藏，长按原位置 2 秒恢复。
 */
object DesktopOverlayManager {
    private const val PREFS = "niuwa_desktop_overlay"
    private const val KEY_X = "x"
    private const val KEY_Y = "y"
    private const val LONG_PRESS_MS = 2000L

    private val mainHandler = Handler(Looper.getMainLooper())

    @Volatile
    private var running = false

    @Volatile
    private var fixed = false

    @Volatile
    private var hidden = false

    private var appContext: Context? = null
    private var rootView: View? = null
    private var restoreView: View? = null
    private var windowManager: WindowManager? = null
    private var windowParams: WindowManager.LayoutParams? = null
    private var scrollView: ScrollView? = null
    private var contentText: TextView? = null
    private var headerView: View? = null
    private var titleView: TextView? = null
    private var infoView: TextView? = null
    private var controlsView: View? = null
    private var lockBtn: TextView? = null
    private var bookTitle = ""
    private var lastContent = ""
    private var savedScrollY = 0
    private var dragStartX = 0f
    private var dragStartY = 0f
    private var dragOriginX = 0
    private var dragOriginY = 0

    private fun dp(context: Context, value: Float): Int =
        TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            value,
            context.resources.displayMetrics,
        ).toInt()

    private fun overlayType(): Int =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        } else {
            @Suppress("DEPRECATION")
            WindowManager.LayoutParams.TYPE_PHONE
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
        lastContent = content
        running = true
        fixed = false
        hidden = false
        savedScrollY = 0
        mainHandler.post { showWindow(app, false, content) }
        return "ok"
    }

    fun stop() {
        running = false
        fixed = false
        hidden = false
        mainHandler.post { removeAllWindows() }
    }

    fun isRunning(): Boolean = running
    fun isFixed(): Boolean = fixed && running

    private fun removeAllWindows() {
        val wm = windowManager
        val root = rootView
        if (root != null && wm != null) {
            try {
                wm.removeView(root)
            } catch (_: Throwable) {
            }
        }
        val restore = restoreView
        if (restore != null && wm != null) {
            try {
                wm.removeView(restore)
            } catch (_: Throwable) {
            }
        }
        rootView = null
        restoreView = null
        windowManager = null
        windowParams = null
        scrollView = null
        contentText = null
        headerView = null
        titleView = null
        infoView = null
        controlsView = null
        lockBtn = null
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
            setPadding(dp(context, 6f), dp(context, 8f), dp(context, 6f), dp(context, 8f))
            maxLines = 1
            background = GradientDrawable().apply {
                setColor(bgColor)
                cornerRadius = dp(context, 8f).toFloat()
            }
            isClickable = true
            setOnClickListener { onClick() }
        }
    }

    private fun cancelLongPress(view: View?) {
        view?.tag?.let { mainHandler.removeCallbacks(it as Runnable) }
        view?.tag = null
    }

    private fun attachLongPress(view: View, action: () -> Unit) {
        val context = view.context
        val slop = ViewConfiguration.get(context).scaledTouchSlop
        var downX = 0f
        var downY = 0f
        view.setOnTouchListener { v, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downX = event.rawX
                    downY = event.rawY
                    cancelLongPress(v)
                    val runnable = Runnable {
                        v.tag = null
                        action()
                    }
                    v.tag = runnable
                    mainHandler.postDelayed(runnable, LONG_PRESS_MS)
                }
                MotionEvent.ACTION_MOVE -> {
                    if (abs(event.rawX - downX) > slop || abs(event.rawY - downY) > slop) {
                        cancelLongPress(v)
                    }
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> cancelLongPress(v)
            }
            false
        }
    }

    private fun attachHotspotLongPress(view: View, action: () -> Unit) {
        val context = view.context
        val slop = ViewConfiguration.get(context).scaledTouchSlop
        var downX = 0f
        var downY = 0f
        view.setOnTouchListener { v, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downX = event.rawX
                    downY = event.rawY
                    cancelLongPress(v)
                    val runnable = Runnable {
                        v.tag = null
                        action()
                    }
                    v.tag = runnable
                    mainHandler.postDelayed(runnable, LONG_PRESS_MS)
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    if (abs(event.rawX - downX) > slop || abs(event.rawY - downY) > slop) {
                        cancelLongPress(v)
                    }
                    true
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    cancelLongPress(v)
                    true
                }
                else -> true
            }
        }
    }

    private fun showWindow(app: Context, startFixed: Boolean, bodyText: String) {
        if (!running) return
        removeAllWindows()
        val wm = app.getSystemService(Context.WINDOW_SERVICE) as WindowManager
        windowManager = wm
        val metrics = app.resources.displayMetrics
        val screenW = metrics.widthPixels
        val screenH = metrics.heightPixels
        val width = min((screenW * 0.86f).toInt(), dp(app, 360f))
        val textHeight = min((screenH * 0.42f).toInt(), dp(app, 300f)).coerceAtLeast(dp(app, 140f))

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
        headerView = header
        val title = TextView(app).apply {
            this.text = "《$bookTitle》"
            textSize = 13f
            setTextColor(Color.parseColor("#FFD6D6DA"))
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        titleView = title
        val lock = TextView(app).apply {
            text = "锁定"
            textSize = 11f
            gravity = Gravity.CENTER
            setTextColor(Color.WHITE)
            setPadding(dp(app, 8f), dp(app, 4f), dp(app, 8f), dp(app, 4f))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#55000000"))
                cornerRadius = dp(app, 10f).toFloat()
            }
            isClickable = true
            visibility = View.GONE
            setOnClickListener {
                if (fixed && !hidden) {
                    setFixedMode(false)
                    Toast.makeText(app, "已解锁，可拖动调整位置", Toast.LENGTH_SHORT).show()
                }
            }
        }
        lockBtn = lock
        header.addView(title)
        header.addView(lock, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT))

        val scroller = ScrollView(app).apply {
            isVerticalScrollBarEnabled = false
            overScrollMode = View.OVER_SCROLL_NEVER
            clipToPadding = false
            isFillViewport = false
        }
        val textView = TextView(app).apply {
            textSize = 15.5f
            setTextColor(Color.WHITE)
            setLineSpacing(0f, 1.32f)
            includeFontPadding = false
            this.text = bodyText
            setPadding(0, dp(app, 8f), 0, dp(app, 8f))
        }
        scroller.addView(textView, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT))
        scrollView = scroller
        contentText = textView

        val info = TextView(app).apply {
            textSize = 10f
            setTextColor(Color.parseColor("#A8FFFFFF"))
            maxLines = 2
            setPadding(0, dp(app, 4f), 0, dp(app, 4f))
            text = "按住标题可拖动位置 · 固定后上下滑动正文阅读"
        }
        infoView = info

        val controls = LinearLayout(app).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
        }
        val btnWidth = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        val fixBtn = makeActionButton(
            app, "固定位置", Color.parseColor("#FF1B6EFF"), Color.parseColor("#CCFFFFFF"),
        ) {
            if (!fixed && !hidden) {
                savedScrollY = scrollView?.scrollY ?: 0
                setFixedMode(true)
                val prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                windowParams?.let { prefs.edit().putInt(KEY_X, it.x).putInt(KEY_Y, it.y).apply() }
                Toast.makeText(app, "已固定：上下滑动正文阅读，长按悬浮窗 2 秒隐藏", Toast.LENGTH_SHORT).show()
            }
        }
        val closeBtn = makeActionButton(
            app, "退出", Color.parseColor("#FFFF6B6B"), Color.parseColor("#33FFFFFF"),
        ) { stop() }
        controls.addView(fixBtn, LinearLayout.LayoutParams(btnWidth).also {
            it.setMargins(dp(app, 2f), dp(app, 8f), dp(app, 2f), 0)
        })
        controls.addView(closeBtn, LinearLayout.LayoutParams(btnWidth).also {
            it.setMargins(dp(app, 2f), dp(app, 8f), dp(app, 2f), 0)
        })
        controlsView = controls

        root.addView(header, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
        root.addView(scroller, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, textHeight))
        root.addView(info, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
        root.addView(controls, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))

        val params = WindowManager.LayoutParams(
            width,
            WindowManager.LayoutParams.WRAP_CONTENT,
            overlayType(),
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
            if (fixed) return@OnTouchListener false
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
        // 固定时在正文区域长按 2 秒隐藏悬浮窗；不消费事件，滑动仍由 ScrollView 处理。
        attachLongPress(scroller) {
            if (fixed && !hidden) hideFixedToHotspot()
        }

        rootView = root
        try {
            wm.addView(root, params)
        } catch (t: Throwable) {
            running = false
            fixed = false
            hidden = false
            rootView = null
            Toast.makeText(app, "悬浮窗创建失败：${t.message ?: "未知错误"}", Toast.LENGTH_LONG).show()
            return
        }
        if (startFixed) {
            fixed = true
            hidden = false
            applyModeVisual(app)
            scroller.post { scroller.scrollTo(0, savedScrollY) }
        } else {
            fixed = false
            hidden = false
            applyModeVisual(app)
        }
    }

    private fun setFixedMode(toFixed: Boolean) {
        val app = appContext ?: return
        fixed = toFixed
        hidden = false
        applyModeVisual(app)
    }

    private fun applyModeVisual(app: Context) {
        val wm = windowManager ?: return
        val root = rootView ?: return
        val params = windowParams ?: return
        val metrics = app.resources.displayMetrics
        val maxH = min((metrics.heightPixels * 0.42f).toInt(), dp(app, 300f)).coerceAtLeast(dp(app, 140f))
        val scroller = scrollView

        if (fixed) {
            // 固定后：除正文和锁定按钮外全部透明不可见，并允许手指滑动正文。
            root.setBackgroundColor(Color.TRANSPARENT)
            root.elevation = 0f
            root.setPadding(dp(app, 6f), dp(app, 4f), dp(app, 6f), dp(app, 4f))
            headerView?.visibility = View.VISIBLE
            (headerView as? LinearLayout)?.gravity = Gravity.END or Gravity.CENTER_VERTICAL
            titleView?.visibility = View.GONE
            lockBtn?.visibility = View.VISIBLE
            infoView?.visibility = View.GONE
            controlsView?.visibility = View.GONE
            contentText?.setShadowLayer(dp(app, 4f).toFloat(), 0f, dp(app, 1f).toFloat(), Color.BLACK)
            scroller?.layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                maxH,
            )
            params.flags = params.flags and WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE.inv()
            params.flags = params.flags or WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
        } else {
            root.background = GradientDrawable().apply {
                setColor(Color.parseColor("#E61B1B1F"))
                cornerRadius = dp(app, 16f).toFloat()
            }
            root.elevation = dp(app, 8f).toFloat()
            root.setPadding(dp(app, 14f), dp(app, 10f), dp(app, 14f), dp(app, 10f))
            headerView?.visibility = View.VISIBLE
            (headerView as? LinearLayout)?.gravity = Gravity.START or Gravity.CENTER_VERTICAL
            titleView?.visibility = View.VISIBLE
            lockBtn?.visibility = View.GONE
            infoView?.visibility = View.VISIBLE
            controlsView?.visibility = View.VISIBLE
            contentText?.setShadowLayer(0f, 0f, 0f, 0)
            scroller?.layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                maxH,
            )
            params.flags = params.flags and WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE.inv()
            params.flags = params.flags or WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
        }
        try {
            wm.updateViewLayout(root, params)
        } catch (_: Throwable) {
        }
    }

    private fun hideFixedToHotspot() {
        if (!fixed || hidden || !running) return
        val app = appContext ?: return
        val wm = windowManager ?: return
        val root = rootView ?: return
        val params = windowParams ?: return
        val x = params.x
        val y = params.y
        val width = params.width
        val height = root.height.takeIf { it > 0 } ?: dp(app, 180f)
        savedScrollY = scrollView?.scrollY ?: savedScrollY
        cancelLongPress(scrollView)
        prefsSavePosition(app, x, y)
        try {
            wm.removeView(root)
        } catch (_: Throwable) {
        }
        rootView = null
        scrollView = null
        contentText = null
        headerView = null
        titleView = null
        infoView = null
        controlsView = null
        lockBtn = null
        hidden = true
        showRestoreHotspot(app, x, y, width, height)
        Toast.makeText(app, "已隐藏固定悬浮窗，长按原位置 2 秒可恢复", Toast.LENGTH_SHORT).show()
    }

    private fun prefsSavePosition(app: Context, x: Int, y: Int) {
        app.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putInt(KEY_X, x).putInt(KEY_Y, y).apply()
    }

    private fun showRestoreHotspot(app: Context, x: Int, y: Int, width: Int, height: Int) {
        val wm = windowManager ?: return
        removeRestoreHotspot()
        val hotspot = FrameLayout(app).apply {
            setBackgroundColor(Color.TRANSPARENT)
            alpha = 0.01f
            isClickable = true
        }
        val p = WindowManager.LayoutParams(
            width,
            height,
            overlayType(),
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            this.x = x
            this.y = y
        }
        attachHotspotLongPress(hotspot) {
            if (hidden && running) restoreFixedOverlay()
        }
        try {
            wm.addView(hotspot, p)
            restoreView = hotspot
        } catch (_: Throwable) {
            restoreView = null
            hidden = false
            Toast.makeText(app, "无法创建恢复区域，请重新打开桌面模式", Toast.LENGTH_SHORT).show()
        }
    }

    private fun removeRestoreHotspot() {
        val wm = windowManager
        val v = restoreView
        if (v != null && wm != null) {
            cancelLongPress(v)
            try {
                wm.removeView(v)
            } catch (_: Throwable) {
            }
        }
        restoreView = null
    }

    private fun restoreFixedOverlay() {
        val app = appContext ?: return
        val text = lastContent
        if (text.isEmpty()) return
        removeRestoreHotspot()
        hidden = false
        fixed = true
        val scroller = scrollView
        val pendingScroll = savedScrollY
        // 复用当前已持有的完整正文；隐藏期间不会重新拉取，原样恢复。
        showWindow(app, true, text)
        scrollView?.post { scrollView?.scrollTo(0, pendingScroll) }
        Toast.makeText(app, "已恢复固定悬浮窗", Toast.LENGTH_SHORT).show()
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
    fun isAccessibilityEnabled(): Boolean = true

    @JavascriptInterface
    fun openAccessibilitySettings() {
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

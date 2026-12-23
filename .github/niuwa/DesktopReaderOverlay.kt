package com.bilingify.readest

import android.Manifest
import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.ComponentCallbacks
import android.content.Context
import android.content.Intent
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.text.Layout
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.SeekBar
import android.widget.TextView
import android.widget.Toast
import com.doubao.gonovel.mobile.Mobile
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

object NiuwaWebHost {
    @Volatile
    var webView: WebView? = null
}

/**
 * 牛蛙小说桌面模式：把整本小说做成可滚动悬浮窗。
 * 未固定：半透明卡片，可拖动标题移动位置，可打开设置调整字号/行距/字色/粗细，按钮「设置 / 固定位置 / 退出」。
 * 固定后：只显示正文和一个锁定按钮，其余全部透明不可见；手指上下滑动连续滚动全书（分章懒加载）。
 * 固定后双指在悬浮窗上长按 1 秒隐藏：隐藏后窗口完全透明且不接收触摸，不影响桌面和其他应用操作；
 * 通过通知栏「恢复悬浮窗」恢复，保留原滚动位置。
 */
object DesktopOverlayManager {
    private const val PREFS = "niuwa_desktop_overlay"
    private const val KEY_X = "x"
    private const val KEY_Y = "y"
    private const val KEY_FONT_SIZE = "font_size"
    private const val KEY_LINE_HEIGHT = "line_height"
    private const val KEY_TEXT_COLOR = "text_color"
    private const val KEY_BOLD = "bold"
    private const val KEY_FONT_ALPHA = "font_alpha"
    private const val KEY_OVERLAY_WIDTH = "overlay_width"
    private const val KEY_TEXT_HEIGHT = "text_height"
    private const val TWO_FINGER_PRESS_MS = 1000L
    private const val CHANNEL_ID = "niuwa_desktop_overlay"
    private const val NOTIFICATION_ID = 8848
    const val ACTION_RESTORE = "com.bilingify.readest.NIUWA_RESTORE_OVERLAY"
    const val ACTION_STOP = "com.bilingify.readest.NIUWA_STOP_OVERLAY"

    private val mainHandler = Handler(Looper.getMainLooper())
    private val TEXT_COLORS = intArrayOf(
        Color.WHITE,
        Color.rgb(17, 17, 17),
        Color.rgb(85, 85, 85),
        Color.rgb(139, 90, 43),
        Color.rgb(46, 125, 50),
        Color.rgb(21, 101, 192),
    )

    @Volatile
    private var running = false

    @Volatile
    private var fixed = false

    @Volatile
    private var hidden = false

    private var appContext: Context? = null
    private var rootView: View? = null
    private var windowManager: WindowManager? = null
    private var windowParams: WindowManager.LayoutParams? = null
    private var scrollView: ScrollView? = null
    private var contentContainer: LinearLayout? = null
    private var contentText: TextView? = null
    private var headerView: View? = null
    private var titleView: TextView? = null
    private var infoView: TextView? = null
    private var loadMoreHint: TextView? = null
    private var controlsView: View? = null
    private var lockBtn: TextView? = null
    private var settingsPanel: LinearLayout? = null
    private var settingsScroll: ScrollView? = null
    private var columnRoot: LinearLayout? = null
    private var settingsButton: TextView? = null
    private var fontSizeLabel: TextView? = null
    private var lineHeightLabel: TextView? = null
    private var opacitySeek: SeekBar? = null
    private var opacityLabel: TextView? = null
    private var resizeHandle: View? = null
    private var weightNormalBtn: TextView? = null
    private var weightBoldBtn: TextView? = null
    private val colorSwatches = mutableListOf<Pair<Int, View>>()
    private val chapterViews = mutableListOf<TextView>()
    private var chapters = mutableListOf<String>()
    private var loadedChapters = 0
    private var isAppending = false

    @Volatile
    private var awaitingMore = false

    @Volatile
    private var streamDone = true
    private var settingsVisible = false
    private var bookTitle = ""
    private var savedScrollY = 0
    private var dragStartX = 0f
    private var dragStartY = 0f
    private var dragOriginX = 0
    private var dragOriginY = 0
    private var screenWidth = 1080
    private var screenHeight = 1920
    private var configCallbacks: ComponentCallbacks? = null
    private var twoFingerRunnable: Runnable? = null
    private var twoFingerActive = false
    private var twoFingerDownX = 0f
    private var twoFingerDownY = 0f
    private var resizeStartX = 0f
    private var resizeStartY = 0f
    private var resizeStartWidth = 0
    private var resizeStartHeight = 0
    // 未固定时用户自定义的窗口宽度与正文可视高度；0 表示使用默认尺寸。
    private var customWidthPx = 0
    private var customTextHeightPx = 0
    private var lastUnfixedTextHeight = 0

    // 在线阅读书籍由原生直接抓取下一章，不依赖退到后台后会被系统冻结的 WebView 定时器。
    private var onlineMode = false
    private var onlineKey = ""
    private var onlineBookId = ""
    private var onlineNextIndex = 0
    @Volatile
    private var onlineChapterRefs: List<JSONObject>? = null
    @Volatile
    private var onlineFetching = false
    @Volatile
    private var onlineDone = false
    private var onlineAttempt = 0
    @Volatile
    private var onlineSession = 0

    // 排版设置（字号/行距/字色/粗细可在悬浮窗设置面板调整；字体始终跟随阅读器当前字体）
    private var fontSize = 18f
    private var lineHeight = 1.45f
    private var textColor = Color.WHITE
    private var fontAlphaPercent = 100
    private var bold = false
    private var readerDefaultFontSize = 18f
    private var readerDefaultLineHeight = 1.45f
    private var readerDefaultBold = false
    private var primaryFont = ""
    private var cjkFont = ""
    private var defaultFont = "Serif"
    private var serifFont = ""
    private var sansSerifFont = ""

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

    private fun refreshScreenMetrics(app: Context, wm: WindowManager) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                val bounds = wm.currentWindowMetrics.bounds
                screenWidth = bounds.width().coerceAtLeast(1)
                screenHeight = bounds.height().coerceAtLeast(1)
            } else {
                val dm = app.resources.displayMetrics
                screenWidth = dm.widthPixels.coerceAtLeast(1)
                screenHeight = dm.heightPixels.coerceAtLeast(1)
            }
        } catch (_: Throwable) {
            val dm = app.resources.displayMetrics
            screenWidth = dm.widthPixels.coerceAtLeast(1)
            screenHeight = dm.heightPixels.coerceAtLeast(1)
        }
    }

    private fun overlayWidth(app: Context): Int =
        min((min(screenWidth, screenHeight) * 0.86f).toInt(), dp(app, 360f))

    private fun maxTextHeight(app: Context): Int =
        min((screenHeight * 0.42f).toInt(), dp(app, 300f)).coerceAtLeast(dp(app, 140f))

    private fun minOverlayWidth(app: Context): Int = dp(app, 280f)

    private fun effectiveWidth(app: Context): Int {
        val maxW = max(minOverlayWidth(app), screenWidth - dp(app, 4f))
        return if (customWidthPx > 0) {
            customWidthPx.coerceIn(minOverlayWidth(app), maxW)
        } else {
            overlayWidth(app)
        }
    }

    /**
     * 根据当前屏幕方向、是否展开设置面板以及用户自定义尺寸，统一更新正文区与设置面板高度。
     * 设置面板放在可滚动容器里并限制最大高度，横屏时底部的「收起 / 固定位置 / 退出」始终可见。
     */
    private fun applyLayoutSizing(app: Context) {
        val scroller = scrollView ?: return
        val baseTextH = if (customTextHeightPx > 0) customTextHeightPx else maxTextHeight(app)
        val chromeDp = 180f
        val avail = (screenHeight - dp(app, chromeDp)).coerceAtLeast(dp(app, 180f))
        val normalTextH = baseTextH.coerceIn(dp(app, 80f), max(dp(app, 80f), avail))
        if (fixed) {
            // 固定前后正文显示区域大小保持一致：沿用固定前正文区的高度（含用户拖动调整后的尺寸）。
            val fixedMaxH = max(dp(app, 80f), screenHeight - dp(app, 60f))
            val textH = (lastUnfixedTextHeight.takeIf { it > 0 } ?: normalTextH).coerceAtMost(fixedMaxH)
            scroller.layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                textH,
            )
            settingsScroll?.visibility = View.GONE
            return
        }
        if (settingsVisible) {
            val minText = dp(app, 100f)
            val desiredPanel = dp(app, 215f)
            val panelH = desiredPanel.coerceAtMost((avail - minText).coerceAtLeast(dp(app, 88f)))
                .coerceAtLeast(dp(app, 88f))
            val textH = (avail - panelH).coerceIn(dp(app, 80f), max(dp(app, 80f), baseTextH))
            scroller.layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                textH,
            )
            lastUnfixedTextHeight = textH
            settingsScroll?.layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                panelH,
            )
            settingsScroll?.visibility = View.VISIBLE
        } else {
            scroller.layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                normalTextH,
            )
            lastUnfixedTextHeight = normalTextH
            settingsScroll?.visibility = View.GONE
            settingsScroll?.layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            )
        }
    }

    private fun clampWindowToBounds(app: Context) {
        if (!running) return
        val wm = windowManager ?: return
        val root = rootView ?: return
        val p = windowParams ?: return
        val rw = p.width.takeIf { it > 0 } ?: root.width
        val rh = root.height.takeIf { it > 0 } ?: dp(app, 220f)
        p.x = p.x.coerceIn(0, max(0, screenWidth - rw))
        p.y = p.y.coerceIn(0, max(0, screenHeight - rh))
        try {
            wm.updateViewLayout(root, p)
        } catch (_: Throwable) {
        }
    }

    private val streamRetryRunnable = object : Runnable {
        override fun run() {
            if (!running || hidden || !awaitingMore || onlineMode || streamDone) return
            requestJsMoreChapters()
            mainHandler.postDelayed(this, 1200L)
        }
    }

    fun start(context: Context, payload: String): String {
        val app = context.applicationContext
        appContext = app
        if (!Settings.canDrawOverlays(app)) return "no_overlay_permission"
        val title: String
        val content: String
        val parsedChapters = mutableListOf<String>()
        var streamRequested = false
        var parsedOnlineKey = ""
        var parsedOnlineBookId = ""
        var parsedOnlineStart = 0
        try {
            val obj = JSONObject(payload)
            title = obj.optString("title", "").trim().ifBlank { "牛蛙小说" }
            content = obj.optString("content", "").trim()
            streamRequested = obj.optBoolean("streaming", false)
            parsedOnlineKey = obj.optString("onlineKey", "").trim()
            parsedOnlineBookId = obj.optString("onlineBookId", "").trim()
            parsedOnlineStart = obj.optInt("onlineStartIndex", 0).coerceAtLeast(0)
            val chapterArray = obj.optJSONArray("chapters")
            if (chapterArray != null) {
                for (i in 0 until chapterArray.length()) {
                    val chapter = chapterArray.optString(i, "").trim()
                    if (chapter.isNotEmpty()) parsedChapters.add(chapter)
                }
            }
            val fontObj = obj.optJSONObject("font")
            if (fontObj != null) {
                primaryFont = fontObj.optString("family", "")
                cjkFont = fontObj.optString("cjkFont", "")
                defaultFont = fontObj.optString("defaultFont", "Serif").ifBlank { "Serif" }
                serifFont = fontObj.optString("serifFont", "")
                sansSerifFont = fontObj.optString("sansSerifFont", "")
                val fs = fontObj.optDouble("fontSize", 18.0).toFloat()
                if (fs.isFinite() && fs > 4f && fs < 80f) readerDefaultFontSize = fs
                val lh = fontObj.optDouble("lineHeight", 1.45).toFloat()
                if (lh.isFinite() && lh > 0.5f && lh < 5f) readerDefaultLineHeight = lh
                readerDefaultBold = fontObj.optInt("fontWeight", 400) >= 600
            }
        } catch (_: Throwable) {
            return "invalid_payload"
        }
        if (parsedChapters.isEmpty() && content.isNotEmpty()) parsedChapters.add(content)
        if (parsedChapters.isEmpty()) return "empty_content"
        bookTitle = title
        chapters = parsedChapters
        running = true
        fixed = false
        hidden = false
        savedScrollY = 0
        loadedChapters = 0
        awaitingMore = false
        streamDone = !streamRequested
        onlineSession++
        onlineMode = parsedOnlineKey.isNotEmpty() && parsedOnlineBookId.isNotEmpty()
        onlineKey = parsedOnlineKey
        onlineBookId = parsedOnlineBookId
        onlineNextIndex = parsedOnlineStart + 1
        onlineChapterRefs = null
        onlineFetching = false
        onlineDone = false
        onlineAttempt = 0
        mainHandler.post { showWindow(app, false) }
        return "ok"
    }

    fun stop() {
        stopInternal(appContext)
    }

    fun stopFromReceiver(context: Context) {
        stopInternal(context.applicationContext)
    }

    private fun stopInternal(app: Context?) {
        running = false
        fixed = false
        hidden = false
        onlineSession++
        cancelTwoFingerPress()
        mainHandler.removeCallbacks(streamRetryRunnable)
        if (app != null) cancelHiddenNotification(app)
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
        configCallbacks?.let { cb ->
            try {
                appContext?.unregisterComponentCallbacks(cb)
            } catch (_: Throwable) {
            }
        }
        configCallbacks = null
        cancelTwoFingerPress()
        mainHandler.removeCallbacks(streamRetryRunnable)
        rootView = null
        windowManager = null
        windowParams = null
        scrollView = null
        contentContainer = null
        contentText = null
        headerView = null
        titleView = null
        infoView = null
        loadMoreHint = null
        controlsView = null
        lockBtn = null
        settingsPanel = null
        settingsScroll = null
        columnRoot = null
        settingsButton = null
        fontSizeLabel = null
        lineHeightLabel = null
        opacitySeek = null
        opacityLabel = null
        resizeHandle = null
        settingsVisible = false
        customWidthPx = 0
        customTextHeightPx = 0
        lastUnfixedTextHeight = 0
        weightNormalBtn = null
        weightBoldBtn = null
        colorSwatches.clear()
        chapterViews.clear()
        awaitingMore = false
        onlineChapterRefs = null
        onlineFetching = false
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

    private fun makeSmallChip(context: Context, label: String, onClick: () -> Unit): TextView {
        return TextView(context).apply {
            text = label
            textSize = 12f
            gravity = Gravity.CENTER
            setPadding(dp(context, 9f), dp(context, 5f), dp(context, 9f), dp(context, 5f))
            maxLines = 1
            isClickable = true
            setOnClickListener { onClick() }
            styleChip(this, false)
        }
    }

    private fun styleChip(view: TextView, selected: Boolean) {
        val context = view.context
        view.background = GradientDrawable().apply {
            setColor(if (selected) Color.parseColor("#334D8DFF") else Color.parseColor("#22FFFFFF"))
            cornerRadius = dp(context, 7f).toFloat()
            if (selected) setStroke(dp(context, 1f), Color.parseColor("#4D8DFF"))
        }
        view.setTextColor(if (selected) Color.parseColor("#8AB4FF") else Color.parseColor("#E6FFFFFF"))
    }

    private fun cancelTwoFingerPress() {
        twoFingerRunnable?.let { mainHandler.removeCallbacks(it) }
        twoFingerRunnable = null
        twoFingerActive = false
    }

    /**
     * 固定状态下双指按住悬浮窗 1 秒触发隐藏；单指滑动仍交还给 ScrollView 处理。
     * 返回 false 不消费触摸事件，避免影响上下滚动。
     */
    private fun attachTwoFingerLongPress(view: View, action: () -> Unit) {
        val slop = ViewConfiguration.get(view.context).scaledTouchSlop
        view.setOnTouchListener { _, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> cancelTwoFingerPress()
                MotionEvent.ACTION_POINTER_DOWN -> {
                    if (event.pointerCount >= 2 && fixed && !hidden && running && !twoFingerActive) {
                        cancelTwoFingerPress()
                        twoFingerActive = true
                        twoFingerDownX = (event.getX(0) + event.getX(1)) / 2f
                        twoFingerDownY = (event.getY(0) + event.getY(1)) / 2f
                        val runnable = Runnable {
                            twoFingerRunnable = null
                            if (twoFingerActive && fixed && !hidden && running) {
                                twoFingerActive = false
                                action()
                            }
                        }
                        twoFingerRunnable = runnable
                        mainHandler.postDelayed(runnable, TWO_FINGER_PRESS_MS)
                    }
                }
                MotionEvent.ACTION_MOVE -> {
                    if (twoFingerActive) {
                        if (event.pointerCount < 2) {
                            cancelTwoFingerPress()
                        } else {
                            val cx = (event.getX(0) + event.getX(1)) / 2f
                            val cy = (event.getY(0) + event.getY(1)) / 2f
                            val dx = cx - twoFingerDownX
                            val dy = cy - twoFingerDownY
                            val limit = slop * 3f
                            if (dx * dx + dy * dy > limit * limit) cancelTwoFingerPress()
                        }
                    }
                }
                MotionEvent.ACTION_POINTER_UP -> {
                    if (twoFingerActive && event.pointerCount <= 2) cancelTwoFingerPress()
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> cancelTwoFingerPress()
            }
            false
        }
    }

    private fun loadStylePrefs(app: Context) {
        val prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val defSize = if (readerDefaultFontSize.isFinite()) {
            readerDefaultFontSize.coerceIn(12f, 36f)
        } else {
            18f
        }
        val defLine = if (readerDefaultLineHeight.isFinite()) {
            readerDefaultLineHeight.coerceIn(1.0f, 2.4f)
        } else {
            1.45f
        }
        val savedSize = prefs.getFloat(KEY_FONT_SIZE, defSize)
        fontSize = if (savedSize.isFinite()) savedSize.coerceIn(12f, 36f) else defSize
        val savedLine = prefs.getFloat(KEY_LINE_HEIGHT, defLine)
        lineHeight = if (savedLine.isFinite()) savedLine.coerceIn(1.0f, 2.4f) else defLine
        textColor = prefs.getInt(KEY_TEXT_COLOR, Color.WHITE)
        fontAlphaPercent = prefs.getInt(KEY_FONT_ALPHA, 100).coerceIn(0, 100)
        bold = prefs.getBoolean(KEY_BOLD, readerDefaultBold)
    }

    private fun saveStylePrefs(app: Context) {
        app.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putFloat(KEY_FONT_SIZE, fontSize)
            .putFloat(KEY_LINE_HEIGHT, lineHeight)
            .putInt(KEY_TEXT_COLOR, textColor)
            .putInt(KEY_FONT_ALPHA, fontAlphaPercent)
            .putBoolean(KEY_BOLD, bold)
            .apply()
    }

    private fun prefsSavePosition(app: Context, x: Int, y: Int) {
        app.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putInt(KEY_X, x).putInt(KEY_Y, y).apply()
    }

    private fun displayFontName(): String {
        val name = cjkFont.ifBlank { primaryFont }.ifBlank {
            if (defaultFont.lowercase().startsWith("sans")) "无衬线体" else "衬线体"
        }
        return "跟随阅读器：$name"
    }

    private fun resolveTypeface(style: Int): Typeface {
        val source = cjkFont.ifBlank { primaryFont }.ifBlank { defaultFont }
        val lower = source.lowercase()
        val generic = when {
            lower.contains("kai") || lower.contains("song") || lower.contains("serif") ||
                lower.contains("bitter") || lower.contains("georgia") ||
                lower.contains("times") || lower.contains("宋") || lower.contains("楷") -> "serif"
            lower.contains("sans") || lower.contains("hei") || lower.contains("roboto") ||
                lower.contains("arial") || lower.contains("pingfang") || lower.contains("黑") -> "sans-serif"
            defaultFont.lowercase().startsWith("sans") -> "sans-serif"
            else -> "serif"
        }
        return Typeface.create(generic, style)
    }

    private fun applyTextShadow(view: TextView) {
        val app = appContext ?: return
        if (fixed && !hidden) {
            val lightText = Color.luminance(textColor) > 0.45f
            val shadow = if (lightText) {
                Color.argb(200, 0, 0, 0)
            } else {
                Color.argb(200, 255, 255, 255)
            }
            view.setShadowLayer(dp(app, 4f).toFloat(), 0f, dp(app, 1f).toFloat(), shadow)
        } else {
            view.setShadowLayer(0f, 0f, 0f, 0)
        }
    }

    private fun applyTextStyle(view: TextView) {
        val app = appContext ?: return
        view.typeface = resolveTypeface(if (bold) Typeface.BOLD else Typeface.NORMAL)
        view.setTextSize(TypedValue.COMPLEX_UNIT_SP, fontSize)
        view.setLineSpacing(0f, lineHeight)
        view.setLetterSpacing(0.015f)
        val alpha = (Color.alpha(textColor) * fontAlphaPercent / 100).coerceIn(0, 255)
        view.setTextColor(Color.argb(alpha, Color.red(textColor), Color.green(textColor), Color.blue(textColor)))
        applyTextShadow(view)
        view.setPadding(0, dp(app, 4f), 0, dp(app, 4f))
        view.includeFontPadding = false
        view.setTextIsSelectable(false)
        // 宽度变化时按原段落（保留换行与段首缩进）自动换行，不截断、不横向滚动。
        view.setHorizontallyScrolling(false)
        view.isSingleLine = false
        view.breakStrategy = Layout.BREAK_STRATEGY_HIGH_QUALITY
    }

    private fun appendNextChapters(count: Int) {
        val app = appContext ?: return
        val container = contentContainer ?: return
        var added = 0
        while (loadedChapters < chapters.size && added < count) {
            val tv = TextView(app)
            tv.text = chapters[loadedChapters]
            applyTextStyle(tv)
            val lp = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            )
            lp.bottomMargin = dp(app, 18f)
            container.addView(tv, lp)
            chapterViews.add(tv)
            loadedChapters++
            added++
        }
        contentText = chapterViews.lastOrNull()
    }

    private fun updateLoadMoreHint() {
        val hint = loadMoreHint ?: return
        hint.visibility = if (awaitingMore && !streamDone && !fixed && !hidden) View.VISIBLE else View.GONE
    }

    private fun maybeLoadMore() {
        if (isAppending || hidden) return
        val app = appContext ?: return
        val sv = scrollView ?: return
        val child = sv.getChildAt(0) ?: return
        if (sv.height <= 0 || child.height <= 0) return
        if (sv.scrollY + sv.height >= child.height - dp(app, 240f)) {
            if (loadedChapters < chapters.size) {
                isAppending = true
                appendNextChapters(3)
                isAppending = false
                sv.post {
                    if (!hidden && running) maybeLoadMore()
                }
            } else if (!streamDone) {
                if (onlineMode) {
                    if (!onlineFetching && !onlineDone) {
                        awaitingMore = true
                        updateLoadMoreHint()
                        requestNextOnlineChapter()
                    }
                } else {
                    val wasAwaiting = awaitingMore
                    awaitingMore = true
                    updateLoadMoreHint()
                    if (!wasAwaiting) {
                        mainHandler.removeCallbacks(streamRetryRunnable)
                        mainHandler.post(streamRetryRunnable)
                    }
                }
            }
        }
    }

    private fun unescapeOnlineContent(s: String): String =
        s.replace("&nbsp;", " ")
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&quot;", "\"")
            .replace("&#39;", "'")
            .replace("&apos;", "'")
            .replace("&amp;", "&")

    private fun formatOnlineChapterText(title: String, content: String): String {
        val cleanTitle = title.trim()
        val body = unescapeOnlineContent(content)
            .replace("\r\n", "\n")
            .replace('\r', '\n')
            .trim()
        return if (cleanTitle.isNotEmpty()) "$cleanTitle\n\n$body" else body
    }

    /**
     * 在线阅读：由原生线程直接调用 Go 书源引擎获取下一章，不依赖退到后台后会被冻结的
     * WebView 定时器，避免悬浮窗一直卡在“正在加载后续章节…”。
     */
    private fun requestNextOnlineChapter() {
        if (!onlineMode || onlineFetching || onlineDone || !running) return
        val session = onlineSession
        onlineFetching = true
        val key = onlineKey
        val bookId = onlineBookId
        Thread {
            try {
                var refs = onlineChapterRefs
                if (refs == null || refs.isEmpty()) {
                    val detailJson = Mobile.detail(key, bookId)
                    if (detailJson.isNullOrBlank()) throw RuntimeException("目录为空")
                    val detail = JSONObject(detailJson)
                    val arr = detail.optJSONArray("chapters") ?: throw RuntimeException("目录为空")
                    val built = ArrayList<JSONObject>()
                    for (i in 0 until arr.length()) {
                        val item = arr.optJSONObject(i)
                        if (item != null) built.add(item)
                    }
                    if (built.isEmpty()) throw RuntimeException("目录为空")
                    onlineChapterRefs = built
                    refs = built
                }
                val list: List<JSONObject> = refs ?: throw RuntimeException("目录为空")
                val index = onlineNextIndex
                if (index >= list.size) {
                    mainHandler.post {
                        if (session != onlineSession || !running) return@post
                        onlineDone = true
                        streamDone = true
                        onlineFetching = false
                        awaitingMore = false
                        updateLoadMoreHint()
                    }
                    return@Thread
                }
                val chapter = list[index]
                val cj = JSONObject()
                cj.put("id", chapter.optString("id").ifEmpty { chapter.optString("url") })
                cj.put("title", chapter.optString("title"))
                cj.put("url", chapter.optString("url"))
                val chapterJson = Mobile.chapter(key, bookId, cj.toString())
                if (chapterJson.isNullOrBlank()) throw RuntimeException("章节内容为空")
                val parsed = JSONObject(chapterJson)
                val content = parsed.optString("content")
                if (content.isBlank()) {
                    throw RuntimeException(parsed.optString("error", "章节内容为空"))
                }
                val chapterTitle = parsed.optString("title").ifEmpty { chapter.optString("title") }
                val text = formatOnlineChapterText(chapterTitle, content)
                mainHandler.post {
                    if (session != onlineSession || !running) return@post
                    onlineFetching = false
                    onlineAttempt = 0
                    onlineNextIndex = index + 1
                    val total = onlineChapterRefs?.size ?: onlineNextIndex
                    if (onlineNextIndex >= total) {
                        onlineDone = true
                        streamDone = true
                    }
                    chapters.add(text)
                    awaitingMore = false
                    updateLoadMoreHint()
                    appendNextChapters(1)
                    scrollView?.post {
                        if (running && !hidden) {
                            try {
                                maybeLoadMore()
                            } catch (_: Throwable) {
                            }
                        }
                    }
                }
            } catch (t: Throwable) {
                mainHandler.post {
                    if (session != onlineSession || !running) return@post
                    onlineAttempt++
                    if (onlineAttempt <= 3 && !onlineDone) {
                        mainHandler.postDelayed({
                            if (session == onlineSession && running && onlineMode && !onlineDone) {
                                onlineFetching = false
                                requestNextOnlineChapter()
                            }
                        }, 1000L)
                    } else {
                        onlineFetching = false
                        onlineAttempt = 0
                        awaitingMore = false
                        updateLoadMoreHint()
                        try {
                            Toast.makeText(
                                appContext,
                                "下一章加载失败：${t.message ?: "网络异常"}，再次滑到底部可重试",
                                Toast.LENGTH_SHORT,
                            ).show()
                        } catch (_: Throwable) {
                        }
                    }
                }
            }
        }.start()
    }

    private fun requestJsMoreChapters() {
        try {
            NiuwaWebHost.webView?.evaluateJavascript(
                "try{if(window.__niuwaOverlayNeedMore)window.__niuwaOverlayNeedMore();}catch(e){}",
                null,
            )
        } catch (_: Throwable) {
        }
    }

    fun needsMoreChapters(): Boolean = running && awaitingMore

    fun appendChapters(payload: String): Boolean {
        if (!running) return false
        mainHandler.post {
            if (!running) return@post
            try {
                val obj = JSONObject(payload)
                val arr = obj.optJSONArray("chapters")
                if (arr != null) {
                    for (i in 0 until arr.length()) {
                        val chapter = arr.optString(i, "").trim()
                        if (chapter.isNotEmpty()) chapters.add(chapter)
                    }
                }
                if (obj.optBoolean("done", false)) {
                    streamDone = true
                    mainHandler.removeCallbacks(streamRetryRunnable)
                }
                awaitingMore = false
                updateLoadMoreHint()
                maybeLoadMore()
            } catch (_: Throwable) {
            }
        }
        return true
    }

    /**
     * 未固定时显示在右下角的缩放手柄：按住拖动即可同时改变悬浮窗宽度和正文可视高度。
     */
    private fun buildResizeHandle(app: Context): View {
        val handle = TextView(app).apply {
            text = "◢"
            textSize = 18f
            gravity = Gravity.BOTTOM or Gravity.END
            setTextColor(Color.parseColor("#B8FFFFFF"))
            includeFontPadding = false
            setPadding(0, 0, dp(app, 2f), 0)
            contentDescription = "拖动调整悬浮窗大小"
            isClickable = true
        }
        handle.setOnTouchListener { v, event ->
            if (fixed || hidden) return@setOnTouchListener false
            val p = windowParams ?: return@setOnTouchListener false
            val wm = windowManager ?: return@setOnTouchListener false
            val root = rootView ?: return@setOnTouchListener false
            val scroller = scrollView ?: return@setOnTouchListener false
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    refreshScreenMetrics(app, wm)
                    resizeStartX = event.rawX
                    resizeStartY = event.rawY
                    resizeStartWidth = p.width.takeIf { it > 0 } ?: root.width
                    resizeStartHeight = (scroller.layoutParams?.height ?: maxTextHeight(app))
                        .takeIf { it > 0 } ?: maxTextHeight(app)
                    v.alpha = 0.55f
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    refreshScreenMetrics(app, wm)
                    val dx = (event.rawX - resizeStartX).toInt()
                    val dy = (event.rawY - resizeStartY).toInt()
                    val minW = minOverlayWidth(app)
                    val maxW = max(minW, screenWidth - p.x)
                    val newW = (resizeStartWidth + dx).coerceIn(minW, maxW)
                    val minH = dp(app, 80f)
                    val panelReserve = if (settingsVisible) dp(app, 215f) else 0
                    val maxH = (screenHeight - p.y - dp(app, 180f) - panelReserve).coerceAtLeast(minH)
                    val newH = (resizeStartHeight + dy).coerceIn(minH, maxH)
                    customWidthPx = newW
                    customTextHeightPx = newH
                    p.width = newW
                    applyLayoutSizing(app)
                    val estRootH = newH + dp(app, 180f) + panelReserve
                    p.y = p.y.coerceIn(0, max(0, screenHeight - estRootH))
                    for (tv in chapterViews) {
                        tv.requestLayout()
                        tv.invalidate()
                    }
                    root.requestLayout()
                    try {
                        wm.updateViewLayout(root, p)
                    } catch (_: Throwable) {
                    }
                    true
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    v.alpha = 1f
                    app.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                        .putInt(KEY_OVERLAY_WIDTH, customWidthPx)
                        .putInt(KEY_TEXT_HEIGHT, customTextHeightPx)
                        .apply()
                    prefsSavePosition(app, p.x, p.y)
                    true
                }
                else -> false
            }
        }
        return handle
    }

    private fun buildSettingsPanel(app: Context): LinearLayout {
        val panel = LinearLayout(app).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.VISIBLE
            setPadding(0, dp(app, 6f), 0, dp(app, 2f))
        }
        val fontInfo = TextView(app).apply {
            text = displayFontName()
            textSize = 11f
            setTextColor(Color.parseColor("#B8FFFFFF"))
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
        }
        panel.addView(fontInfo)

        val sizeRow = LinearLayout(app).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val sizeTitle = TextView(app).apply {
            text = "字号"
            textSize = 12f
            setTextColor(Color.parseColor("#D8FFFFFF"))
        }
        sizeRow.addView(sizeTitle, LinearLayout.LayoutParams(dp(app, 42f), LinearLayout.LayoutParams.WRAP_CONTENT))
        val sizeMinus = makeSmallChip(app, "A-") { adjustFontSize(-1f) }
        sizeRow.addView(sizeMinus)
        fontSizeLabel = TextView(app).apply {
            text = fontSize.toInt().toString()
            textSize = 12f
            gravity = Gravity.CENTER
            setTextColor(Color.WHITE)
        }
        sizeRow.addView(fontSizeLabel, LinearLayout.LayoutParams(dp(app, 34f), LinearLayout.LayoutParams.WRAP_CONTENT))
        val sizePlus = makeSmallChip(app, "A+") { adjustFontSize(1f) }
        sizeRow.addView(sizePlus)
        panel.addView(sizeRow)

        val lineRow = LinearLayout(app).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, dp(app, 5f), 0, 0)
        }
        val lineTitle = TextView(app).apply {
            text = "行距"
            textSize = 12f
            setTextColor(Color.parseColor("#D8FFFFFF"))
        }
        lineRow.addView(lineTitle, LinearLayout.LayoutParams(dp(app, 42f), LinearLayout.LayoutParams.WRAP_CONTENT))
        val lineMinus = makeSmallChip(app, "紧") { adjustLineHeight(-0.1f) }
        lineRow.addView(lineMinus)
        lineHeightLabel = TextView(app).apply {
            text = String.format(java.util.Locale.US, "%.1f", this@DesktopOverlayManager.lineHeight)
            textSize = 12f
            gravity = Gravity.CENTER
            setTextColor(Color.WHITE)
        }
        lineRow.addView(lineHeightLabel, LinearLayout.LayoutParams(dp(app, 34f), LinearLayout.LayoutParams.WRAP_CONTENT))
        val linePlus = makeSmallChip(app, "松") { adjustLineHeight(0.1f) }
        lineRow.addView(linePlus)
        panel.addView(lineRow)

        val colorRow = LinearLayout(app).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, dp(app, 7f), 0, 0)
        }
        val colorTitle = TextView(app).apply {
            text = "字色"
            textSize = 12f
            setTextColor(Color.parseColor("#D8FFFFFF"))
        }
        colorRow.addView(colorTitle, LinearLayout.LayoutParams(dp(app, 42f), LinearLayout.LayoutParams.WRAP_CONTENT))
        for (color in TEXT_COLORS) {
            val swatch = View(app).apply {
                isClickable = true
                setOnClickListener { setTextColorSetting(color) }
            }
            val slp = LinearLayout.LayoutParams(dp(app, 24f), dp(app, 24f))
            slp.marginEnd = dp(app, 7f)
            colorRow.addView(swatch, slp)
            colorSwatches.add(color to swatch)
        }
        panel.addView(colorRow)

        val opacityRow = LinearLayout(app).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, dp(app, 5f), 0, 0)
        }
        val opacityTitle = TextView(app).apply {
            text = "透明"
            textSize = 12f
            setTextColor(Color.parseColor("#D8FFFFFF"))
        }
        opacityRow.addView(opacityTitle, LinearLayout.LayoutParams(dp(app, 42f), LinearLayout.LayoutParams.WRAP_CONTENT))
        opacitySeek = SeekBar(app).apply {
            max = 100
            progress = fontAlphaPercent
            splitTrack = false
            progressTintList = ColorStateList.valueOf(Color.parseColor("#4D8DFF"))
            progressBackgroundTintList = ColorStateList.valueOf(Color.parseColor("#44FFFFFF"))
            setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
                override fun onProgressChanged(seekBar: SeekBar?, progress: Int, fromUser: Boolean) {
                    if (!fromUser) return
                    fontAlphaPercent = progress.coerceIn(0, 100)
                    val appCtx = appContext ?: return
                    saveStylePrefs(appCtx)
                    applyCurrentStyleToAll()
                }

                override fun onStartTrackingTouch(seekBar: SeekBar?) {
                }

                override fun onStopTrackingTouch(seekBar: SeekBar?) {
                }
            })
        }
        opacityRow.addView(opacitySeek, LinearLayout.LayoutParams(0, dp(app, 32f), 1f))
        opacityLabel = TextView(app).apply {
            text = "$fontAlphaPercent%"
            textSize = 12f
            gravity = Gravity.CENTER
            setTextColor(Color.WHITE)
        }
        opacityRow.addView(opacityLabel, LinearLayout.LayoutParams(dp(app, 44f), LinearLayout.LayoutParams.WRAP_CONTENT))
        panel.addView(opacityRow)

        val weightRow = LinearLayout(app).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, dp(app, 7f), 0, 0)
        }
        val weightTitle = TextView(app).apply {
            text = "粗细"
            textSize = 12f
            setTextColor(Color.parseColor("#D8FFFFFF"))
        }
        weightRow.addView(weightTitle, LinearLayout.LayoutParams(dp(app, 42f), LinearLayout.LayoutParams.WRAP_CONTENT))
        weightNormalBtn = makeSmallChip(app, "常规") { setBoldSetting(false) }
        weightBoldBtn = makeSmallChip(app, "加粗") { setBoldSetting(true) }
        weightRow.addView(weightNormalBtn)
        weightRow.addView(weightBoldBtn)
        val spacer = View(app)
        weightRow.addView(spacer, LinearLayout.LayoutParams(0, 1, 1f))
        val reset = makeSmallChip(app, "恢复默认") { resetStyle() }
        weightRow.addView(reset)
        panel.addView(weightRow)
        updateSettingsControls()
        return panel
    }

    private fun updateSettingsControls() {
        val app = appContext ?: return
        fontSizeLabel?.text = fontSize.toInt().toString()
        lineHeightLabel?.text = String.format(java.util.Locale.US, "%.1f", lineHeight)
        opacityLabel?.text = "$fontAlphaPercent%"
        if (opacitySeek?.progress != fontAlphaPercent) opacitySeek?.progress = fontAlphaPercent
        styleChip(weightNormalBtn ?: return, !bold)
        styleChip(weightBoldBtn ?: return, bold)
        for ((color, swatch) in colorSwatches) {
            val selected = color == textColor
            swatch.background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(color)
                setStroke(
                    dp(app, if (selected) 3f else 1f),
                    if (selected) Color.parseColor("#4D8DFF") else Color.parseColor("#88FFFFFF"),
                )
            }
        }
    }

    private fun applyCurrentStyleToAll() {
        for (tv in chapterViews) applyTextStyle(tv)
        updateSettingsControls()
    }

    private fun adjustFontSize(delta: Float) {
        val app = appContext ?: return
        fontSize = (fontSize + delta).coerceIn(12f, 36f)
        saveStylePrefs(app)
        applyCurrentStyleToAll()
    }

    private fun adjustLineHeight(delta: Float) {
        val app = appContext ?: return
        lineHeight = ((lineHeight + delta).coerceIn(1.0f, 2.4f) * 10f).toInt() / 10f
        saveStylePrefs(app)
        applyCurrentStyleToAll()
    }

    private fun setTextColorSetting(color: Int) {
        val app = appContext ?: return
        textColor = color
        saveStylePrefs(app)
        applyCurrentStyleToAll()
    }

    private fun setBoldSetting(value: Boolean) {
        val app = appContext ?: return
        bold = value
        saveStylePrefs(app)
        applyCurrentStyleToAll()
    }

    private fun resetStyle() {
        val app = appContext ?: return
        fontSize = readerDefaultFontSize.coerceIn(12f, 36f)
        lineHeight = readerDefaultLineHeight.coerceIn(1.0f, 2.4f)
        textColor = Color.WHITE
        fontAlphaPercent = 100
        bold = readerDefaultBold
        saveStylePrefs(app)
        applyCurrentStyleToAll()
    }

    private fun showWindow(app: Context, startFixed: Boolean) {
        try {
            showWindowInternal(app, startFixed)
        } catch (t: Throwable) {
            running = false
            fixed = false
            hidden = false
            removeAllWindows()
            try {
                Toast.makeText(
                    app,
                    "桌面悬浮窗创建失败：${t.message ?: t.javaClass.simpleName}",
                    Toast.LENGTH_LONG,
                ).show()
            } catch (_: Throwable) {
            }
        }
    }

    private fun showWindowInternal(app: Context, startFixed: Boolean) {
        if (!running) return
        removeAllWindows()
        loadStylePrefs(app)
        val wm = app.getSystemService(Context.WINDOW_SERVICE) as WindowManager
        windowManager = wm
        refreshScreenMetrics(app, wm)
        val startupPrefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        customWidthPx = startupPrefs.getInt(KEY_OVERLAY_WIDTH, 0).coerceAtLeast(0)
        customTextHeightPx = startupPrefs.getInt(KEY_TEXT_HEIGHT, 0).coerceAtLeast(0)
        val width = effectiveWidth(app)

        // 外层 FrameLayout 用于把缩放手柄叠放在右下角；内层 LinearLayout 保持原有纵向布局。
        val windowRoot = FrameLayout(app).apply {
            setPadding(dp(app, 14f), dp(app, 10f), dp(app, 14f), dp(app, 10f))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#E61B1B1F"))
                cornerRadius = dp(app, 16f).toFloat()
            }
            elevation = dp(app, 8f).toFloat()
        }
        val root = LinearLayout(app).apply {
            orientation = LinearLayout.VERTICAL
        }
        columnRoot = root

        val header = LinearLayout(app).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = dp(app, 28f)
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
        val container = LinearLayout(app).apply {
            orientation = LinearLayout.VERTICAL
        }
        scroller.addView(container, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT))
        scrollView = scroller
        contentContainer = container
        scroller.setOnScrollChangeListener { _, _, _, _, _ ->
            if (!hidden) {
                try {
                    maybeLoadMore()
                } catch (_: Throwable) {
                }
            }
        }
        // 固定时双指按住正文区域 1 秒隐藏悬浮窗；不消费事件，单指滑动仍由 ScrollView 处理。
        attachTwoFingerLongPress(scroller) {
            if (fixed && !hidden) {
                cancelTwoFingerPress()
                hideFixedToHidden()
            }
        }

        val info = TextView(app).apply {
            textSize = 10f
            setTextColor(Color.parseColor("#A8FFFFFF"))
            maxLines = 2
            setPadding(0, dp(app, 4f), 0, dp(app, 4f))
            text = "按住标题拖动位置 · 拖动右下角 ◢ 调整正文区域大小 · 固定后滑动阅读 · 双指长按1秒隐藏"
        }
        infoView = info

        val hint = TextView(app).apply {
            text = "正在加载后续章节…"
            textSize = 11f
            gravity = Gravity.CENTER
            setTextColor(Color.parseColor("#B8FFFFFF"))
            setPadding(0, dp(app, 3f), 0, dp(app, 3f))
            visibility = View.GONE
        }
        loadMoreHint = hint

        val panel = buildSettingsPanel(app)
        settingsPanel = panel
        val panelScroll = ScrollView(app).apply {
            isVerticalScrollBarEnabled = true
            overScrollMode = View.OVER_SCROLL_IF_CONTENT_SCROLLS
            visibility = View.GONE
            addView(
                panel,
                FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT,
                    FrameLayout.LayoutParams.WRAP_CONTENT,
                ),
            )
        }
        settingsScroll = panelScroll

        val controls = LinearLayout(app).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
        }
        // 按钮使用固定宽度，拖动改变悬浮窗大小时按钮尺寸保持不变。
        val settingsBtn = makeActionButton(
            app, "设置", Color.WHITE, Color.parseColor("#33FFFFFF"),
        ) {
            if (fixed || hidden) return@makeActionButton
            settingsVisible = !settingsVisible
            refreshScreenMetrics(app, wm)
            applyLayoutSizing(app)
            settingsButton?.text = if (settingsVisible) "收起" else "设置"
            windowRoot.requestLayout()
            windowRoot.post { clampWindowToBounds(app) }
        }
        settingsButton = settingsBtn
        val fixBtn = makeActionButton(
            app, "固定位置", Color.parseColor("#FF1B6EFF"), Color.parseColor("#CCFFFFFF"),
        ) {
            if (!fixed && !hidden) {
                savedScrollY = scrollView?.scrollY ?: 0
                setFixedMode(true)
                windowParams?.let { prefsSavePosition(app, it.x, it.y) }
                Toast.makeText(app, "已固定：上下滑动正文阅读，双指长按悬浮窗 1 秒隐藏", Toast.LENGTH_SHORT).show()
            }
        }
        val closeBtn = makeActionButton(
            app, "退出", Color.parseColor("#FFFF6B6B"), Color.parseColor("#33FFFFFF"),
        ) { stop() }
        val btnWidthPx = dp(app, 76f)
        controls.addView(settingsBtn, LinearLayout.LayoutParams(btnWidthPx, LinearLayout.LayoutParams.WRAP_CONTENT).also {
            it.setMargins(dp(app, 3f), dp(app, 8f), dp(app, 3f), 0)
        })
        controls.addView(fixBtn, LinearLayout.LayoutParams(btnWidthPx, LinearLayout.LayoutParams.WRAP_CONTENT).also {
            it.setMargins(dp(app, 3f), dp(app, 8f), dp(app, 3f), 0)
        })
        controls.addView(closeBtn, LinearLayout.LayoutParams(btnWidthPx, LinearLayout.LayoutParams.WRAP_CONTENT).also {
            it.setMargins(dp(app, 3f), dp(app, 8f), dp(app, 3f), 0)
        })
        controlsView = controls

        root.addView(header, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
        root.addView(scroller, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, maxTextHeight(app)))
        root.addView(hint, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
        root.addView(info, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
        root.addView(panelScroll, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
        root.addView(controls, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
        windowRoot.addView(
            root,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
            ),
        )
        val handle = buildResizeHandle(app)
        resizeHandle = handle
        windowRoot.addView(
            handle,
            FrameLayout.LayoutParams(dp(app, 30f), dp(app, 30f), Gravity.END or Gravity.BOTTOM),
        )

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
        params.x = if (savedX != Int.MIN_VALUE && savedX in 0..max(0, screenWidth - width)) {
            savedX
        } else {
            (screenWidth - width) / 2
        }
        params.y = if (savedY != Int.MIN_VALUE && savedY in 0..max(0, screenHeight - dp(app, 80f))) {
            savedY
        } else {
            (screenHeight * 0.18f).toInt()
        }
        windowParams = params

        val dragListener = View.OnTouchListener { _, event ->
            if (fixed) return@OnTouchListener false
            val p = windowParams ?: return@OnTouchListener false
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    // 每次开始拖动时重新读取当前屏幕方向与尺寸，横屏也能在整个屏幕内自由拖动。
                    refreshScreenMetrics(app, wm)
                    dragStartX = event.rawX
                    dragStartY = event.rawY
                    dragOriginX = p.x
                    dragOriginY = p.y
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    refreshScreenMetrics(app, wm)
                    val dx = (event.rawX - dragStartX).toInt()
                    val dy = (event.rawY - dragStartY).toInt()
                    val winW = p.width.takeIf { it > 0 } ?: width
                    p.x = (dragOriginX + dx).coerceIn(0, max(0, screenWidth - winW))
                    val maxY = max(0, screenHeight - (windowRoot.height.takeIf { it > 0 } ?: dp(app, 160f)))
                    p.y = (dragOriginY + dy).coerceIn(0, maxY)
                    try {
                        wm.updateViewLayout(windowRoot, p)
                    } catch (_: Throwable) {
                    }
                    true
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    prefsSavePosition(app, p.x, p.y)
                    true
                }
                else -> false
            }
        }
        header.setOnTouchListener(dragListener)

        rootView = windowRoot
        try {
            wm.addView(windowRoot, params)
        } catch (t: Throwable) {
            running = false
            fixed = false
            hidden = false
            rootView = null
            Toast.makeText(app, "悬浮窗创建失败：${t.message ?: "未知错误"}", Toast.LENGTH_LONG).show()
            return
        }
        val callbacks = object : ComponentCallbacks {
            override fun onConfigurationChanged(newConfig: Configuration) {
                mainHandler.post { relayoutForRotation() }
            }

            override fun onLowMemory() {
            }
        }
        configCallbacks = callbacks
        try {
            app.registerComponentCallbacks(callbacks)
        } catch (_: Throwable) {
        }
        appendNextChapters(4)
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
        scroller.post {
            try {
                maybeLoadMore()
            } catch (_: Throwable) {
            }
            if (savedScrollY > 0) scroller.scrollTo(0, savedScrollY)
        }
    }

    private fun setFixedMode(toFixed: Boolean) {
        val app = appContext ?: return
        cancelTwoFingerPress()
        fixed = toFixed
        hidden = false
        settingsVisible = false
        applyModeVisual(app)
    }

    private fun relayoutForRotation() {
        if (!running) return
        val app = appContext ?: return
        val wm = windowManager ?: return
        val root = rootView ?: return
        val params = windowParams ?: return
        refreshScreenMetrics(app, wm)
        val newWidth = effectiveWidth(app)
        params.width = newWidth
        applyLayoutSizing(app)
        val rootH = root.height.takeIf { it > 0 } ?: dp(app, 220f)
        params.x = params.x.coerceIn(0, max(0, screenWidth - newWidth))
        params.y = params.y.coerceIn(0, max(0, screenHeight - rootH))
        try {
            wm.updateViewLayout(root, params)
        } catch (_: Throwable) {
        }
        cancelTwoFingerPress()
        for (tv in chapterViews) {
            tv.requestLayout()
            tv.invalidate()
        }
        root.requestLayout()
        root.post { clampWindowToBounds(app) }
    }

    private fun applyModeVisual(app: Context) {
        val wm = windowManager ?: return
        val root = rootView ?: return
        val params = windowParams ?: return

        if (fixed) {
            // 固定后：除正文和锁定按钮外全部透明不可见，并允许手指滑动正文。
            root.elevation = 0f
            root.background = null
            // 保留与固定前相同的内边距，确保正文显示区域的宽度也一致。
            root.setPadding(dp(app, 14f), dp(app, 10f), dp(app, 14f), dp(app, 10f))
            columnRoot?.setPadding(0, 0, 0, 0)
            headerView?.visibility = View.VISIBLE
            (headerView as? LinearLayout)?.gravity = Gravity.END or Gravity.CENTER_VERTICAL
            titleView?.visibility = View.GONE
            lockBtn?.visibility = View.VISIBLE
            infoView?.visibility = View.GONE
            settingsScroll?.visibility = View.GONE
            settingsButton?.text = "设置"
            controlsView?.visibility = View.GONE
            resizeHandle?.visibility = View.GONE
            params.flags = params.flags and WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE.inv()
            params.flags = params.flags or WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
        } else {
            root.background = GradientDrawable().apply {
                setColor(Color.parseColor("#E61B1B1F"))
                cornerRadius = dp(app, 16f).toFloat()
            }
            root.elevation = dp(app, 8f).toFloat()
            root.setPadding(dp(app, 14f), dp(app, 10f), dp(app, 14f), dp(app, 10f))
            // 底部留出缩放手柄的位置，避免手柄压住「退出」等按钮。
            columnRoot?.setPadding(0, 0, 0, dp(app, 30f))
            headerView?.visibility = View.VISIBLE
            (headerView as? LinearLayout)?.gravity = Gravity.START or Gravity.CENTER_VERTICAL
            titleView?.visibility = View.VISIBLE
            lockBtn?.visibility = View.GONE
            infoView?.visibility = View.VISIBLE
            settingsButton?.text = if (settingsVisible) "收起" else "设置"
            controlsView?.visibility = View.VISIBLE
            resizeHandle?.visibility = View.VISIBLE
            params.flags = params.flags and WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE.inv()
            params.flags = params.flags or WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
        }
        for (tv in chapterViews) applyTextShadow(tv)
        applyLayoutSizing(app)
        updateLoadMoreHint()
        root.requestLayout()
        try {
            wm.updateViewLayout(root, params)
        } catch (_: Throwable) {
        }
        root.post { clampWindowToBounds(app) }
    }

    private fun canPostNotifications(app: Context): Boolean {
        if (Build.VERSION.SDK_INT >= 33) {
            if (app.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                return false
            }
        }
        val nm = app.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return false
        return nm.areNotificationsEnabled()
    }

    private fun showHiddenNotification(app: Context): Boolean {
        try {
            val nm = app.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val channel = NotificationChannel(
                CHANNEL_ID,
                "桌面阅读悬浮窗",
                NotificationManager.IMPORTANCE_LOW,
            ).apply {
                description = "桌面模式隐藏后的恢复入口"
                setShowBadge(false)
            }
            nm.createNotificationChannel(channel)
            val piFlags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            val restoreIntent = Intent(app, NiuwaOverlayActionReceiver::class.java).setAction(ACTION_RESTORE)
            val stopIntent = Intent(app, NiuwaOverlayActionReceiver::class.java).setAction(ACTION_STOP)
            val restorePi = PendingIntent.getBroadcast(app, 101, restoreIntent, piFlags)
            val stopPi = PendingIntent.getBroadcast(app, 102, stopIntent, piFlags)
            val actionIcon = Icon.createWithResource(app, android.R.drawable.ic_menu_view)
            val builder = Notification.Builder(app, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.ic_menu_view)
                .setContentTitle("桌面阅读已隐藏")
                .setContentText("悬浮窗已透明且不拦截触摸，点击「恢复悬浮窗」继续阅读")
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setContentIntent(restorePi)
                .addAction(Notification.Action.Builder(actionIcon, "恢复悬浮窗", restorePi).build())
                .addAction(Notification.Action.Builder(actionIcon, "退出桌面模式", stopPi).build())
            nm.notify(NOTIFICATION_ID, builder.build())
            return true
        } catch (_: Throwable) {
            return false
        }
    }

    private fun cancelHiddenNotification(app: Context) {
        try {
            val nm = app.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.cancel(NOTIFICATION_ID)
        } catch (_: Throwable) {
        }
    }

    private fun hideFixedToHidden() {
        if (!fixed || hidden || !running) return
        val app = appContext ?: return
        val wm = windowManager ?: return
        val root = rootView ?: return
        val params = windowParams ?: return
        if (!canPostNotifications(app)) {
            Toast.makeText(app, "请先允许牛蛙小说发送通知，隐藏后才能从通知栏恢复悬浮窗", Toast.LENGTH_LONG).show()
            return
        }
        if (!showHiddenNotification(app)) {
            Toast.makeText(app, "无法创建恢复通知，已取消隐藏；请检查通知权限后重试", Toast.LENGTH_LONG).show()
            return
        }
        savedScrollY = scrollView?.scrollY ?: savedScrollY
        cancelTwoFingerPress()
        prefsSavePosition(app, params.x, params.y)
        hidden = true
        root.alpha = 0f
        // 隐藏后悬浮窗完全透明且不接收触摸，触摸事件直接穿透给桌面和其他应用；
        // 窗口保留在应用进程内以保存全书阅读位置，通过通知栏按钮恢复。
        params.flags = params.flags or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
        params.flags = params.flags or WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
        try {
            wm.updateViewLayout(root, params)
        } catch (_: Throwable) {
        }
        Toast.makeText(app, "已隐藏悬浮窗，可从通知栏点「恢复悬浮窗」恢复", Toast.LENGTH_SHORT).show()
    }

    fun restoreFromHidden(context: Context) {
        val app = context.applicationContext
        if (!running) {
            cancelHiddenNotification(app)
            return
        }
        mainHandler.post {
            if (!running || !hidden) {
                cancelHiddenNotification(app)
                return@post
            }
            val root = rootView
            val wm = windowManager
            val params = windowParams
            if (root == null || wm == null || params == null) return@post
            hidden = false
            root.alpha = 1f
            params.flags = params.flags and WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE.inv()
            params.flags = params.flags or WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
            applyModeVisual(app)
            scrollView?.post { scrollView?.scrollTo(0, savedScrollY) }
            cancelHiddenNotification(app)
            Toast.makeText(app, "已恢复固定悬浮窗", Toast.LENGTH_SHORT).show()
        }
    }
}

class NiuwaOverlayActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        when (intent?.action) {
            DesktopOverlayManager.ACTION_RESTORE -> DesktopOverlayManager.restoreFromHidden(context)
            DesktopOverlayManager.ACTION_STOP -> DesktopOverlayManager.stopFromReceiver(context)
        }
    }
}

class NovelOverlayBridge(context: Context) {
    private val appContext: Context = context.applicationContext
    private val hostContext: Context? = context
    private val bridgeHandler = Handler(Looper.getMainLooper())

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT < 33) return
        try {
            if (appContext.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                val activity = hostContext as? Activity ?: return
                bridgeHandler.post {
                    try {
                        activity.requestPermissions(
                            arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                            9102,
                        )
                    } catch (_: Throwable) {
                    }
                }
            }
        } catch (_: Throwable) {
        }
    }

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
    fun start(payload: String): String {
        requestNotificationPermissionIfNeeded()
        return DesktopOverlayManager.start(appContext, payload)
    }

    @JavascriptInterface
    fun stop() {
        DesktopOverlayManager.stop()
    }

    @JavascriptInterface
    fun isRunning(): Boolean = DesktopOverlayManager.isRunning()

    @JavascriptInterface
    fun isFixed(): Boolean = DesktopOverlayManager.isFixed()

    @JavascriptInterface
    fun needsMoreChapters(): Boolean = DesktopOverlayManager.needsMoreChapters()

    @JavascriptInterface
    fun appendChapters(payload: String): Boolean = DesktopOverlayManager.appendChapters(payload)
}

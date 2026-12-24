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
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.LayerDrawable
import android.graphics.drawable.Icon
import android.graphics.drawable.StateListDrawable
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
    private const val KEY_AUTO_SCROLL_SPEED = "auto_scroll_speed"
    private const val KEY_POS_REL_X = "pos_rel_x"
    private const val KEY_POS_REL_Y = "pos_rel_y"
    private const val TWO_FINGER_PRESS_MS = 1000L
    private const val AUTO_SCROLL_FRAME_MS = 16L
    private const val AUTO_SCROLL_FRAME_SEC = 0.016f
    private const val DOUBLE_TAP_TIMEOUT_MS = 320L
    private const val CHANNEL_ID = "niuwa_desktop_overlay"
    private const val NOTIFICATION_ID = 8848
    const val ACTION_RESTORE = "com.bilingify.readest.NIUWA_RESTORE_OVERLAY"
    const val ACTION_STOP = "com.bilingify.readest.NIUWA_STOP_OVERLAY"

    private val mainHandler = Handler(Looper.getMainLooper())
    // 视觉规范：Desktop Glass（深色钢蓝玻璃）。玻璃只做表层，正文整卡保留足够遮色，
    // 保证在任意游戏画面上文字对比度仍高于 WCAG 2.2 的 4.5:1：主文本约 14:1，次级文本约 9:1，
    // 强调按钮为浅青底 + 深墨字（约 11:1）。渐变的白色微光只叠在玻璃面上缘，不给文字降透明度。
    private val COLOR_SURFACE_TOP = 0xEE12293D.toInt()
    private val COLOR_SURFACE_BOTTOM = 0xF20A1926.toInt()
    private val COLOR_SURFACE_STROKE = 0x33D9EFFF
    private val COLOR_SHEEN = 0x1FFFFFFF
    private val COLOR_LABEL = 0xFFF3F8FE.toInt()
    private val COLOR_LABEL_2 = 0xFFCFDEEB.toInt()
    private val COLOR_FILL = 0x1FFFFFFF
    private val COLOR_FILL_STRONG = 0x33FFFFFF
    private val COLOR_ACCENT = 0xFFA0E4EE.toInt()
    private val COLOR_ACCENT_TEXT = 0xFFA0E4EE.toInt()
    private val COLOR_ACCENT_FILL = 0xFFA4E6ED.toInt()
    private val COLOR_ACCENT_FILL_PRESSED = 0xFF8AD6E0.toInt()
    private val COLOR_ON_ACCENT = 0xFF10313F.toInt()
    private val COLOR_DANGER = 0xFFFF9A9A.toInt()
    private val COLOR_DANGER_FILL = 0x1FFF8E8E
    private val COLOR_SEPARATOR = 0x1FD9EFFF
    private val COLOR_PLATE = 0xF0172B3D.toInt()
    private val RADIUS_CARD = 22f
    private val RADIUS_PLATE = 16f
    private val RADIUS_PILL = 999f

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
    private var grabberView: View? = null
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
    private var autoScrollSpeed = 4
    private var autoScrollOn = false
    private var autoScrollAccum = 0f
    private var autoScrollRunnable: Runnable? = null
    private var autoSeek: SeekBar? = null
    private var autoSpeedLabel: TextView? = null
    private var twoFingerRunnable: Runnable? = null
    private var twoFingerActive = false
    // 悬浮窗位置以「可移动范围内的比例」记录，横竖屏来回切换不会累积漂移。
    private var posRelX = -1f
    private var posRelY = -1f
    private var downX = 0f
    private var downY = 0f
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

    /** 玻璃面：上缘略亮、下缘更沉的竖向渐变，外描 1dp 冷白边，再叠一层顶部微光。 */
    private fun cardBackground(app: Context): Drawable {
        val radius = dp(app, RADIUS_CARD).toFloat()
        val surface = GradientDrawable(
            GradientDrawable.Orientation.TOP_BOTTOM,
            intArrayOf(COLOR_SURFACE_TOP, COLOR_SURFACE_BOTTOM),
        ).apply {
            cornerRadius = radius
            setStroke(dp(app, 1f), COLOR_SURFACE_STROKE)
        }
        val sheen = GradientDrawable(
            GradientDrawable.Orientation.TOP_BOTTOM,
            intArrayOf(COLOR_SHEEN, 0x00FFFFFF),
        ).apply {
            cornerRadius = radius
        }
        return LayerDrawable(arrayOf(surface, sheen)).apply {
            setLayerInset(1, dp(app, 1f), dp(app, 1f), dp(app, 1f), dp(app, 1f))
        }
    }

    private fun roundedBackground(
        app: Context,
        fill: Int,
        pressed: Int,
        radiusDp: Float,
        strokeColor: Int = 0,
    ): StateListDrawable {
        val normal = GradientDrawable().apply {
            setColor(fill)
            cornerRadius = dp(app, radiusDp).toFloat()
            if (strokeColor != 0) setStroke(dp(app, 1f), strokeColor)
        }
        val down = GradientDrawable().apply {
            setColor(pressed)
            cornerRadius = dp(app, radiusDp).toFloat()
            if (strokeColor != 0) setStroke(dp(app, 1f), strokeColor)
        }
        return StateListDrawable().apply {
            addState(intArrayOf(android.R.attr.state_pressed), down)
            addState(intArrayOf(), normal)
        }
    }

    /** 按下缩到 0.976 再回弹，只表意不推迟点击（触摸事件照常向下传递）。 */
    private fun attachPressFeedback(view: View) {
        view.setOnTouchListener { v, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN ->
                    v.animate().scaleX(0.976f).scaleY(0.976f).setDuration(120L).start()
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL ->
                    v.animate().scaleX(1f).scaleY(1f).setDuration(180L).start()
            }
            false
        }
    }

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

    /** 记录当前位置占「可移动范围」的比例：屏幕或窗口尺寸变化后据此还原，不会漂移。 */
    private fun captureRelPosition(x: Int, y: Int) {
        val root = rootView
        val winW = windowParams?.width?.takeIf { it > 0 } ?: root?.width ?: 0
        val winH = root?.height?.takeIf { it > 0 } ?: 0
        val spanX = max(0, screenWidth - winW)
        val spanY = max(0, screenHeight - winH)
        posRelX = if (spanX > 0) (x.toFloat() / spanX).coerceIn(0f, 1f) else 0f
        posRelY = if (spanY > 0) (y.toFloat() / spanY).coerceIn(0f, 1f) else 0f
    }

    /** 按记录的比例把窗口放回原位；横竖屏切换只换屏幕尺寸，不改变悬浮窗相对位置。 */
    private fun applyRelPosition(app: Context) {
        val wm = windowManager ?: return
        val root = rootView ?: return
        val p = windowParams ?: return
        if (posRelX < 0f || posRelY < 0f) return
        val winW = p.width.takeIf { it > 0 } ?: root.width
        val winH = root.height.takeIf { it > 0 } ?: return
        if (winW <= 0 || winH <= 0) return
        val spanX = max(0, screenWidth - winW)
        val spanY = max(0, screenHeight - winH)
        p.x = (posRelX * spanX).toInt().coerceIn(0, spanX)
        p.y = (posRelY * spanY).toInt().coerceIn(0, spanY)
        try {
            wm.updateViewLayout(root, p)
        } catch (_: Throwable) {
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
        stopAutoScroll(false)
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
        grabberView = null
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
        pressedColor: Int,
        strokeColor: Int = COLOR_SURFACE_STROKE,
        onClick: () -> Unit,
    ): TextView {
        return TextView(context).apply {
            text = label
            textSize = 13.5f
            letterSpacing = 0.02f
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
            gravity = Gravity.CENTER
            setTextColor(textColor)
            setPadding(dp(context, 8f), 0, dp(context, 8f), 0)
            maxLines = 1
            includeFontPadding = false
            isClickable = true
            isFocusable = true
            background = roundedBackground(context, bgColor, pressedColor, RADIUS_PILL, strokeColor)
            setOnClickListener { onClick() }
            attachPressFeedback(this)
        }
    }

    private fun makeSmallChip(context: Context, label: String, onClick: () -> Unit): TextView {
        return TextView(context).apply {
            text = label
            textSize = 13f
            gravity = Gravity.CENTER
            setPadding(dp(context, 12f), 0, dp(context, 12f), 0)
            minWidth = dp(context, 48f)
            minHeight = dp(context, 30f)
            includeFontPadding = false
            maxLines = 1
            isClickable = true
            isFocusable = true
            setOnClickListener { onClick() }
            attachPressFeedback(this)
            styleChip(this, false)
        }
    }

    private fun styleChip(view: TextView, selected: Boolean) {
        val context = view.context
        val normal = GradientDrawable().apply {
            setColor(if (selected) 0x33A4E6ED else COLOR_FILL)
            cornerRadius = dp(context, RADIUS_PILL).toFloat()
            setStroke(dp(context, 1f), if (selected) 0x99A4E6ED.toInt() else 0x1FD9EFFF)
        }
        val pressed = GradientDrawable().apply {
            setColor(if (selected) 0x4DA4E6ED else COLOR_FILL_STRONG)
            cornerRadius = dp(context, RADIUS_PILL).toFloat()
            setStroke(dp(context, 1f), if (selected) 0xCCA4E6ED.toInt() else COLOR_SURFACE_STROKE)
        }
        view.background = StateListDrawable().apply {
            addState(intArrayOf(android.R.attr.state_pressed), pressed)
            addState(intArrayOf(), normal)
        }
        // 选中态文字用浅青强调色，叠在 20% 青色填充上仍有 8:1 以上。
        view.setTextColor(if (selected) COLOR_ACCENT_TEXT else COLOR_LABEL)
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
    // ---------- 自动阅读（固定态双击正文开关） ----------

    /** 1~10 级映射到约 10~226 px/秒，1 级约十几秒才走一行。 */
    private fun autoScrollPxPerSecond(): Float = 10f + (autoScrollSpeed.coerceIn(1, 10) - 1) * 24f

    private fun autoScrollSpeedName(): String = when (autoScrollSpeed) {
        in 1..3 -> "慢"
        in 4..7 -> "适中"
        else -> "快"
    }

    private fun toggleAutoScroll() {
        if (autoScrollOn) stopAutoScroll(true) else startAutoScroll()
    }

    private fun startAutoScroll() {
        val app = appContext ?: return
        if (!running || !fixed || hidden || autoScrollOn) return
        autoScrollOn = true
        autoScrollAccum = 0f
        val runnable = object : Runnable {
            override fun run() {
                if (!autoScrollOn) return
                if (!running || !fixed || hidden) {
                    stopAutoScroll(false)
                    return
                }
                val scroller = scrollView
                if (scroller == null) {
                    stopAutoScroll(false)
                    return
                }
                // 每帧累加不足 1px 的部分，保证慢速时也是匀速平移而不是一跳一跳。
                autoScrollAccum += autoScrollPxPerSecond() * AUTO_SCROLL_FRAME_SEC
                val step = autoScrollAccum.toInt()
                if (step > 0) {
                    autoScrollAccum -= step
                    scroller.scrollBy(0, step)
                }
                if (scroller.canScrollVertically(1)) {
                    mainHandler.postDelayed(this, AUTO_SCROLL_FRAME_MS)
                } else {
                    // 到底：先补下一批章节；补不到且整本已结束才算读完。
                    try {
                        maybeLoadMore()
                    } catch (_: Throwable) {
                    }
                    if (streamDone && loadedChapters >= chapters.size) {
                        stopAutoScroll(true)
                    } else {
                        mainHandler.postDelayed(this, 900L)
                    }
                }
            }
        }
        autoScrollRunnable = runnable
        mainHandler.post(runnable)
        try {
            Toast.makeText(app, "自动阅读已开启（${autoScrollSpeedName()} · 单指双击正文停止）", Toast.LENGTH_SHORT).show()
        } catch (_: Throwable) {
        }
    }

    private fun stopAutoScroll(notify: Boolean) {
        val wasOn = autoScrollOn
        autoScrollOn = false
        autoScrollAccum = 0f
        autoScrollRunnable?.let { mainHandler.removeCallbacks(it) }
        autoScrollRunnable = null
        if (notify && wasOn) {
            appContext?.let {
                try {
                    Toast.makeText(it, "自动阅读已停止", Toast.LENGTH_SHORT).show()
                } catch (_: Throwable) {
                }
            }
        }
    }

    private fun attachTwoFingerLongPress(view: View, action: () -> Unit) {
        val slop = ViewConfiguration.get(view.context).scaledTouchSlop
        val doubleTapSlop = slop * 2.2f
        var lastTapAt = 0L
        var lastTapX = 0f
        var lastTapY = 0f
        // 只有「单根手指」的双击才算：本次手势一旦出现第二根手指，整段手势都不参与双击判定。
        var gestureMultiTouch = false
        view.setOnTouchListener { _, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    cancelTwoFingerPress()
                    downX = event.x
                    downY = event.y
                    gestureMultiTouch = false
                }
                MotionEvent.ACTION_POINTER_DOWN -> {
                    gestureMultiTouch = true
                    lastTapAt = 0L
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
                MotionEvent.ACTION_UP -> {
                    cancelTwoFingerPress()
                    // 固定态下双击正文：开/关自动阅读。要求这一下基本没有位移，避免和滑动翻页冲突。
                    if (fixed && !hidden && running && event.pointerCount <= 1 && !gestureMultiTouch) {
                        val moved = abs(event.x - downX) > slop || abs(event.y - downY) > slop
                        if (!moved) {
                            val now = android.os.SystemClock.uptimeMillis()
                            val nearLastTap = abs(event.x - lastTapX) <= doubleTapSlop &&
                                abs(event.y - lastTapY) <= doubleTapSlop
                            if (lastTapAt > 0L && now - lastTapAt <= DOUBLE_TAP_TIMEOUT_MS && nearLastTap) {
                                lastTapAt = 0L
                                toggleAutoScroll()
                            } else {
                                lastTapAt = now
                                lastTapX = event.x
                                lastTapY = event.y
                            }
                        } else {
                            lastTapAt = 0L
                        }
                    }
                }
                MotionEvent.ACTION_CANCEL -> {
                    cancelTwoFingerPress()
                    lastTapAt = 0L
                }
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
        autoScrollSpeed = prefs.getInt(KEY_AUTO_SCROLL_SPEED, 4).coerceIn(1, 10)
    }

    private fun saveStylePrefs(app: Context) {
        app.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putFloat(KEY_FONT_SIZE, fontSize)
            .putFloat(KEY_LINE_HEIGHT, lineHeight)
            .putInt(KEY_TEXT_COLOR, textColor)
            .putInt(KEY_FONT_ALPHA, fontAlphaPercent)
            .putBoolean(KEY_BOLD, bold)
            .putInt(KEY_AUTO_SCROLL_SPEED, autoScrollSpeed)
            .apply()
    }

    private fun prefsSavePosition(app: Context, x: Int, y: Int) {
        val prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        prefs.edit().putInt(KEY_X, x).putInt(KEY_Y, y).apply()
        // 布局完成后再取窗口高度，比例才算得准。
        mainHandler.post {
            if (!running) return@post
            val p = windowParams ?: return@post
            captureRelPosition(p.x, p.y)
            prefs.edit().putFloat(KEY_POS_REL_X, posRelX).putFloat(KEY_POS_REL_Y, posRelY).apply()
        }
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
        view.setPadding(0, dp(app, 6f), 0, dp(app, 6f))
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
        // 手柄只描一条与卡片圆角同心的直角折线，不用实心三角，避免在深色卡片上显得像脏点。
        val handle = TextView(app).apply {
            text = "◢"
            textSize = 15f
            gravity = Gravity.BOTTOM or Gravity.END
            setTextColor(0x99F3F8FE.toInt())
            includeFontPadding = false
            setPadding(0, 0, dp(app, 6f), dp(app, 4f))
            contentDescription = "拖动调整正文显示区域大小"
            isClickable = true
            background = GradientDrawable().apply {
                setColor(0x1FF3F8FE)
                setStroke(dp(app, 1f), COLOR_SURFACE_STROKE)
                setCornerRadii(
                    floatArrayOf(
                        0f, 0f,
                        0f, 0f,
                        dp(app, RADIUS_CARD).toFloat(), dp(app, RADIUS_CARD).toFloat(),
                        0f, 0f,
                    ),
                )
            }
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
            setPadding(dp(app, 14f), dp(app, 12f), dp(app, 14f), dp(app, 14f))
            // 设置区是「弹层」，用比卡片更亮一档的玻璃面板 + 自身描边，保证控件与文字都有可读底。
            background = GradientDrawable(
                GradientDrawable.Orientation.TOP_BOTTOM,
                intArrayOf(COLOR_PLATE, 0xF00F2130.toInt()),
            ).apply {
                cornerRadius = dp(app, RADIUS_PLATE).toFloat()
                setStroke(dp(app, 1f), COLOR_SURFACE_STROKE)
            }
        }
        val panelTitle = TextView(app).apply {
            text = "显示设置"
            textSize = 10f
            letterSpacing = 0.12f
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
            setTextColor(COLOR_ACCENT_TEXT)
            setPadding(0, 0, 0, dp(app, 6f))
            includeFontPadding = false
        }
        panel.addView(panelTitle)
        val fontInfo = TextView(app).apply {
            text = displayFontName()
            textSize = 10.5f
            setTextColor(COLOR_LABEL_2)
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            setPadding(0, 0, 0, dp(app, 8f))
        }
        panel.addView(fontInfo)

        val sizeRow = settingRow(app, "字号")
        sizeRow.addView(makeSmallChip(app, "A−") { adjustFontSize(-1f) })
        fontSizeLabel = makeValueLabel(app).also { it.text = fontSize.toInt().toString() }
        sizeRow.addView(fontSizeLabel, LinearLayout.LayoutParams(dp(app, 40f), LinearLayout.LayoutParams.WRAP_CONTENT))
        sizeRow.addView(makeSmallChip(app, "A+") { adjustFontSize(1f) })
        panel.addView(sizeRow)

        val lineRow = settingRow(app, "行距")
        lineRow.addView(makeSmallChip(app, "紧") { adjustLineHeight(-0.1f) })
        lineHeightLabel = makeValueLabel(app).also {
            it.text = String.format(java.util.Locale.US, "%.1f", this@DesktopOverlayManager.lineHeight)
        }
        lineRow.addView(lineHeightLabel, LinearLayout.LayoutParams(dp(app, 40f), LinearLayout.LayoutParams.WRAP_CONTENT))
        lineRow.addView(makeSmallChip(app, "松") { adjustLineHeight(0.1f) })
        panel.addView(lineRow)

        val colorRow = settingRow(app, "字色")
        for (color in TEXT_COLORS) {
            // 色块本身是内容，不参与玻璃；用 1dp 描边让深色底上的黑色色块也可辨识。
            val swatch = View(app).apply {
                isClickable = true
                contentDescription = "字色"
                foreground = null
                setOnClickListener { setTextColorSetting(color) }
            }
            val slp = LinearLayout.LayoutParams(dp(app, 26f), dp(app, 26f))
            slp.marginEnd = dp(app, 8f)
            colorRow.addView(swatch, slp)
            colorSwatches.add(color to swatch)
        }
        panel.addView(colorRow)

        val opacityRow = settingRow(app, "透明")
        opacitySeek = SeekBar(app).apply {
            max = 100
            progress = fontAlphaPercent
            splitTrack = false
            progressTintList = ColorStateList.valueOf(COLOR_ACCENT)
            progressBackgroundTintList = ColorStateList.valueOf(0x38EBEBF5)
            thumbTintList = ColorStateList.valueOf(COLOR_LABEL)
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
        opacityRow.addView(opacitySeek, LinearLayout.LayoutParams(0, dp(app, 40f), 1f))
        opacityLabel = makeValueLabel(app).also { it.text = "$fontAlphaPercent%" }
        opacityRow.addView(opacityLabel, LinearLayout.LayoutParams(dp(app, 48f), LinearLayout.LayoutParams.WRAP_CONTENT))
        panel.addView(opacityRow)

        val weightRow = settingRow(app, "粗细")
        weightNormalBtn = makeSmallChip(app, "常规") { setBoldSetting(false) }
        weightBoldBtn = makeSmallChip(app, "加粗") { setBoldSetting(true) }
        weightRow.addView(weightNormalBtn)
        weightRow.addView(weightBoldBtn)
        weightRow.addView(View(app), LinearLayout.LayoutParams(0, 1, 1f))
        panel.addView(weightRow)

        val autoRow = settingRow(app, "自动阅读")
        autoSeek = SeekBar(app).apply {
            max = 9
            progress = autoScrollSpeed - 1
            splitTrack = false
            progressTintList = ColorStateList.valueOf(COLOR_ACCENT)
            progressBackgroundTintList = ColorStateList.valueOf(0x38EBEBF5)
            thumbTintList = ColorStateList.valueOf(COLOR_LABEL)
            contentDescription = "自动阅读速度"
            setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
                override fun onProgressChanged(seekBar: SeekBar?, progress: Int, fromUser: Boolean) {
                    if (!fromUser) return
                    val appCtx = appContext ?: return
                    autoScrollSpeed = (progress + 1).coerceIn(1, 10)
                    saveStylePrefs(appCtx)
                    autoSpeedLabel?.text = "$autoScrollSpeed 级"
                }

                override fun onStartTrackingTouch(seekBar: SeekBar?) {
                }

                override fun onStopTrackingTouch(seekBar: SeekBar?) {
                }
            })
        }
        autoRow.addView(autoSeek, LinearLayout.LayoutParams(0, dp(app, 40f), 1f))
        autoSpeedLabel = makeValueLabel(app).also { it.text = "$autoScrollSpeed 级" }
        autoRow.addView(autoSpeedLabel, LinearLayout.LayoutParams(dp(app, 48f), LinearLayout.LayoutParams.WRAP_CONTENT))
        panel.addView(autoRow)

        val resetRow = LinearLayout(app).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, dp(app, 8f), 0, 0)
        }
        resetRow.addView(View(app), LinearLayout.LayoutParams(0, 1, 1f))
        resetRow.addView(makeSmallChip(app, "恢复默认") { resetStyle() })
        panel.addView(resetRow)

        updateSettingsControls()
        return panel
    }

    /** 设置项的一行：左侧固定宽度的标题、右侧控件，行高与间距走同一套 4/8 栅格。 */
    private fun settingRow(app: Context, title: String): LinearLayout {
        val row = LinearLayout(app).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = dp(app, 40f)
            setPadding(0, dp(app, 2f), 0, dp(app, 2f))
        }
        val label = TextView(app).apply {
            text = title
            textSize = 12f
            setTextColor(COLOR_LABEL_2)
        }
        row.addView(label, LinearLayout.LayoutParams(dp(app, 54f), LinearLayout.LayoutParams.WRAP_CONTENT))
        return row
    }

    private fun makeValueLabel(app: Context): TextView = TextView(app).apply {
        textSize = 13f
        gravity = Gravity.CENTER
        setTextColor(COLOR_LABEL)
        includeFontPadding = false
    }

    private fun updateSettingsControls() {
        val app = appContext ?: return
        fontSizeLabel?.text = fontSize.toInt().toString()
        lineHeightLabel?.text = String.format(java.util.Locale.US, "%.1f", lineHeight)
        opacityLabel?.text = "$fontAlphaPercent%"
        if (opacitySeek?.progress != fontAlphaPercent) opacitySeek?.progress = fontAlphaPercent
        if (autoSeek?.progress != autoScrollSpeed - 1) autoSeek?.progress = autoScrollSpeed - 1
        autoSpeedLabel?.text = "$autoScrollSpeed 级"
        styleChip(weightNormalBtn ?: return, !bold)
        styleChip(weightBoldBtn ?: return, bold)
        for ((color, swatch) in colorSwatches) {
            val selected = color == textColor
            swatch.background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(color)
                setStroke(
                    dp(app, if (selected) 2.5f else 1f),
                    if (selected) COLOR_ACCENT else 0x59EBEBF5,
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
            setPadding(dp(app, 16f), dp(app, 10f), dp(app, 16f), dp(app, 16f))
            background = cardBackground(app)
            elevation = dp(app, 14f).toFloat()
        }
        val root = LinearLayout(app).apply {
            orientation = LinearLayout.VERTICAL
        }
        columnRoot = root

        // 顶部抓握条：提示整张卡片可拖动，尺寸与透明度都保持克制，不与正文抢注意力。
        val grabberRow = FrameLayout(app).apply {
            minimumHeight = dp(app, 14f)
        }
        val grabber = View(app).apply {
            background = GradientDrawable(
                GradientDrawable.Orientation.LEFT_RIGHT,
                intArrayOf(0x1FF3F8FE, 0x66F3F8FE, 0x1FF3F8FE),
            ).apply {
                cornerRadius = dp(app, RADIUS_PILL).toFloat()
            }
        }
        grabberRow.addView(
            grabber,
            FrameLayout.LayoutParams(dp(app, 40f), dp(app, 4f), Gravity.CENTER),
        )
        grabberView = grabberRow

        val header = LinearLayout(app).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = dp(app, 32f)
        }
        headerView = header
        val title = TextView(app).apply {
            this.text = "《$bookTitle》"
            textSize = 15.5f
            letterSpacing = 0.01f
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
            setTextColor(COLOR_LABEL)
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        titleView = title
        val lock = TextView(app).apply {
            text = "锁定"
            textSize = 12f
            gravity = Gravity.CENTER
            setTextColor(COLOR_LABEL)
            setPadding(dp(app, 14f), dp(app, 6f), dp(app, 14f), dp(app, 6f))
            minHeight = dp(app, 30f)
            includeFontPadding = false
            letterSpacing = 0.02f
            background = roundedBackground(app, COLOR_FILL, COLOR_FILL_STRONG, RADIUS_PILL, COLOR_SURFACE_STROKE)
            isClickable = true
            visibility = View.GONE
            setOnClickListener {
                if (fixed && !hidden) {
                    setFixedMode(false)
                    Toast.makeText(app, "已解锁，可拖动调整位置", Toast.LENGTH_SHORT).show()
                }
            }
            attachPressFeedback(this)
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
            textSize = 11f
            letterSpacing = 0.01f
            setTextColor(COLOR_LABEL_2)
            maxLines = 3
            setLineSpacing(dp(app, 3f).toFloat(), 1.15f)
            setPadding(0, dp(app, 8f), 0, dp(app, 8f))
            text = "拖动标题移动位置 · 拖动右下角调整正文大小\n固定后单指双击开/关自动阅读 · 双指长按 1 秒隐藏"
        }
        infoView = info

        val hint = TextView(app).apply {
            text = "正在加载后续章节…"
            textSize = 11f
            letterSpacing = 0.02f
            gravity = Gravity.CENTER
            setTextColor(COLOR_LABEL_2)
            setPadding(0, dp(app, 8f), 0, dp(app, 2f))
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

        // 按钮之上用 1dp 分隔线把「操作区」和「内容区」分开，符合设置卡片的分组习惯。
        val divider = View(app).apply {
            setBackgroundColor(COLOR_SEPARATOR)
        }
        val controls = LinearLayout(app).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
        }
        // 按钮使用固定宽度，拖动改变悬浮窗大小时按钮尺寸保持不变；只保留「固定位置」一个强调按钮。
        val settingsBtn = makeActionButton(
            app, "设置", COLOR_LABEL, COLOR_FILL, COLOR_FILL_STRONG,
            COLOR_SURFACE_STROKE,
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
            app, "固定位置", COLOR_ON_ACCENT, COLOR_ACCENT_FILL, COLOR_ACCENT_FILL_PRESSED,
            0x00000000,
        ) {
            if (!fixed && !hidden) {
                savedScrollY = scrollView?.scrollY ?: 0
                setFixedMode(true)
                windowParams?.let { prefsSavePosition(app, it.x, it.y) }
                Toast.makeText(app, "已固定：上下滑动阅读，单指双击正文开/关自动阅读，双指长按 1 秒隐藏", Toast.LENGTH_SHORT).show()
            }
        }
        val closeBtn = makeActionButton(
            app, "退出", COLOR_DANGER, COLOR_DANGER_FILL, 0x33FF8E8E,
            0x33FF9A9A,
        ) { stop() }
        val btnWidthPx = dp(app, 74f)
        val btnHeightPx = dp(app, 44f)
        controls.addView(settingsBtn, LinearLayout.LayoutParams(btnWidthPx, btnHeightPx).also {
            it.setMargins(dp(app, 4f), dp(app, 10f), dp(app, 4f), 0)
        })
        controls.addView(fixBtn, LinearLayout.LayoutParams(btnWidthPx, btnHeightPx).also {
            it.setMargins(dp(app, 4f), dp(app, 10f), dp(app, 4f), 0)
        })
        controls.addView(closeBtn, LinearLayout.LayoutParams(btnWidthPx, btnHeightPx).also {
            it.setMargins(dp(app, 4f), dp(app, 10f), dp(app, 4f), 0)
        })
        controlsView = controls

        root.addView(grabberRow, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
        root.addView(header, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
        root.addView(scroller, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, maxTextHeight(app)))
        root.addView(hint, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
        root.addView(info, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
        root.addView(panelScroll, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
        root.addView(divider, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(app, 1f)).also {
            it.topMargin = dp(app, 6f)
        })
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
        posRelX = prefs.getFloat(KEY_POS_REL_X, -1f)
        posRelY = prefs.getFloat(KEY_POS_REL_Y, -1f)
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
        // 首次布局完成后按比例落位；没有记录过比例时，把当前默认位置记成比例供后续旋转还原。
        windowRoot.post {
            if (!running) return@post
            if (posRelX >= 0f && posRelY >= 0f) {
                applyRelPosition(app)
            } else {
                windowParams?.let { captureRelPosition(it.x, it.y) }
            }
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
        // 离开固定态就停掉自动阅读，避免解锁后正文自己在动。
        stopAutoScroll(false)
        if (toFixed && !fixed) {
            // 固定前先收起设置面板，让记录下来的正文高度是「收起设置」时的真实高度。
            settingsVisible = false
            applyLayoutSizing(app)
        }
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
        // 横竖屏只换屏幕尺寸：位置按记录的比例还原，来回切换都停在原处，不会被裁到新屏幕边缘。
        val spanX = max(0, screenWidth - newWidth)
        val spanY = max(0, screenHeight - (root.height.takeIf { it > 0 } ?: dp(app, 220f)))
        params.x = if (posRelX >= 0f) (posRelX * spanX).toInt() else params.x
        params.y = if (posRelY >= 0f) (posRelY * spanY).toInt() else params.y
        params.x = params.x.coerceIn(0, spanX)
        params.y = params.y.coerceIn(0, spanY)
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
        // 重新布局后窗口高度可能变化，再按比例校正一次并写回比例，保证多次旋转也不漂移。
        root.post {
            applyRelPosition(app)
            windowParams?.let { captureRelPosition(it.x, it.y) }
        }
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
            root.setPadding(dp(app, 16f), dp(app, 8f), dp(app, 16f), dp(app, 8f))
            columnRoot?.setPadding(0, 0, 0, 0)
            grabberView?.visibility = View.GONE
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
            root.background = cardBackground(app)
            root.elevation = dp(app, 14f).toFloat()
            root.setPadding(dp(app, 16f), dp(app, 10f), dp(app, 16f), dp(app, 16f))
            // 底部留出缩放手柄的位置，避免手柄压住「退出」等按钮。
            columnRoot?.setPadding(0, 0, 0, dp(app, 30f))
            grabberView?.visibility = View.VISIBLE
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
        stopAutoScroll(false)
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

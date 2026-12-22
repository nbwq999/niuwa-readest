package com.bilingify.readest

import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge

class MainActivity : TauriActivity() {
  private var bridgeAttached = false
  private var tries = 0

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    attachNovelBridge()
  }

  override fun onResume() {
    super.onResume()
    attachNovelBridge()
  }

  private fun findWebView(): WebView? {
    val root = window?.decorView ?: return null
    val queue = ArrayDeque<View>()
    queue.add(root)
    while (queue.isNotEmpty()) {
      val v = queue.removeFirst()
      if (v is WebView) return v
      if (v is ViewGroup) {
        for (i in 0 until v.childCount) queue.add(v.getChildAt(i))
      }
    }
    return null
  }

  private fun attachNovelBridge() {
    if (bridgeAttached) return
    val wv = findWebView()
    if (wv == null) {
      if (tries++ < 100) {
        window?.decorView?.postDelayed({ attachNovelBridge() }, 50)
      }
      return
    }
    try {
      wv.addJavascriptInterface(NovelBridge(), "NovelBridge")
      bridgeAttached = true
    } catch (_: Throwable) {
    }
  }
}

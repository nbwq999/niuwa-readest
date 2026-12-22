package com.bilingify.readest

import android.util.Log
import android.webkit.JavascriptInterface
import com.doubao.gonovel.mobile.Mobile
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicLong

/**
 * 牛蛙小说：把 41 个 Go 书源接口（libgojni.so / com.doubao.gonovel.mobile.Mobile）
 * 暴露给 Readest 前端。JS 侧见 src/utils/novelBridge.ts。
 */
class NovelBridge {
    private val seq = AtomicLong(0)
    private val results = ConcurrentHashMap<String, String>()
    private val searchPool = Executors.newFixedThreadPool(32)
    private val ioPool = Executors.newFixedThreadPool(8)
    private val siteNames: Map<String, String> by lazy {
        val m = HashMap<String, String>()
        try {
            val arr = JSONArray(Mobile.sites())
            for (i in 0 until arr.length()) {
                val o = arr.optJSONObject(i) ?: continue
                m[o.optString("key")] = o.optString("name")
            }
        } catch (t: Throwable) {
            Log.e(TAG, "load sites failed", t)
        }
        m
    }

    private fun putResult(id: String, json: String) {
        results[id] = json
        if (results.size > 200) {
            val it = results.keys.iterator()
            while (it.hasNext() && results.size > 150) {
                it.next()
                it.remove()
            }
        }
    }

    @JavascriptInterface
    fun sites(): String {
        return try {
            Mobile.sites() ?: "[]"
        } catch (t: Throwable) {
            Log.e(TAG, "sites failed", t)
            "[]"
        }
    }

    /** 并发搜索多个书源，立即返回任务 id，结果用 poll/take 获取。 */
    @JavascriptInterface
    fun searchAll(keyword: String, keysJson: String, limit: Int, timeoutSec: Int): String {
        return try {
            val id = "s" + seq.incrementAndGet()
            val keys = JSONArray(keysJson)
            val lim = if (limit <= 0) 8 else limit
            val workers = Math.min(keys.length().coerceAtLeast(1), 32)
            val latch = java.util.concurrent.CountDownLatch(workers)
            val cursor = java.util.concurrent.atomic.AtomicInteger(0)
            for (w in 0 until workers) {
                searchPool.execute {
                    try {
                        while (true) {
                            val i = cursor.getAndIncrement()
                            if (i >= keys.length()) break
                            val key = keys.optString(i)
                            if (key.isEmpty()) continue
                            val name = siteNames[key] ?: key
                            val group = JSONObject()
                            group.put("key", key)
                            group.put("name", name)
                            try {
                                val js = Mobile.search(key, keyword, lim.toLong())
                                group.put("items", if (js.isNullOrBlank()) JSONArray() else JSONArray(js))
                            } catch (t: Throwable) {
                                Log.w(TAG, "search $key failed: $t")
                                group.put("items", JSONArray())
                            }
                            synchronized(results) {
                                val acc = if (results.containsKey("acc$id")) results["acc$id"]!! else "[]"
                                val arr = JSONArray(acc)
                                arr.put(group)
                                results["acc$id"] = arr.toString()
                            }
                        }
                    } catch (t: Throwable) {
                        Log.e(TAG, "search worker failed", t)
                    } finally {
                        latch.countDown()
                    }
                }
            }
            // 等待汇总线程把最终 JSON 放进 results[id]
            ioPool.execute {
                try {
                    latch.await()
                    synchronized(results) {
                        val acc = results.remove("acc$id") ?: "[]"
                        putResult(id, acc)
                    }
                } catch (t: Throwable) {
                    putResult(id, "[]")
                }
            }
            id
        } catch (t: Throwable) {
            Log.e(TAG, "searchAll failed", t)
            ""
        }
    }

    @JavascriptInterface
    fun detailAsync(key: String, bookId: String): String {
        val id = "d" + seq.incrementAndGet()
        ioPool.execute {
            try {
                val js = Mobile.detail(key, bookId)
                putResult(id, if (js.isNullOrBlank()) "{\"error\":\"empty detail\"}" else js)
            } catch (t: Throwable) {
                Log.w(TAG, "detail $key/$bookId failed: $t")
                putResult(id, JSONObject().put("error", t.message ?: "detail failed").toString())
            }
        }
        return id
    }

    @JavascriptInterface
    fun chapterAsync(key: String, bookId: String, chapterJson: String): String {
        val id = "c" + seq.incrementAndGet()
        ioPool.execute {
            try {
                val o = JSONObject(chapterJson)
                val cj = JSONObject()
                val cid = o.optString("id")
                val curl = o.optString("url")
                cj.put("id", if (cid.isEmpty()) curl else cid)
                cj.put("title", o.optString("title"))
                cj.put("url", curl)
                val js = Mobile.chapter(key, bookId, cj.toString())
                if (js.isNullOrBlank()) {
                    putResult(id, JSONObject().put("error", "empty chapter").toString())
                } else {
                    val parsed = JSONObject(js)
                    val content = parsed.optString("content")
                    if (content.isNotEmpty()) parsed.put("content", unescape(content))
                    putResult(id, parsed.toString())
                }
            } catch (t: Throwable) {
                Log.w(TAG, "chapter $key/$bookId failed: $t")
                putResult(id, JSONObject().put("error", t.message ?: "chapter failed").toString())
            }
        }
        return id
    }

    private fun dispatchResult(prefix: String, call: () -> String): String {
        val id = prefix + seq.incrementAndGet()
        ioPool.execute {
            try {
                val js = call()
                putResult(
                    id,
                    if (js.isNullOrBlank()) JSONObject().put("error", "empty discovery result").toString() else js
                )
            } catch (t: Throwable) {
                Log.w(TAG, "discovery call failed: $t")
                putResult(id, JSONObject().put("error", t.message ?: "discovery failed").toString())
            }
        }
        return id
    }

    /** 发现页：渠道榜单/书单目录。 */
    @JavascriptInterface
    fun discoveryCatalogAsync(): String = dispatchResult("dc") { Mobile.discoveryCatalog() }

    /** 发现页：某榜单/书单的一页书籍。 */
    @JavascriptInterface
    fun discoveryListAsync(site: String, listId: String, page: Int, pageSize: Int): String =
        dispatchResult("dl") { Mobile.discoveryList(site, listId, page.toLong(), pageSize.toLong()) }

    /** 发现页：大家都在读（跨渠道交错热榜）。 */
    @JavascriptInterface
    fun discoveryTrendingAsync(limit: Int): String =
        dispatchResult("dt") { Mobile.discoveryTrending(limit.toLong()) }

    @JavascriptInterface
    fun poll(id: String): String = if (results.containsKey(id)) "1" else ""

    /** 返回当前已完成的各源结果（不删除），供 JS 边搜边显示。 */
    @JavascriptInterface
    fun progress(id: String): String = results["acc$id"] ?: ""

    @JavascriptInterface
    fun take(id: String): String = results.remove(id) ?: ""

    private fun unescape(s: String): String {
        return s.replace("&nbsp;", " ")
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&quot;", "\"")
            .replace("&#39;", "'")
            .replace("&apos;", "'")
            .replace("&amp;", "&")
    }

    companion object {
        private const val TAG = "NovelBridge"
    }
}

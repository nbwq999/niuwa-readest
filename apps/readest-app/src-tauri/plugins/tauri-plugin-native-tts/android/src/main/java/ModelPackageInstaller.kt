package com.readest.native_tts

import android.content.Context
import android.util.Log
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.zip.ZipInputStream
import kotlin.math.roundToInt

/**
 * 模型包下载与解压安装。
 *
 * 模型以 zip 分发（端侧用 ZipInputStream 解压，无需 bz2/tar 依赖）。
 * 首次朗读时若模型未就位，先下载 zip 再解压到 filesDir/tts-model/zipvoice/，
 * 之后离线使用。下载地址在 MODEL_ZIP_URL 配置；可换成自有 CDN / Release 直链。
 */
class ModelPackageInstaller(private val context: Context) {

    companion object {
        private const val TAG = "ModelPackageInstaller"
        // TODO: 替换为实际可下载的模型 zip 直链（zip 内顶层目录为 sherpa-onnx-zipvoice-distill-int8-zh-en-emilia/）
        private const val MODEL_ZIP_URL = ""
        private const val ZIP_NAME = "tts-model.zip"
        private const val VERSION_FILE = ".version"
        private const val MODEL_VERSION = "zipvoice-distill-int8-zh-en-v1"
    }

    private val cloneTts by lazy { OfflineCloneTts(context) }
    private val modelDir = cloneTts.modelDir()

    /** 模型是否已安装且版本匹配。 */
    fun isInstalled(): Boolean {
        if (!cloneTts.isModelReady()) return false
        val v = File(modelDir, VERSION_FILE)
        return v.exists() && v.readText().trim() == MODEL_VERSION
    }

    /**
     * 下载并解压模型。
     * @param onProgress 进度回调，0..100。
     * @return true 安装成功。
     */
    @Throws(Exception::class)
    fun install(onProgress: (Int) -> Unit): Boolean {
        if (isInstalled()) return true
        if (MODEL_ZIP_URL.isEmpty()) {
            Log.e(TAG, "MODEL_ZIP_URL 未配置，模型无法下载")
            return false
        }

        val zipFile = File(context.filesDir, ZIP_NAME)
        download(URL(MODEL_ZIP_URL), zipFile, onProgress)
        unzip(zipFile, modelDir)
        zipFile.delete()

        if (!cloneTts.isModelReady()) {
            throw IllegalStateException("模型解压后关键文件缺失")
        }
        File(modelDir, VERSION_FILE).writeText(MODEL_VERSION)
        onProgress(100)
        return true
    }

    private fun download(url: URL, dest: File, onProgress: (Int) -> Unit) {
        val conn = (url.openConnection() as HttpURLConnection).apply {
            connectTimeout = 15_000
            readTimeout = 30_000
            setRequestProperty("Accept-Encoding", "identity")
        }
        conn.connect()
        if (conn.responseCode !in 200..299) {
            throw IllegalStateException("下载失败 HTTP ${conn.responseCode}")
        }
        val total = conn.contentLengthLong
        var downloaded = 0L
        conn.inputStream.use { input ->
            FileOutputStream(dest).use { out ->
                val buf = ByteArray(64 * 1024)
                while (true) {
                    val n = input.read(buf)
                    if (n < 0) break
                    out.write(buf, 0, n)
                    downloaded += n
                    if (total > 0) {
                        onProgress((downloaded * 100f / total).roundToInt())
                    }
                }
            }
        }
        conn.disconnect()
    }

    private fun unzip(zipFile: File, targetDir: File) {
        targetDir.mkdirs()
        ZipInputStream(zipFile.inputStream().buffered()).use { zis ->
            var entry = zis.nextEntry
            while (entry != null) {
                // 去掉 zip 内顶层目录前缀，避免多级嵌套
                val relative = entry.name.substringAfter('/')
                if (entry.isDirectory) {
                    File(targetDir, relative).mkdirs()
                } else {
                    val out = File(targetDir, relative)
                    out.parentFile?.mkdirs()
                    FileOutputStream(out).use { outStream ->
                        val buf = ByteArray(64 * 1024)
                        while (true) {
                            val n = zis.read(buf)
                            if (n < 0) break
                            outStream.write(buf, 0, n)
                        }
                    }
                }
                zis.closeEntry()
                entry = zis.nextEntry
            }
        }
    }
}

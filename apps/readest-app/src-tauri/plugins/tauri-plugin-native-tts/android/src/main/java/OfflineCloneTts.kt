package com.readest.native_tts

import android.content.Context
import android.util.Log
import com.k2fsa.sherpa.onnx.GenerationConfig
import com.k2fsa.sherpa.onnx.OfflineTts
import com.k2fsa.sherpa.onnx.OfflineTtsConfig
import com.k2fsa.sherpa.onnx.OfflineTtsModelConfig
import com.k2fsa.sherpa.onnx.OfflineTtsZipVoiceModelConfig
import java.io.File
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * 端侧离线克隆 TTS 引擎（基于 sherpa-onnx ZipVoice，中英零样本克隆）。
 *
 * A 方案（测试包）：模型预置在 assets/tts-model/zipvoice/，首次使用复制到
 * filesDir/tts-model/zipvoice/ 后以文件路径加载，全程离线。
 * 参考音频：assets/reference/ref3.wav + ref3.txt（本人声音，开箱即用）。
 */
class OfflineCloneTts(private val context: Context) {

    private var tts: OfflineTts? = null
    private var refSamples: FloatArray? = null
    private var refSampleRate: Int = 0
    private var refText: String = ""

    companion object {
        private const val TAG = "OfflineCloneTts"
        private const val MODEL_DIR = "tts-model/zipvoice"
        private const val ASSET_MODEL_DIR = "tts-model/zipvoice"
    }

    /** 模型目录与关键文件是否已就位（filesDir）。 */
    fun isModelReady(): Boolean {
        val dir = File(context.filesDir, MODEL_DIR)
        return File(dir, "encoder.int8.onnx").exists() &&
            File(dir, "decoder.int8.onnx").exists() &&
            File(dir, "vocos_24khz.onnx").exists() &&
            File(dir, "tokens.txt").exists()
    }

    /** 模型所在目录（filesDir）。 */
    fun modelDir(): File = File(context.filesDir, MODEL_DIR)

    /** 首次使用：把 assets 里预置的模型复制到 filesDir，已存在则跳过。 */
    @Throws(Exception::class)
    fun ensureModelExtracted() {
        if (isModelReady()) return
        val target = modelDir()
        target.mkdirs()
        Log.d(TAG, "从 assets 复制预置模型到 $target")
        copyAssetsDir(ASSET_MODEL_DIR, target)
        if (!isModelReady()) throw IllegalStateException("预置模型复制后关键文件缺失")
    }

    private fun copyAssetsDir(assetPath: String, outDir: File) {
        val assets = context.assets
        val children = assets.list(assetPath) ?: return
        outDir.mkdirs()
        for (name in children) {
            val childPath = "$assetPath/$name"
            val isDir = !assets.list(childPath).isNullOrEmpty()
            if (isDir) {
                copyAssetsDir(childPath, File(outDir, name))
            } else {
                val outFile = File(outDir, name)
                assets.open(childPath).use { input ->
                    FileOutputStream(outFile).use { output -> input.copyTo(output) }
                }
            }
        }
    }

    /** 加载模型与参考音频。必须在 IO 线程调用。 */
    @Throws(Exception::class)
    fun load() {
        if (tts != null) return
        ensureModelExtracted()
        val dir = modelDir()
        val cfg = OfflineTtsConfig(
            model = OfflineTtsModelConfig(
                zipvoice = OfflineTtsZipVoiceModelConfig(
                    tokens = File(dir, "tokens.txt").absolutePath,
                    encoder = File(dir, "encoder.int8.onnx").absolutePath,
                    decoder = File(dir, "decoder.int8.onnx").absolutePath,
                    vocoder = File(dir, "vocos_24khz.onnx").absolutePath,
                    lexicon = File(dir, "lexicon.txt").absolutePath,
                    featScale = 0.1f,
                    tShift = 0.5f,
                    targetRms = 0.1f,
                    guidanceScale = 1.0f,
                ),
                numThreads = 4,
                debug = false,
                provider = "cpu",
            ),
            maxNumSentences = 1,
            silenceScale = 0.2f,
        )
        tts = OfflineTts(null, cfg)
        loadReference()
        Log.d(TAG, "Clone TTS loaded, engine sampleRate=${tts?.sampleRate()}")
    }

    private fun loadReference() {
        val assets = context.assets
        refText = assets.open("reference/ref3.txt").bufferedReader().use { it.readText().trim() }
        assets.open("reference/ref3.wav").use { input ->
            val bytes = input.readBytes()
            val pcmOffset = wavDataOffset(bytes)
            val sampleRate = wavSampleRate(bytes)
            val sampleCount = (bytes.size - pcmOffset) / 2
            val out = FloatArray(sampleCount)
            val bb = ByteBuffer.wrap(bytes, pcmOffset, sampleCount * 2)
                .order(ByteOrder.LITTLE_ENDIAN)
            for (i in 0 until sampleCount) {
                out[i] = bb.short.toFloat() / 32768f
            }
            refSamples = out
            refSampleRate = sampleRate
        }
    }

    /**
     * 合成文本到 wav 文件。
     * @param speed 语速倍率，1.0 正常；偏小偏慢、偏大偏快。
     * @return 产物 wav 绝对路径。
     */
    @Throws(Exception::class)
    fun synthesize(text: String, speed: Float, outFile: File): String {
        val engine = tts ?: throw IllegalStateException("Clone TTS not loaded")
        val genCfg = GenerationConfig(
            speed = speed,
            referenceAudio = refSamples,
            referenceSampleRate = refSampleRate,
            referenceText = refText,
            numSteps = 5,
        )
        val audio = engine.generateWithConfig(text, genCfg)
        outFile.parentFile?.mkdirs()
        audio.save(outFile.absolutePath)
        return outFile.absolutePath
    }

    fun release() {
        tts?.free()
        tts = null
        refSamples = null
    }

    // ---- WAV (PCM s16le) 头解析 ----

    private fun wavSampleRate(bytes: ByteArray): Int {
        // 标准 WAV：sampleRate 位于偏移 24，4 字节小端
        return if (bytes.size >= 28) {
            ByteBuffer.wrap(bytes, 24, 4).order(ByteOrder.LITTLE_ENDIAN).int
        } else 22050
    }

    private fun wavDataOffset(bytes: ByteArray): Int {
        // 遍历 chunk 找 "data"，返回其后数据起始偏移
        var pos = 12 // 跳过 RIFF 标识与文件长度
        while (pos + 8 <= bytes.size) {
            val chunkId = String(bytes, pos, 4, Charsets.US_ASCII)
            val chunkSize = ByteBuffer.wrap(bytes, pos + 4, 4)
                .order(ByteOrder.LITTLE_ENDIAN).int
            if (chunkId == "data") return pos + 8
            pos += 8 + chunkSize + (chunkSize and 1)
        }
        return 44 // 兜底：标准 44 字节头
    }
}

#!/usr/bin/env bash
# 牛蛙小说：在 `pnpm tauri android init` + 还原官方 gen/android 模板之后，注入：
# 1) NovelBridge（41 个 Go 书源接口）；2) 应用名「牛蛙小说」；3) 签名配置；4) 打包 novelcore.aar；
# 5) 修补官方 MainActivity：保留原生返回键/手势/弹窗/触控能力，并补上双击返回桌面。
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
APP="$ROOT/apps/readest-app"
GEN="$APP/src-tauri/gen/android"
NIUWA="$ROOT/.github/niuwa"

mkdir -p "$GEN/app/libs" "$GEN/app/keystore"
cp "$NIUWA/novelcore.aar" "$GEN/app/libs/novelcore.aar"
cp "$NIUWA/NovelBridge.kt" "$GEN/app/src/main/java/com/bilingify/readest/NovelBridge.kt"
cp "$NIUWA/DesktopReaderOverlay.kt" "$GEN/app/src/main/java/com/bilingify/readest/DesktopReaderOverlay.kt"
mkdir -p "$GEN/app/src/main/res/xml"
cat > "$GEN/app/src/main/res/xml/niuwa_accessibility_service.xml" <<'XML'
<?xml version="1.0" encoding="utf-8"?>
<accessibility-service xmlns:android="http://schemas.android.com/apk/res/android"
    android:accessibilityFeedbackType="feedbackGeneric"
    android:accessibilityFlags="flagDefault|flagRequestFilterKeyEvents"
    android:canRequestFilterKeyEvents="true"
    android:canRetrieveWindowContent="false"
    android:description="@string/niuwa_accessibility_desc"
    android:notificationTimeout="100" />
XML


# 生成临时签名 keystore（CI 用，不依赖外部密钥）
KS="$GEN/app/keystore/niuwa.jks"
if [ ! -f "$KS" ]; then
  keytool -genkeypair -v -keystore "$KS" -storepass niuwa2026 -keypass niuwa2026 \
    -alias niuwa -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Niuwa Novel, O=Niuwa, C=CN" >/dev/null 2>&1
fi

# 官方 gen/android 模板会读取根目录 keystore.properties
cat > "$GEN/keystore.properties" <<EOF
keyAlias=niuwa
password=niuwa2026
storeFile=$KS
EOF

python3 - "$GEN" <<'PY'
import sys, os, re
gen = sys.argv[1]
p = os.path.join(gen, 'app/build.gradle.kts')
s = open(p, encoding='utf-8').read()

# 低内存/避免 R8 误删 JS 桥：关闭 release 压缩
s = s.replace('isMinifyEnabled = true', 'isMinifyEnabled = false', 1)

# 若是 init 生成的裸模板（没有官方 flavor 配置），补上 missingDimensionStrategy 解决插件 variant 歧义
if 'missingDimensionStrategy("store"' not in s:
    old = '        applicationId = "com.bilingify.readest"\n'
    new = ('        applicationId = "com.bilingify.readest"\n'
           '        val storeFlavor = project.findProperty("storeFlavor")?.toString() ?: "foss"\n'
           '        missingDimensionStrategy("store", storeFlavor)\n'
           '        val penFlavor = project.findProperty("penFlavor")?.toString() ?: "genericPen"\n'
           '        missingDimensionStrategy("pen", penFlavor)\n')
    assert old in s
    s = s.replace(old, new, 1)

if 'novelcore.aar' not in s:
    assert 'dependencies {\n' in s
    s = s.replace('dependencies {\n', 'dependencies {\n    implementation(files("libs/novelcore.aar"))\n', 1)

open(p, 'w', encoding='utf-8').write(s)

sp = os.path.join(gen, 'app/src/main/res/values/strings.xml')
ss = open(sp, encoding='utf-8').read().replace('"Readest"', '"牛蛙小说"')
if 'niuwa_accessibility_desc' not in ss:
    ss = ss.replace('</resources>', '    <string name="niuwa_accessibility_desc">用于桌面模式固定悬浮窗后，通过音量上/下键翻页</string>\n</resources>', 1)
open(sp, 'w', encoding='utf-8').write(ss)

# ---------- 保留官方 MainActivity，只做增量修补 ----------
mp = os.path.join(gen, 'app/src/main/java/com/bilingify/readest/MainActivity.kt')
ms = open(mp, encoding='utf-8').read()

if 'import android.widget.Toast' not in ms:
    assert 'import android.os.Bundle' in ms
    ms = ms.replace('import android.os.Bundle', 'import android.os.Bundle\nimport android.widget.Toast', 1)

# 1) WebView 一创建就挂上 41 书源桥
needle = '    override fun onWebViewCreate(webView: WebView) {\n        wv = webView\n'
assert needle in ms, 'onWebViewCreate anchor not found'
if 'addJavascriptInterface(NovelBridge()' not in ms:
    ms = ms.replace(needle, needle + '        try { webView.addJavascriptInterface(NovelBridge(), "NovelBridge") } catch (_: Throwable) {}\n', 1)
if 'addJavascriptInterface(NovelOverlayBridge' not in ms:
    ms = ms.replace(needle, needle + '        try { webView.addJavascriptInterface(NovelOverlayBridge(applicationContext), "NovelOverlay") } catch (_: Throwable) {}\n', 1)

# 2) 统一返回逻辑：优先交 JS（阅读器/弹窗），其次 WebView 历史后退，最后 2 秒内再返回一次才退出桌面
cls = 'class MainActivity : TauriActivity(), KeyDownInterceptor {'
assert cls in ms, 'class anchor not found'

fields = """
    private var lastNiuwaBackTime = 0L

    private fun niuwaExitOrToast() {
        val now = System.currentTimeMillis()
        if (now - lastNiuwaBackTime <= 2000L) {
            lastNiuwaBackTime = 0L
            finish()
        } else {
            lastNiuwaBackTime = now
            Toast.makeText(this, "再按一次返回桌面", Toast.LENGTH_SHORT).show()
        }
    }

    private fun handleNiuwaBack() {
        if (interceptBackKeyEnabled) {
            wv?.evaluateJavascript(
                "try { window.onNativeKeyDown('Back', ${KeyEvent.KEYCODE_BACK}); } catch (_) {}",
                null
            )
            return
        }
        val webView = wv
        if (webView == null) {
            niuwaExitOrToast()
            return
        }
        webView.evaluateJavascript(
            "(function(){try{if(window.__niuwaHandleBack&&window.__niuwaHandleBack())return '1';" +
                "var d=document.querySelector('dialog[open]');if(d){window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',code:'Escape',keyCode:27,which:27,bubbles:true,cancelable:true}));return '1';}" +
                "}catch(e){}return '0';})()"
        ) { result ->
            if (result == "1" || result == "\\"1\\"") return@evaluateJavascript
            if (webView.canGoBack()) {
                webView.goBack()
                return@evaluateJavascript
            }
            niuwaExitOrToast()
        }
    }
"""
if 'handleNiuwaBack()' not in ms:
    ms = ms.replace(cls, cls + '\n' + fields, 1)

ms, n = re.subn(
    r'OnBackInvokedCallback\s*\{\s*Log\.d\("MainActivity", "Back invoked callback triggered.*?else\s*\{\s*finish\(\)\s*\}\s*\}',
    'OnBackInvokedCallback { handleNiuwaBack() }',
    ms, count=1, flags=re.S)
assert n == 1, 'OnBackInvokedCallback patch failed'

ms, n = re.subn(
    r'override fun handleOnBackPressed\(\)\s*\{.*?isEnabled = false\s*onBackPressedDispatcher\.onBackPressed\(\)\s*\}\s*\}',
    'override fun handleOnBackPressed() {\n                    handleNiuwaBack()\n                }',
    ms, count=1, flags=re.S)
assert n == 1, 'OnBackPressedCallback patch failed'

open(mp, 'w', encoding='utf-8').write(ms)
print('niuwa MainActivity patched')
print('niuwa android patch applied')
PY
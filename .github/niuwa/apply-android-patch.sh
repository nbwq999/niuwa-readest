#!/usr/bin/env bash
# 牛蛙小说：在 `pnpm tauri android init` 之后给生成的安卓工程注入：
# 1) NovelBridge（41 个 Go 书源接口）；2) 应用名「牛蛙小说」；3) 签名配置；4) 打包 novelcore.aar。
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
APP="$ROOT/apps/readest-app"
GEN="$APP/src-tauri/gen/android"
NIUWA="$ROOT/.github/niuwa"

mkdir -p "$GEN/app/libs" "$GEN/app/keystore"
cp "$NIUWA/novelcore.aar" "$GEN/app/libs/novelcore.aar"
cp "$NIUWA/NovelBridge.kt" "$GEN/app/src/main/java/com/bilingify/readest/NovelBridge.kt"
cp "$NIUWA/MainActivity.kt" "$GEN/app/src/main/java/com/bilingify/readest/MainActivity.kt"

# 生成临时签名 keystore（CI 用，不依赖外部密钥）
KS="$GEN/app/keystore/niuwa.jks"
if [ ! -f "$KS" ]; then
  keytool -genkeypair -v -keystore "$KS" -storepass niuwa2026 -keypass niuwa2026 \
    -alias niuwa -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Niuwa Novel, O=Niuwa, C=CN" >/dev/null 2>&1
fi

python3 - "$GEN" <<'PY'
import sys, os
gen = sys.argv[1]
p = os.path.join(gen, 'app/build.gradle.kts')
s = open(p, encoding='utf-8').read()
if 'novelcore.aar' not in s:
    old = """android {
    compileSdk = 36
    namespace = "com.bilingify.readest"
"""
    new = """android {
    compileSdk = 36
    namespace = "com.bilingify.readest"
    signingConfigs {
        create("release") {
            storeFile = file("keystore/niuwa.jks")
            storePassword = "niuwa2026"
            keyAlias = "niuwa"
            keyPassword = "niuwa2026"
        }
    }
"""
    assert old in s, 'namespace block not found'
    s = s.replace(old, new, 1)
    old = """        getByName("release") {
            isMinifyEnabled = true"""
    new = """        getByName("release") {
            signingConfig = signingConfigs.getByName("release")
            isMinifyEnabled = false"""
    assert old in s, 'release block not found'
    s = s.replace(old, new, 1)
    old = """dependencies {
"""
    new = """dependencies {
    implementation(files("libs/novelcore.aar"))
"""
    assert old in s, 'dependencies block not found'
    s = s.replace(old, new, 1)
    open(p, 'w', encoding='utf-8').write(s)

sp = os.path.join(gen, 'app/src/main/res/values/strings.xml')
ss = open(sp, encoding='utf-8').read().replace('"Readest"', '"牛蛙小说"')
open(sp, 'w', encoding='utf-8').write(ss)
print('niuwa android patch applied')
PY

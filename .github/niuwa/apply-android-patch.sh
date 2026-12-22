#!/usr/bin/env bash
# 牛蛙小说：在 `pnpm tauri android init` + 还原官方 gen/android 模板之后，注入：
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

# 官方 gen/android 模板会读取根目录 keystore.properties
cat > "$GEN/keystore.properties" <<EOF
keyAlias=niuwa
password=niuwa2026
storeFile=$KS
EOF

python3 - "$GEN" <<'PY'
import sys, os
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
open(sp, 'w', encoding='utf-8').write(ss)
print('niuwa android patch applied')
PY

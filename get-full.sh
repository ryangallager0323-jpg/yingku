#!/bin/bash
# 影库 · 完整版加速下载（国内 CDN：jsDelivr Cloudflare 节点）
#
#   bash get-full.sh
#
# 顺序下载 7 个分片（单连接最快，且支持断点续传），合并 → 校验 SHA-256 → 装进 /Applications → 启动。
# 实测：单连接约 1.9MB/s，全程 1 分钟左右（GitHub 直连只有 34KB/s）。
set -uo pipefail

BASE="${CDN:-https://testingcf.jsdelivr.net/gh/ryangallager0323-jpg/yingku@84a962dc86e6/files}"
ALT="https://gcore.jsdelivr.net/gh/ryangallager0323-jpg/yingku@84a962dc86e6/files"
SHA="b4faf7731a0aa5a829d89047e808307fa81c5b428557ecdfc68ee4914f708bb1"
TOTAL=120273359
PARTS=(aa ab ac ad ae af ag)
APP_NAME="影库"

say() { printf "\033[1;33m==>\033[0m %s\n" "$1"; }
die() { printf "\033[1;31m✗\033[0m %s\n" "$1"; exit 1; }

[ "$(uname -s)" = "Darwin" ] || die "只能在 macOS 上运行"
[ "$(uname -m)" = "arm64" ] || die "当前版本只支持 Apple Silicon"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

say "下载 ${#PARTS[@]} 个分片（共 $((TOTAL/1024/1024))MB，约 1 分钟）"
for p in "${PARTS[@]}"; do
  OUT="$TMP/part-$p"
  ok=0
  for base in "$BASE" "$ALT"; do
    for try in 1 2 3; do
      if curl -fL -C - --retry 5 --retry-all-errors --retry-delay 1 -m 900 -o "$OUT" "$base/yingku-part-$p"; then ok=1; break; fi
      sleep 2
    done
    [ "$ok" = "1" ] && break
  done
  [ "$ok" = "1" ] || die "分片 $p 下载失败，重跑本脚本（会重新开始）"
  printf "    part-%s %s\n" "$p" "$(du -h "$OUT" | cut -f1)"
done

say "合并"
cat "$TMP/part-aa" "$TMP/part-ab" "$TMP/part-ac" "$TMP/part-ad" "$TMP/part-ae" "$TMP/part-af" "$TMP/part-ag" > "$TMP/yingku.zip"

SIZE=$(stat -f%z "$TMP/yingku.zip")
[ "$SIZE" = "$TOTAL" ] || die "合并后大小不对（$SIZE ≠ $TOTAL），重跑一次"

say "校验 SHA-256"
ACTUAL="$(shasum -a 256 "$TMP/yingku.zip" | awk '{print $1}')"
[ "$ACTUAL" = "$SHA" ] || die "校验失败：$ACTUAL"
echo "    OK"

say "解压"
unzip -q "$TMP/yingku.zip" -d "$TMP/x"
SRC="$(find "$TMP/x" -maxdepth 2 -name "${APP_NAME}.app" -type d | head -1)"
[ -n "$SRC" ] || die "没找到 ${APP_NAME}.app"

DEST="/Applications/${APP_NAME}.app"
if [ ! -w "/Applications" ]; then mkdir -p "$HOME/Applications"; DEST="$HOME/Applications/${APP_NAME}.app"; fi
say "安装到 $DEST"
[ -d "$DEST" ] && rm -rf "$DEST"
cp -R "$SRC" "$DEST"
xattr -dr com.apple.quarantine "$DEST" 2>/dev/null || true

say "完成，启动"
open "$DEST" 2>/dev/null || true

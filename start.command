#!/bin/bash
# macOS 双击这个文件就能起服务。
# 第一次打开如果被系统拦下：右键 → 打开；或者到「系统设置 → 隐私与安全性」里点「仍要打开」。
cd "$(dirname "$0")" || exit 1

./start.sh "$@"
code=$?

echo ""
echo "  服务已停止（退出码 $code）。按回车关闭窗口。"
read -r _

#!/usr/bin/env sh
# Sherlot 启动器（macOS / Linux 通用）
#   ./start.sh          本机访问
#   ./start.sh --lan    同一局域网的其他电脑 / 手机也能打开
set -e
cd "$(dirname "$0")"

NODE=""
if [ -x "runtime/bin/node" ]; then
  NODE="runtime/bin/node"
elif command -v node >/dev/null 2>&1; then
  NODE="$(command -v node)"
fi

if [ -z "$NODE" ]; then
  echo ""
  echo "  [!] 没找到 Node.js，也没有随包的 runtime。"
  echo "      办法一：装一个 Node 18 或以上版本  https://nodejs.org/"
  echo "      办法二：把 node 可执行文件放到本目录的 runtime/bin/ 下，就是免安装版。"
  echo ""
  exit 1
fi

echo ""
echo "  Sherlot 启动中…… 浏览器会自动打开 http://localhost:7788"
echo "  按 Ctrl+C 停止服务。"
echo ""

exec "$NODE" server.js "$@"

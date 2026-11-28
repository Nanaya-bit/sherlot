#!/usr/bin/env sh
# 演示模式（macOS / Linux）
#   ./start-demo.sh            用虚构档案在 7790 起服务
#   ./start-demo.sh --reset    清空演示档案再铺一遍
set -e
cd "$(dirname "$0")"

NODE=""
if [ -x "runtime/bin/node" ]; then
  NODE="runtime/bin/node"
elif [ -x "runtime/node" ]; then
  NODE="runtime/node"
elif command -v node >/dev/null 2>&1; then
  NODE="$(command -v node)"
fi

if [ -z "$NODE" ]; then
  echo ""
  echo "  [!] 没找到 Node.js，也没有随包的 runtime。"
  echo "      办法一：装一个 Node 18 或以上版本  https://nodejs.org/"
  echo "      办法二：把 node 可执行文件放到本目录的 runtime/ 下，就是免安装版。"
  echo ""
  exit 1
fi

echo ""
echo "  Sherlot 演示模式"
echo "    档案  data-demo（虚构人物，与真实档案隔离）"
echo "    引擎  本地推理（强制离线：不联网、不用 Key）"
echo "    地址  http://localhost:7790"
echo "  按 Ctrl+C 停止服务。"
echo ""

exec "$NODE" scripts/demo.js "$@"

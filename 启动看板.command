#!/bin/bash
# 双击运行：在本机打开资产看板（只有这台电脑能访问）。关闭这个窗口就停止。
cd "$(dirname "$0")" || exit 1
PORT=8787   # 端口不要改：浏览器按“网址+端口”存数据，换了端口就看不到原来的数据
URL="http://127.0.0.1:$PORT/"
if curl -s --noproxy '*' -m 2 "$URL" | grep -q '<title>资产看板</title>'; then open "$URL"; exit 0; fi
if ! command -v python3 >/dev/null; then echo "缺少 python3，请先安装。"; read -r; exit 1; fi
(sleep 1; open "$URL") &
echo "资产看板已启动：$URL"
echo "用完后直接关闭这个窗口。"
python3 -m http.server "$PORT" --bind 127.0.0.1 >/dev/null 2>&1 || { echo "启动失败：$PORT 端口被其他程序占用了。"; read -r; }

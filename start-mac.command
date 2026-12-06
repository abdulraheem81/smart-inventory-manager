#!/bin/bash
# Smart Inventory Manager — تشغيل على macOS (انقر مرتين)
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js غير مثبت. حمّله من https://nodejs.org (الإصدار 22 أو أحدث)"; read -n 1; exit 1
fi
( sleep 2; open "http://localhost:${PORT:-3000}" ) &
node server/index.js

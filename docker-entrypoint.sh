#!/bin/sh
set -e

# 以 root 启动时，先确保数据目录可写，再降权为 node 运行应用。
# 这样绑定挂载的 ./data 即使由 root 创建，也不会出现无法写库的问题。
if [ "$(id -u)" = "0" ]; then
  mkdir -p "${DATA_DIR:-/data}"
  chown -R node:node "${DATA_DIR:-/data}" 2>/dev/null || true
  export HOME=/home/node
  exec su-exec node "$@"
fi

exec "$@"

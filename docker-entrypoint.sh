#!/bin/sh
set -e

# 以 root 启动时，先确保数据目录可写，再降权为 node 运行应用。
# 这样绑定挂载的 ./data 即使由 root 创建，也不会出现无法写库的问题。
# 两个分支最终都进入 subdeck-vm-start（PID 1 监督者）：默认启动内置
# VictoriaMetrics，VM_ENABLED=0 时直接 exec 原命令。
if [ "$(id -u)" = "0" ]; then
  mkdir -p "${DATA_DIR:-/data}"
  chown -R node:node "${DATA_DIR:-/data}" 2>/dev/null || true
  # 反向代理专用 Unix socket：目录归 node 所有（应用要在这里创建 socket），
  # socket 文件本身由应用设为 0666，让 nginx worker（可能是其他用户）也能连接。
  if [ -n "${PROXY_SOCKET:-}" ]; then
    socket_dir=$(dirname "${PROXY_SOCKET}")
    mkdir -p "${socket_dir}"
    chown node:node "${socket_dir}" 2>/dev/null || true
    chmod 0755 "${socket_dir}" 2>/dev/null || true
    rm -f "${PROXY_SOCKET}"
  fi
  export HOME=/home/node
  exec su-exec node /usr/local/bin/subdeck-vm-start "$@"
fi

exec /usr/local/bin/subdeck-vm-start "$@"

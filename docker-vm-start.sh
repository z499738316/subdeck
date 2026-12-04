#!/bin/sh
# Sub-Deck 容器 PID 1 监督脚本：按 VM_ENABLED 决定是否启动内置 VictoriaMetrics。
# 约束：VM 二进制与版本固定；只允许 loopback 监听；VM 故障不阻塞 Node；
# 收到 TERM/INT 时转发给 Node 与 VM，Node 退出后终止 VM 并透传退出码。

VM_BIN=/usr/local/bin/victoria-metrics
VM_VERSION=v1.157.0
DEFAULT_VM_ADDR=127.0.0.1:8428
DEFAULT_VM_LATENCY=10s

log() {
  printf '[vm-start] %s\n' "$*"
}

# 仅 ASCII 空白（空格/制表符/换行/回车/垂直制表/换页）可去除；NBSP、全角空格、
# BOM 等非 ASCII 空白不 trim，按非法处理。应用侧使用同一 ASCII 空白集合。
TAB=$(printf '\t')
LF='
'
CR=$(printf '\r')
VT=$(printf '\v')
FF=$(printf '\f')

is_ascii_ws() {
  case "$1" in
    ' '|"$TAB"|"$LF"|"$CR"|"$VT"|"$FF") return 0 ;;
    *) return 1 ;;
  esac
}

trim_ascii_ws() {
  value=$1
  while [ -n "$value" ]; do
    first=${value%"${value#?}"}
    is_ascii_ws "$first" || break
    value=${value#?}
  done
  while [ -n "$value" ]; do
    last=${value#"${value%?}"}
    is_ascii_ws "$last" || break
    value=${value%?}
  done
  printf '%s' "$value"
}

# VM_ENABLED：先 ASCII trim；仅 1/0 有效。0（含 " 0 "）必须在任何 mkdir/日志之前
# 直接 exec，保证禁用路径与旧入口一致；未设置默认启用且不告警；空/纯空白/非法值
# （含非 ASCII 空白）按默认启用并只记类别日志，不打印原始值。
if [ "${VM_ENABLED+x}" = "x" ]; then
  vm_enabled=$(trim_ascii_ws "$VM_ENABLED")
  case "$vm_enabled" in
    0) exec "$@" ;;
    1) : ;;
    *) log 'VM_ENABLED 值非法，按默认启用 VictoriaMetrics' ;;
  esac
fi

stopping=0
node_pid=
vm_pid=
vm_host=
vm_port=
stop_started=
kill_sent=0

on_stop() {
  [ "$stopping" -eq 1 ] && return 0
  stopping=1
  stop_started=$(date +%s)
  log '收到停止信号，转发给 Node 和 VictoriaMetrics'
  if [ -n "$node_pid" ]; then
    kill -TERM "$node_pid" 2>/dev/null || true
  fi
  if [ -n "$vm_pid" ]; then
    kill -TERM "$vm_pid" 2>/dev/null || true
  fi
}
trap on_stop TERM INT

is_abs() {
  case "$1" in
    /*) return 0 ;;
    *) return 1 ;;
  esac
}

has_dotdot() {
  case "/$1/" in
    */../*) return 0 ;;
    *) return 1 ;;
  esac
}

trim_slash() {
  value=$1
  while [ "$value" != "/" ] && [ "${value%/}" != "$value" ]; do
    value=${value%/}
  done
  printf '%s' "$value"
}

# 解析 VM_STORAGE_PATH：必须绝对路径、不得含 ..，不得指向 DATA_DIR 根或
# 已知敏感目录（DB/密钥/Sub-Store/MCP 工作目录）。非法值回退默认目录。
resolve_storage() {
  data_dir=${DATA_DIR:-/data}
  [ -n "$data_dir" ] || data_dir=/data
  if ! is_abs "$data_dir"; then
    log 'DATA_DIR 不是绝对路径，VM 数据目录改用 /data/victoriametrics'
    data_dir=/data
  fi
  data_dir=$(trim_slash "$data_dir")
  default_storage="$data_dir/victoriametrics"
  storage=${VM_STORAGE_PATH:-}
  [ -n "$storage" ] || storage=$default_storage
  if ! is_abs "$storage" || has_dotdot "$storage"; then
    log 'VM_STORAGE_PATH 不是绝对路径或含 ..，已回退默认目录'
    storage=$default_storage
  fi
  storage=$(trim_slash "$storage")
  case "$storage" in
    "$data_dir"|"$data_dir/subdeck.db"|"$data_dir/secret.key"|\
    "$data_dir/substore"|"$data_dir/substore/"*|\
    "$data_dir/mcp-work"|"$data_dir/mcp-work/"*|\
    "$data_dir/mcp-home"|"$data_dir/mcp-home/"*|\
    "$data_dir/agent-assets"|"$data_dir/agent-assets/"*)
      log 'VM_STORAGE_PATH 指向受保护的数据目录，已回退默认目录'
      storage=$default_storage
      ;;
  esac
}

# 只接受单个字面 loopback 地址（127.0.0.1 或 [::1]），拒绝空值/通配/
# 多地址/主机名；端口与 Subdeck、Sub-Store 冲突时跳过 VM，避免 Node 起不来。
parse_addr() {
  case "$1" in
    127.0.0.1:*) vm_host=127.0.0.1; vm_port=${1#127.0.0.1:} ;;
    '[::1]:'*) vm_host='[::1]'; vm_port=${1#'[::1]:'} ;;
    *) return 1 ;;
  esac
  case "$vm_port" in
    ''|*[!0-9]*) return 1 ;;
  esac
  [ "$vm_port" -ge 1 ] 2>/dev/null || return 1
  [ "$vm_port" -le 65535 ] 2>/dev/null || return 1
  return 0
}

resolve_addr() {
  addr=${VM_LISTEN_ADDR:-}
  if [ -z "$addr" ]; then
    addr=$DEFAULT_VM_ADDR
  elif ! parse_addr "$addr"; then
    log 'VM_LISTEN_ADDR 非法（只允许 loopback），已回退 127.0.0.1:8428'
    addr=$DEFAULT_VM_ADDR
  fi
  parse_addr "$addr" || return 1
  if [ "$vm_port" = "${PORT:-8787}" ] || [ "$vm_port" = "${SUBSTORE_EMBED_PORT:-3100}" ]; then
    log 'VM 监听端口与 Subdeck/Sub-Store 端口冲突，跳过 VictoriaMetrics'
    return 1
  fi
  return 0
}

# 解析 VM_LATENCY_OFFSET：两端 ASCII 空白先去除（非 ASCII 空白按非法处理）；
# 整数 + s/m/h，换算后 1–300 秒。trim 后为空按未设置取默认 10s（不告警）；
# 非法值回退 10s 并返回 1（调用方只记类别日志，不打印原始值）。
resolve_latency() {
  latency=$(trim_ascii_ws "${VM_LATENCY_OFFSET:-$DEFAULT_VM_LATENCY}")
  if [ -z "$latency" ]; then
    latency=$DEFAULT_VM_LATENCY
    return 0
  fi
  case "$latency" in
    *s) unit=s; mult=1 ;;
    *m) unit=m; mult=60 ;;
    *h) unit=h; mult=3600 ;;
    *) latency=$DEFAULT_VM_LATENCY; return 1 ;;
  esac
  number=${latency%?}
  case "$number" in
    ''|*[!0-9]*) latency=$DEFAULT_VM_LATENCY; return 1 ;;
  esac
  while [ "${number#0}" != "$number" ] && [ "$number" != "0" ]; do
    number=${number#0}
  done
  [ ${#number} -le 4 ] || { latency=$DEFAULT_VM_LATENCY; return 1; }
  seconds=$((number * mult))
  if [ "$seconds" -lt 1 ] || [ "$seconds" -gt 300 ]; then
    latency=$DEFAULT_VM_LATENCY
    return 1
  fi
  latency="${number}${unit}"
  return 0
}

# 健康检查只用校验后的地址，并清空代理变量（loopback 不应走 http_proxy）。
health_ok() {
  http_proxy= https_proxy= HTTP_PROXY= HTTPS_PROXY= all_proxy= ALL_PROXY= \
    wget -q --spider -T 1 "http://${vm_host}:${vm_port}/health" >/dev/null 2>&1
}

# 最多等待约 10 秒；每次请求 1 秒超时。VM 退出或收到停止信号立即返回。
wait_health() {
  deadline=$(( $(date +%s) + 10 ))
  while [ "$(date +%s)" -lt "$deadline" ]; do
    [ "$stopping" -eq 0 ] || return 1
    kill -0 "$vm_pid" 2>/dev/null || return 1
    health_ok && return 0
    sleep 0.5
  done
  return 1
}

start_vm() {
  if [ ! -d "$storage" ]; then
    (umask 077 && mkdir -p "$storage") 2>/dev/null || {
      log '创建 VM 数据目录失败，跳过 VictoriaMetrics'
      return 1
    }
  fi
  if [ ! -x "$VM_BIN" ]; then
    log '未找到可执行的 VictoriaMetrics 二进制，跳过 VictoriaMetrics'
    return 1
  fi
  log "VictoriaMetrics $VM_VERSION 启动，监听 ${vm_host}:${vm_port}"
  "$VM_BIN" \
    -storageDataPath="$storage" \
    -httpListenAddr="${vm_host}:${vm_port}" \
    -retentionPeriod="${VM_RETENTION_PERIOD:-90d}" \
    -memory.allowedBytes="${VM_MEMORY_LIMIT:-256MB}" \
    -search.latencyOffset="$latency" &
  vm_pid=$!
  return 0
}

# 先 TERM，最多等 2 秒，再 KILL；始终回收直接子进程。
stop_vm() {
  [ -n "$vm_pid" ] || return 0
  if kill -0 "$vm_pid" 2>/dev/null; then
    kill -TERM "$vm_pid" 2>/dev/null || true
    waited=0
    while kill -0 "$vm_pid" 2>/dev/null && [ "$waited" -lt 20 ]; do
      sleep 0.1
      waited=$((waited + 1))
    done
    if kill -0 "$vm_pid" 2>/dev/null; then
      kill -KILL "$vm_pid" 2>/dev/null || true
    fi
  fi
  wait "$vm_pid" 2>/dev/null || true
  vm_pid=
  log 'VictoriaMetrics 已终止'
}

# 停止信号后的 Node 等待上限 7 秒（Node 内部关闭兜底 5 秒），留出 VM 退出时间。
enforce_stop_deadline() {
  [ "$stopping" -eq 1 ] || return 0
  [ "$kill_sent" -eq 0 ] || return 0
  [ -n "$stop_started" ] || stop_started=$(date +%s)
  if [ $(( $(date +%s) - stop_started )) -ge 7 ]; then
    log 'Node 未在 7 秒内退出，强制终止'
    kill -KILL "$node_pid" 2>/dev/null || true
    kill_sent=1
  fi
}

resolve_storage
if ! resolve_latency; then
  log 'VM_LATENCY_OFFSET 延迟参数非法，已回退 10s'
fi
if [ "$stopping" -eq 0 ] && resolve_addr && start_vm; then
  if wait_health; then
    log 'VictoriaMetrics 已就绪'
  elif [ "$stopping" -eq 1 ]; then
    stop_vm
    exit 0
  elif ! kill -0 "$vm_pid" 2>/dev/null; then
    log 'VictoriaMetrics 启动失败（进程已退出），继续启动 Subdeck'
    wait "$vm_pid" 2>/dev/null || true
    vm_pid=
  else
    log 'VictoriaMetrics 未在 10 秒内就绪，继续启动 Subdeck'
  fi
fi

if [ "$stopping" -eq 1 ]; then
  exit 0
fi

"$@" &
node_pid=$!

while :; do
  if ! kill -0 "$node_pid" 2>/dev/null; then
    break
  fi
  if [ -n "$vm_pid" ] && ! kill -0 "$vm_pid" 2>/dev/null; then
    log 'VictoriaMetrics 已退出（不自动重启）'
    wait "$vm_pid" 2>/dev/null || true
    vm_pid=
  fi
  enforce_stop_deadline
  sleep 0.5
done

wait "$node_pid" 2>/dev/null
node_rc=$?
stop_vm
exit "$node_rc"

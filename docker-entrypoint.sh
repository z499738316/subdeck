#!/bin/sh
set -e

# 以 root 启动时，先确保数据目录可写，再降权为 node 运行应用。
# 这样绑定挂载的 ./data 即使由 root 创建，也不会出现无法写库的问题。
# 两个分支最终都进入 subdeck-vm-start（PID 1 监督者）：默认启动内置
# VictoriaMetrics，VM_ENABLED=0 时直接 exec 原命令。
#
# root 分支会对 DATA_DIR 执行递归 chown、对 PROXY_SOCKET 执行 rm，因此先做
# 白名单校验，再做任何目录/文件变更：
# - DATA_DIR 默认只允许 /data（可用 SUB_DECK_DATA_ROOTS 覆盖为冒号分隔的绝对根）；
# - PROXY_SOCKET 默认只允许 /run/subdeck-proxy 下的文件名
#   （可用 SUB_DECK_PROXY_SOCKET_DIRS 覆盖），且不得位于 DATA_DIR 内；
# - 拒绝根目录、相对路径、. / .. 段、重复或结尾 /，以及解析后逃出允许根的符号链接；
#   允许根或目标解析后为 / 时同样拒绝（否则 path_within 将放行任意绝对路径）。
# 非法值直接退出（不打印完整值），避免误改宿主/容器路径。

fail() {
  echo "sub-deck-entrypoint: $1" >&2
  exit 1
}

validate_absolute() { # $1=值 $2=错误前缀
  value=$1
  label=$2
  case "$value" in
    /*) ;;
    *) fail "$label 必须是绝对路径" ;;
  esac
  case "$value" in
    /) fail "$label 不能是根目录" ;;
    */) fail "$label 不能以 / 结尾" ;;
    *//*) fail "$label 不能包含重复的 /" ;;
  esac
  case "$value" in
    *[\*\?\[]*) fail "$label 含不允许的通配字符" ;;
  esac
  case "$value" in
    */.|*/./*|*..|*/../*)
      fail "$label 不能包含 . 或 .. 路径段"
      ;;
  esac
}

validate_roots() { # $1=冒号分隔的根 $2=错误前缀
  roots=$1
  label=$2
  old_ifs=$IFS
  IFS=:
  for root in $roots; do
    IFS=$old_ifs
    [ -n "$root" ] || fail "$label 不能包含空路径"
    validate_absolute "$root" "$label"
    IFS=:
  done
  IFS=$old_ifs
}

is_under_roots() { # $1=路径 $2=冒号分隔的根
  value=$1
  roots=$2
  old_ifs=$IFS
  IFS=:
  for root in $roots; do
    case "$value" in
      "$root"|"$root"/*)
        IFS=$old_ifs
        return 0
        ;;
    esac
  done
  IFS=$old_ifs
  return 1
}

path_within() { # $1=路径 $2=根（含相等；根为 / 时任意绝对路径都在其内）
  if [ "$2" = "/" ]; then
    case "$1" in
      /*) return 0 ;;
    esac
    return 1
  fi
  case "$1" in
    "$2"|"$2"/*) return 0 ;;
  esac
  return 1
}

resolved_root() { # $1=根；存在时取 realpath，不存在时原样返回
  if [ -e "$1" ]; then
    realpath "$1"
  else
    printf '%s\n' "$1"
  fi
}

assert_roots_not_root() { # $1=冒号分隔的根 $2=错误前缀：允许根解析后不得为 /
  roots=$1
  label=$2
  old_ifs=$IFS
  IFS=:
  for root in $roots; do
    IFS=$old_ifs
    root_resolved=$(resolved_root "$root") || fail "$label 允许根解析失败"
    if [ "$root_resolved" = "/" ]; then
      fail "$label 允许根不能解析为根目录"
    fi
    IFS=:
  done
  IFS=$old_ifs
}

check_creation_ancestor() { # $1=目标 $2=根列表 $3=错误前缀
  target=$1
  roots=$2
  label=$3
  probe=$target
  while [ ! -e "$probe" ]; do
    probe=$(dirname "$probe")
  done
  resolved_probe=$(realpath "$probe") || fail "$label 父路径解析失败"
  old_ifs=$IFS
  IFS=:
  ok=1
  for root in $roots; do
    IFS=$old_ifs
    root_resolved=$(resolved_root "$root") || fail "$label 允许根解析失败"
    if path_within "$resolved_probe" "$root_resolved" ||
      path_within "$root_resolved" "$resolved_probe"; then
      ok=0
      IFS=:
      break
    fi
    IFS=:
  done
  IFS=$old_ifs
  [ "$ok" = "0" ] || fail "$label 父路径不在允许根下"
}

assert_under_resolved_roots() { # $1=路径 $2=根列表 $3=错误文案
  value=$1
  roots=$2
  message=$3
  old_ifs=$IFS
  IFS=:
  ok=1
  for root in $roots; do
    IFS=$old_ifs
    root_resolved=$(resolved_root "$root") || fail "$message"
    if path_within "$value" "$root_resolved"; then
      ok=0
      IFS=:
      break
    fi
    IFS=:
  done
  IFS=$old_ifs
  [ "$ok" = "0" ] || fail "$message"
}

if [ "$(id -u)" = "0" ]; then
  data_dir="${DATA_DIR:-/data}"
  data_roots="${SUB_DECK_DATA_ROOTS:-/data}"
  proxy_socket="${PROXY_SOCKET:-}"
  proxy_roots="${SUB_DECK_PROXY_SOCKET_DIRS:-/run/subdeck-proxy}"

  validate_roots "$data_roots" "SUB_DECK_DATA_ROOTS"
  validate_roots "$proxy_roots" "SUB_DECK_PROXY_SOCKET_DIRS"
  # 允许根若是指向 / 的符号链接，path_within 会把任意绝对路径视为在根内；
  # 必须在任何 mkdir/chown/rm 之前拒绝（错误只报标签，不打印路径值）。
  assert_roots_not_root "$data_roots" "SUB_DECK_DATA_ROOTS"
  assert_roots_not_root "$proxy_roots" "SUB_DECK_PROXY_SOCKET_DIRS"
  validate_absolute "$data_dir" "DATA_DIR"
  is_under_roots "$data_dir" "$data_roots" || fail "DATA_DIR 不在允许根下"
  # 先校验目标路径上已存在的最近一级父目录，再 mkdir，最后对创建后的真实路径复查：
  # 父目录若是指向允许根之外的符号链接，必须在创建任何目录之前失败。
  check_creation_ancestor "$data_dir" "$data_roots" "DATA_DIR"

  if [ -n "$proxy_socket" ]; then
    validate_absolute "$proxy_socket" "PROXY_SOCKET"
    socket_dir=$(dirname "$proxy_socket")
    socket_base=$(basename "$proxy_socket")
    is_under_roots "$socket_dir" "$proxy_roots" || fail "PROXY_SOCKET 目录不在允许根下"
    case "$socket_base" in
      ''|.|..|*[!A-Za-z0-9._-]*)
        fail "PROXY_SOCKET 文件名只允许字母、数字、点、下划线、连字符"
        ;;
    esac
    case "$proxy_socket" in
      "$data_dir"|"$data_dir"/*) fail "PROXY_SOCKET 不能位于 DATA_DIR 下" ;;
    esac
    check_creation_ancestor "$socket_dir" "$proxy_roots" "PROXY_SOCKET"
  fi

  mkdir -p "$data_dir"
  resolved_data=$(realpath "$data_dir") || fail "DATA_DIR 真实路径解析失败"
  if [ "$resolved_data" = "/" ]; then
    fail "DATA_DIR 真实路径不能是根目录"
  fi
  assert_under_resolved_roots "$resolved_data" "$data_roots" "DATA_DIR 真实路径不在允许根下"
  chown -R node:node "$resolved_data" 2>/dev/null || true

  # 反向代理专用 Unix socket：目录归 node 所有（应用要在这里创建 socket），
  # socket 文件本身由应用设为 0666，让 nginx worker（可能是其他用户）也能连接。
  if [ -n "$proxy_socket" ]; then
    mkdir -p "$socket_dir"
    resolved_socket_dir=$(realpath "$socket_dir") || fail "PROXY_SOCKET 目录真实路径解析失败"
    if [ "$resolved_socket_dir" = "/" ]; then
      fail "PROXY_SOCKET 目录真实路径不能是根目录"
    fi
    assert_under_resolved_roots "$resolved_socket_dir" "$proxy_roots" "PROXY_SOCKET 真实目录不在允许根下"
    case "$resolved_socket_dir" in
      "$resolved_data"|"$resolved_data"/*) fail "PROXY_SOCKET 不能位于 DATA_DIR 下" ;;
    esac
    chown node:node "$resolved_socket_dir" 2>/dev/null || true
    chmod 0755 "$resolved_socket_dir" 2>/dev/null || true
    rm -f "$resolved_socket_dir/$socket_base"
  fi
  export HOME=/home/node
  exec su-exec node /usr/local/bin/subdeck-vm-start "$@"
fi

exec /usr/local/bin/subdeck-vm-start "$@"

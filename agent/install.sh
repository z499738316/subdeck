#!/bin/sh
# Sub-Deck host agent installer / uninstaller.
# POSIX sh and busybox compatible: no dynamic code execution, no reading config files as code,
# no package installs.
set -eu
umask 077

PROG=subdeck-agent
CONFIG_DIR=/etc/subdeck-agent
CONFIG_FILE=$CONFIG_DIR/config
BIN_DIR=/usr/local/lib/subdeck-agent
BIN_PATH=$BIN_DIR/$PROG
SYSTEMD_UNIT=/etc/systemd/system/$PROG.service
SYSTEMD_TIMER=/etc/systemd/system/$PROG.timer
PROCD_INIT=/etc/init.d/$PROG
CRON_D=/etc/cron.d/$PROG
LOCK_FILE=/run/$PROG.lock
DEFAULT_PING_TARGET=223.5.5.5
CRON_MARKER='# subdeck-agent'

BASE=''
VERSION=''
PING=''
SCHEDULER=''
SCHED_ACTUAL=''
ARCH=''
SYSTEM=''
DL_TOOL=''
HASH_TOOL=''
ASSET_DIR=''
SUMS_FILE=''
BIN_FILE=''
OFFLINE_DIR=''
TOKEN=''
TMP_ROOT=${TMPDIR:-/tmp}
TMP_ROOT=${TMP_ROOT%/}
TMP_DIR=''
EXEC_DIR=''
CREATED_BIN_DIR=0
BUILD_VERSION=''

say() { printf '%s\n' "$*"; }
warn() { printf '%s\n' "$*" >&2; }
fail() { warn "错误：$*"; exit 1; }

usage() {
  say "用法：sh install.sh [--uninstall]"
  say "安装输入：SUBDECK_AGENT_BASE_URL / SUBDECK_AGENT_VERSION / 可选 SUBDECK_AGENT_PING_TARGET / 可选 SUBDECK_AGENT_SCHEDULER"
  say "token 通过标准输入传入。"
}

cleanup_tmp() {
  if [ -n "$EXEC_DIR" ]; then
    rm -rf "$EXEC_DIR"
    EXEC_DIR=''
  fi
  if [ -n "$TMP_DIR" ]; then
    case "$TMP_DIR" in
      "$TMP_ROOT"/subdeck-agent-install.*) rm -rf "$TMP_DIR" ;;
    esac
  fi
  if [ "$CREATED_BIN_DIR" -eq 1 ] && [ -n "$BIN_DIR" ] && [ -d "$BIN_DIR" ] && [ ! -L "$BIN_DIR" ]; then
    rmdir "$BIN_DIR" 2>/dev/null || :
  fi
}
trap cleanup_tmp EXIT HUP INT TERM

create_tmp() {
  TMP_DIR=$(mktemp -d "$TMP_ROOT/subdeck-agent-install.XXXXXX") || fail "无法创建临时目录"
}

is_ipv6() {
  value=$1
  [ "${#value}" -le 45 ] || return 1
  case "$value" in
    *[!0-9A-Fa-f:.]*) return 1 ;;
  esac
  case "$value" in
    *:::*) return 1 ;;
  esac
  colons=$(printf '%s' "$value" | tr -cd ':' | wc -c)
  colons=${colons##* }
  [ "$colons" -ge 2 ] || return 1
  case "$value" in
    :*) if [ "${value#::}" = "$value" ]; then return 1; fi ;;
  esac
  case "$value" in
    *:) if [ "${value%::}" = "$value" ]; then return 1; fi ;;
  esac
  return 0
}

validate_token() {
  case "$TOKEN" in
    hk_*) ;;
    *) fail "token 格式无效" ;;
  esac
  suffix=${TOKEN#hk_}
  [ -n "$suffix" ] || fail "token 格式无效"
  [ "${#suffix}" -ge 32 ] || fail "token 长度不足"
  [ "${#TOKEN}" -le 256 ] || fail "token 过长"
  case "$suffix" in
    *[!A-Za-z0-9]*) fail "token 含非法字符" ;;
  esac
}

validate_inputs() {
  BASE=${SUBDECK_AGENT_BASE_URL:-}
  case "$BASE" in
    https://*) ;;
    http://*)
      fail "安装必须通过 HTTPS 进行（当前为 HTTP）；请改用 HTTPS 基地址重新复制安装命令" ;;
    *)
      fail "SUBDECK_AGENT_BASE_URL 必须是 https URL" ;;
  esac
  [ "${#BASE}" -le 2000 ] || fail "SUBDECK_AGENT_BASE_URL 过长"
  stripped=$(printf '%s' "$BASE" | tr -d '][A-Za-z0-9._~:/@%+-')
  [ -z "$stripped" ] || fail "SUBDECK_AGENT_BASE_URL 含非法字符"
  case "$BASE" in
    *..*) fail "SUBDECK_AGENT_BASE_URL 含非法路径" ;;
  esac
  remainder=${BASE#*://}
  [ -n "$remainder" ] || fail "SUBDECK_AGENT_BASE_URL 缺少主机"
  case "$remainder" in
    /*) fail "SUBDECK_AGENT_BASE_URL 缺少主机" ;;
  esac
  host=${remainder%%/*}
  [ -n "$host" ] || fail "SUBDECK_AGENT_BASE_URL 缺少主机"
  case "$host" in
    *@*) fail "SUBDECK_AGENT_BASE_URL 不能包含用户信息" ;;
  esac
  while [ "${BASE%/}" != "$BASE" ]; do BASE=${BASE%/}; done

  VERSION=${SUBDECK_AGENT_VERSION:-}
  [ -n "$VERSION" ] || fail "缺少 SUBDECK_AGENT_VERSION"
  [ "${#VERSION}" -le 32 ] || fail "SUBDECK_AGENT_VERSION 过长"
  major=${VERSION%%.*}
  rest=${VERSION#*.}
  [ "$rest" != "$VERSION" ] || fail "SUBDECK_AGENT_VERSION 必须是 x.y.z"
  minor=${rest%%.*}
  patch=${rest#*.}
  [ "$patch" != "$rest" ] || fail "SUBDECK_AGENT_VERSION 必须是 x.y.z"
  case "$patch" in
    *.*) fail "SUBDECK_AGENT_VERSION 必须是 x.y.z" ;;
  esac
  for part in "$major" "$minor" "$patch"; do
    case "$part" in
      ''|*[!0-9]*) fail "SUBDECK_AGENT_VERSION 必须是 x.y.z" ;;
    esac
  done

  PING=${SUBDECK_AGENT_PING_TARGET:-$DEFAULT_PING_TARGET}
  [ -n "$PING" ] || fail "SUBDECK_AGENT_PING_TARGET 为空"
  [ "${#PING}" -le 255 ] || fail "SUBDECK_AGENT_PING_TARGET 过长"
  case "$PING" in
    -*|*://*) fail "SUBDECK_AGENT_PING_TARGET 不能是 URL 或以 - 开头" ;;
  esac
  case "$PING" in
    *[!A-Za-z0-9.:-]*) fail "SUBDECK_AGENT_PING_TARGET 含非法字符" ;;
  esac
  case "$PING" in
    *:*) is_ipv6 "$PING" || fail "SUBDECK_AGENT_PING_TARGET 端口/格式无效" ;;
  esac

  SCHEDULER=${SUBDECK_AGENT_SCHEDULER:-auto}
  case "$SCHEDULER" in
    auto|systemd|procd|cron) ;;
    *) fail "SUBDECK_AGENT_SCHEDULER 取值无效" ;;
  esac

  validate_token
}

read_os_id() {
  file=$1
  [ -f "$file" ] || { printf ''; return 0; }
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
      ID=*)
        value=${line#ID=}
        case "$value" in
          \"*\") value=${value#\"}; value=${value%\"} ;;
          \'*\') value=${value#\'}; value=${value%\'} ;;
        esac
        printf '%s' "$value" | tr 'A-Z' 'a-z'
        return 0
        ;;
    esac
  done < "$file"
  printf ''
}

detect_system() {
  kernel=$(uname -s 2>/dev/null) || fail "无法识别操作系统"
  [ "$kernel" = "Linux" ] || fail "仅支持 Linux（当前：$kernel）"
  machine=$(uname -m 2>/dev/null) || fail "无法识别架构"
  case "$machine" in
    x86_64|amd64) ARCH=linux-amd64 ;;
    aarch64|arm64) ARCH=linux-arm64 ;;
    *) fail "不支持的架构：$machine（仅支持 x86_64/aarch64）" ;;
  esac

  if [ -f /etc/openwrt_release ] || [ -f /etc/openwrt_version ]; then
    SYSTEM=openwrt
  elif [ -f /etc/synoinfo.conf ]; then
    SYSTEM=dsm
  else
    os_id=$(read_os_id /etc/os-release)
    if [ -z "$os_id" ]; then os_id=$(read_os_id /usr/lib/os-release); fi
    case "$os_id" in
      debian|ubuntu|centos) SYSTEM=systemd ;;
      *) fail "不支持的系统（仅支持 Debian/Ubuntu/CentOS/OpenWrt/DSM）" ;;
    esac
  fi

  if [ "$SYSTEM" = systemd ]; then
    command -v systemctl >/dev/null 2>&1 || fail "未找到 systemctl，拒绝安装"
    [ -d /run/systemd/system ] || fail "systemd 未运行，拒绝安装"
  fi
}

procd_available() {
  [ -x /sbin/procd ] && [ -x /etc/rc.common ] && [ -d /etc/init.d ]
}

choose_scheduler() {
  case "$SYSTEM" in
    systemd)
      case "$SCHEDULER" in
        auto|systemd) SCHED_ACTUAL=systemd ;;
        *) fail "该系统只支持 systemd 调度" ;;
      esac
      ;;
    dsm)
      case "$SCHEDULER" in
        auto|cron) SCHED_ACTUAL=cron ;;
        *) fail "DSM 只支持 cron 调度" ;;
      esac
      ;;
    openwrt)
      case "$SCHEDULER" in
        cron) SCHED_ACTUAL=cron ;;
        procd) if procd_available; then SCHED_ACTUAL=procd; else SCHED_ACTUAL=cron; fi ;;
        auto) if procd_available; then SCHED_ACTUAL=procd; else SCHED_ACTUAL=cron; fi ;;
        systemd) fail "OpenWrt 不支持 systemd 调度" ;;
      esac
      ;;
  esac
  if [ "$SCHED_ACTUAL" = cron ]; then
    if ! command -v crontab >/dev/null 2>&1 && [ ! -d /etc/cron.d ]; then
      fail "cron 不可用，拒绝安装"
    fi
  fi
}

detect_tools() {
  DL_TOOL=''
  if [ -z "$OFFLINE_DIR" ]; then
    if command -v curl >/dev/null 2>&1; then
      # 证明当前 curl 接受强制 HTTPS 与禁重定向参数，不能证明则拒绝降级。
      if curl --proto '=https' --proto-redir '=https' --max-redirs 0 --version >/dev/null 2>&1; then
        DL_TOOL=curl
      fi
    fi
    if [ -z "$DL_TOOL" ] && command -v wget >/dev/null 2>&1; then
      # GNU wget 的显式 HTTPS-only 与禁重定向；busybox wget 不具备这些能力。
      if wget --https-only --max-redirect=0 --version >/dev/null 2>&1 &&
        wget --help 2>&1 | grep -q -- '--https-only'; then
        DL_TOOL=wget
      fi
    fi
    if [ -z "$DL_TOOL" ]; then
      if command -v uclient-fetch >/dev/null 2>&1; then
        fail "当前 uclient-fetch 无法证明强制 HTTPS 证书校验与禁重定向能力，拒绝安装；请安装 curl 或 GNU wget 后重试"
      elif command -v wget >/dev/null 2>&1; then
        fail "当前 wget 不支持 --https-only/--max-redirect（如 busybox wget），无法保证 HTTPS 证书校验与禁重定向，拒绝安装；请安装 curl 或 GNU wget 后重试"
      elif command -v curl >/dev/null 2>&1; then
        fail "当前 curl 版本过旧，不支持 --proto/--max-redirs，无法保证强制 HTTPS，拒绝安装；请升级 curl"
      fi
      fail "缺少下载工具（需要 curl 或支持 --https-only 的 GNU wget）"
    fi
  fi
  HASH_TOOL=''
  if command -v sha256sum >/dev/null 2>&1; then
    HASH_TOOL=sha256sum
  elif command -v openssl >/dev/null 2>&1; then
    HASH_TOOL=openssl
  else
    fail "缺少 sha256sum 或 openssl，拒绝在无校验的情况下安装"
  fi
}

# 离线安装包：仅当脚本自身首部带显式离线包标记时启用本地安装。
# - 离线包由服务端生成，首部写入 `# SUBDECK_AGENT_OFFLINE_PACKAGE=1` 注释与同名变量；
# - 在线 .sh 首部写入 SUBDECK_AGENT_ONLINE_ONLY=1，公开 install.sh 两者都没有；
# - 因此即使同目录被他人放入 SHA256SUMS 与同名二进制，在线脚本也一律回到
#   Subdeck 下载，不会信任同目录清单；仅靠环境变量也无法伪造离线模式。
# 检测发生在写入任何系统文件之前。
detect_offline() {
  OFFLINE_DIR=''
  case "${SUBDECK_AGENT_OFFLINE_PACKAGE:-}" in
    1) ;;
    *) return 0 ;;
  esac
  case "${SUBDECK_AGENT_ONLINE_ONLY:-}" in
    '') ;;
    *) return 0 ;;
  esac
  [ -f "$0" ] || return 0
  if ! sed -n '1,5p' "$0" 2>/dev/null | grep -qx '# SUBDECK_AGENT_OFFLINE_PACKAGE=1'; then
    return 0
  fi
  script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" 2>/dev/null && pwd) || return 0
  [ -f "$script_dir/SHA256SUMS" ] || return 0
  [ -s "$script_dir/$ARCH" ] || return 0
  OFFLINE_DIR=$script_dir
}

download() {
  url=$1
  output=$2
  case "$url" in
    https://*) ;;
    *) fail "拒绝非 HTTPS 下载：安装文件必须通过 HTTPS 获取" ;;
  esac
  case "$DL_TOOL" in
    curl)
      curl -fsSL --proto '=https' --proto-redir '=https' --max-redirs 0 \
        --max-time 120 -o "$output" "$url"
      ;;
    wget)
      wget -q -T 120 --https-only --max-redirect=0 -O "$output" "$url"
      ;;
  esac
}

sha256_of() {
  file=$1
  if [ "$HASH_TOOL" = sha256sum ]; then
    sha256sum "$file" | { read -r digest rest; printf '%s' "$digest"; }
  else
    openssl dgst -sha256 -r "$file" | { read -r digest rest; printf '%s' "$digest"; }
  fi
}

manifest_hash() {
  sums=$1
  name=$2
  [ -f "$sums" ] || return 1
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
      *"  $name")
        digest=${line%% *}
        [ "${#digest}" -eq 64 ] || return 1
        case "$digest" in
          *[!0-9a-f]*) return 1 ;;
        esac
        printf '%s' "$digest"
        return 0
        ;;
    esac
  done < "$sums"
  return 1
}

manifest_has_name() {
  sums=$1
  name=$2
  [ -f "$sums" ] || return 1
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
      *"  $name") return 0 ;;
    esac
  done < "$sums"
  return 1
}

fetch_assets() {
  candidate="${BASE}/api/v1/host/agent/${VERSION}"
  rm -f "$TMP_DIR/SHA256SUMS" "$TMP_DIR/$ARCH" "$TMP_DIR/expected"
  download "$candidate/SHA256SUMS" "$TMP_DIR/SHA256SUMS" || return 1
  [ -s "$TMP_DIR/SHA256SUMS" ] || return 1
  SUMS_FILE=$TMP_DIR/SHA256SUMS
  BIN_FILE=$TMP_DIR/$ARCH
  manifest_has_name "$SUMS_FILE" "install.sh" || return 1
  manifest_has_name "$SUMS_FILE" "$ARCH" || return 1
  manifest_hash "$SUMS_FILE" "$ARCH" > "$TMP_DIR/expected" || return 1
  download "$candidate/$ARCH" "$BIN_FILE" || return 1
  [ -s "$BIN_FILE" ] || return 1
  ASSET_DIR=$candidate
  return 0
}

# 离线包：只读取本地清单与产物；清单必须覆盖 install.sh 与当前架构，
# 任一项缺失/为空在校验阶段失败，此时尚未写入任何系统文件。
prepare_assets() {
  if [ -n "$OFFLINE_DIR" ]; then
    SUMS_FILE=$OFFLINE_DIR/SHA256SUMS
    BIN_FILE=$OFFLINE_DIR/$ARCH
    [ -s "$SUMS_FILE" ] || return 1
    [ -s "$BIN_FILE" ] || return 1
    ASSET_DIR=$OFFLINE_DIR
    manifest_has_name "$SUMS_FILE" "install.sh" || return 1
    manifest_has_name "$SUMS_FILE" "$ARCH" || return 1
    manifest_hash "$SUMS_FILE" "$ARCH" > "$TMP_DIR/expected" || return 1
    return 0
  fi
  fetch_assets
}

verify_self() {
  # 生成脚本（.sh 下载 / 离线包）的内容与版本化 install.sh 不同；离线包按
  # 包内清单校验自身，在线 .sh 的自校验不适用，仍强制校验清单与二进制。
  if [ -n "$OFFLINE_DIR" ]; then
    [ -f "$0" ] || fail "无法校验安装脚本自身（必须以文件方式执行）"
    expected=$(manifest_hash "$SUMS_FILE" "install.sh") || fail "SHA256SUMS 缺少安装脚本条目"
    actual=$(sha256_of "$0") || fail "无法计算安装脚本哈希"
    [ "$expected" = "$actual" ] || fail "安装脚本校验失败，拒绝继续"
    return 0
  fi
  if [ -n "${SUBDECK_AGENT_GENERATED:-}" ]; then
    return 0
  fi
  [ -f "$0" ] || fail "无法校验安装脚本自身（必须以文件方式执行）"
  expected=$(manifest_hash "$SUMS_FILE" "install.sh") || fail "SHA256SUMS 缺少安装脚本条目"
  actual=$(sha256_of "$0") || fail "无法计算安装脚本哈希"
  [ "$expected" = "$actual" ] || fail "安装脚本校验失败，拒绝继续"
}

#
# 临时目录 noexec 兼容（群晖 /tmp 等）：
# - 二进制已通过 SHA-256 后，若无法从 TMP_DIR 执行，先用私有探针判断是否 noexec；
# - noexec 时在安装目录（优先）或 /var/tmp、/dev/shm 上创建 root 私有可执行目录，
#   复制同一份已校验二进制完成版本校验与安装，退出时清理；
# - 都不行则输出 noexec + TMPDIR 重试指引并非零退出，不写采集器/配置/调度；
# - 不跟随符号链接，目录 700、文件 700；只复制二进制，不复制 token。
dir_is_executable() {
  probe_dir=$1
  [ -d "$probe_dir" ] || return 1
  [ ! -L "$probe_dir" ] || return 1
  probe_file=$probe_dir/.subdeck-exec-probe.$$
  ( umask 077; printf '%s\n' '#!/bin/sh' 'exit 0' > "$probe_file" ) 2>/dev/null || {
    rm -f "$probe_file"
    return 1
  }
  chmod 700 "$probe_file" 2>/dev/null || {
    rm -f "$probe_file"
    return 1
  }
  probe_rc=0
  "$probe_file" >/dev/null 2>&1 || probe_rc=$?
  rm -f "$probe_file"
  [ "$probe_rc" -eq 0 ]
}

ensure_bin_dir() {
  [ ! -L "$BIN_DIR" ] || return 1
  if [ ! -d "$BIN_DIR" ]; then
    mkdir -p "$BIN_DIR" || return 1
    CREATED_BIN_DIR=1
  fi
  return 0
}

try_exec_copy() {
  exec_parent=$1
  [ -d "$exec_parent" ] || return 1
  [ ! -L "$exec_parent" ] || return 1
  [ ! -L "$BIN_FILE" ] || return 1
  exec_tmp=$(mktemp -d "$exec_parent/.subdeck-agent-exec.XXXXXX" 2>/dev/null) || return 1
  EXEC_DIR=$exec_tmp
  if ! chmod 700 "$exec_tmp" 2>/dev/null; then
    rm -rf "$EXEC_DIR"
    EXEC_DIR=''
    return 1
  fi
  exec_bin=$exec_tmp/$ARCH
  if ! cp "$BIN_FILE" "$exec_bin" 2>/dev/null || [ -L "$exec_bin" ]; then
    rm -rf "$EXEC_DIR"
    EXEC_DIR=''
    return 1
  fi
  if ! chmod 700 "$exec_bin" 2>/dev/null; then
    rm -rf "$EXEC_DIR"
    EXEC_DIR=''
    return 1
  fi
  if BUILD_VERSION=$("$exec_bin" --version 2>/dev/null); then
    BIN_FILE=$exec_bin
    return 0
  fi
  rm -rf "$EXEC_DIR"
  EXEC_DIR=''
  return 1
}

switch_exec_dir() {
  ensure_bin_dir || return 1
  if try_exec_copy "$BIN_DIR"; then return 0; fi
  for exec_parent in /var/tmp /dev/shm; do
    if [ -d "$exec_parent" ] && [ ! -L "$exec_parent" ] && try_exec_copy "$exec_parent"; then
      return 0
    fi
  done
  return 1
}

handle_unexecutable_binary() {
  # 临时目录本身可执行却仍跑不起来：不是 noexec，保留原失败语义。
  if dir_is_executable "$TMP_DIR"; then
    fail "采集器二进制无法执行（$ARCH）"
  fi
  warn "临时目录不可执行（noexec）：$TMP_DIR"
  if switch_exec_dir; then
    warn "已改用私有可执行目录完成校验与安装（退出时清理）"
    return 0
  fi
  warn "临时目录不可执行（noexec），且未能在私有可执行目录中运行采集器二进制（$ARCH）。"
  warn "请确认目标架构与产物匹配，或将 TMPDIR 指向可写且可执行的目录后重试，例如 /var/tmp："
  warn "  root 直接执行：TMPDIR=/var/tmp sh <安装脚本或安装命令>"
  warn "  使用 sudo：sudo env TMPDIR=/var/tmp sh <安装脚本或安装命令>"
  fail "临时目录不可执行（noexec），未写入采集器二进制、配置或调度"
}

verify_binary() {
  expected=$(cat "$TMP_DIR/expected")
  actual=$(sha256_of "$BIN_FILE") || fail "无法计算二进制哈希（$ARCH）"
  [ "$expected" = "$actual" ] || fail "采集器二进制校验失败（$ARCH），拒绝安装"
  chmod 755 "$BIN_FILE" || fail "无法设置二进制权限"
  BUILD_VERSION=''
  if BUILD_VERSION=$("$BIN_FILE" --version 2>/dev/null); then
    [ "$BUILD_VERSION" = "$VERSION" ] || fail "采集器版本与请求版本不一致（$ARCH），拒绝安装"
    return 0
  fi
  handle_unexecutable_binary
  [ "$BUILD_VERSION" = "$VERSION" ] || fail "采集器版本与请求版本不一致（$ARCH），拒绝安装"
}

check_target_paths() {
  if [ -L "$BIN_DIR" ]; then fail "安装目录是符号链接，拒绝安装"; fi
  if [ -L "$BIN_PATH" ]; then fail "采集器路径是符号链接，拒绝安装"; fi
  if [ -L "$CONFIG_DIR" ]; then fail "配置目录是符号链接，拒绝安装"; fi
  if [ -L "$CONFIG_FILE" ]; then fail "配置文件是符号链接，拒绝安装"; fi
}

install_files() {
  mkdir -p "$BIN_DIR" || return 1
  chmod 755 "$BIN_DIR" || return 1
  cp "$BIN_FILE" "$BIN_DIR/.$PROG.new" || return 1
  chmod 755 "$BIN_DIR/.$PROG.new" || return 1
  mv -f "$BIN_DIR/.$PROG.new" "$BIN_PATH" || return 1
  mkdir -p "$CONFIG_DIR" || return 1
  chmod 755 "$CONFIG_DIR" || return 1
  ( umask 077; printf 'base=%s\ntoken=%s\ninterval=60\nping_target=%s\n' \
      "$BASE" "$TOKEN" "$PING" > "$CONFIG_DIR/.config.new" ) || return 1
  chmod 600 "$CONFIG_DIR/.config.new" || return 1
  mv -f "$CONFIG_DIR/.config.new" "$CONFIG_FILE" || return 1
  chmod 600 "$CONFIG_FILE" || return 1
  return 0
}

remove_systemd_schedule() {
  if [ -f "$SYSTEMD_TIMER" ] || [ -f "$SYSTEMD_UNIT" ]; then
    if command -v systemctl >/dev/null 2>&1; then
      systemctl disable --now "$PROG.timer" >/dev/null 2>&1 || :
      systemctl stop "$PROG.service" >/dev/null 2>&1 || :
    fi
    rm -f "$SYSTEMD_TIMER" "$SYSTEMD_UNIT"
    if command -v systemctl >/dev/null 2>&1; then
      systemctl daemon-reload >/dev/null 2>&1 || :
    fi
  fi
  return 0
}

remove_procd_schedule() {
  if [ -f "$PROCD_INIT" ]; then
    if [ -x "$PROCD_INIT" ]; then
      "$PROCD_INIT" stop >/dev/null 2>&1 || :
      "$PROCD_INIT" disable >/dev/null 2>&1 || :
    fi
    rm -f "$PROCD_INIT"
  fi
  return 0
}

remove_cron_schedule() {
  rm -f "$CRON_D"
  if command -v crontab >/dev/null 2>&1 && [ -n "$TMP_DIR" ]; then
    current="$TMP_DIR/crontab.current"
    filtered="$TMP_DIR/crontab.filtered"
    if crontab -l > "$current" 2>/dev/null; then
      if grep -q -F "$CRON_MARKER" "$current"; then
        grep -v -F "$CRON_MARKER" "$current" > "$filtered" 2>/dev/null || : > "$filtered"
        crontab "$filtered" >/dev/null 2>&1 || :
      fi
    fi
  fi
  return 0
}

install_systemd_schedule() {
  mkdir -p /etc/systemd/system || return 1
  cat > "$SYSTEMD_UNIT" <<EOF
[Unit]
Description=Sub-Deck host agent (one-shot report)

[Service]
Type=oneshot
ExecStart=$BIN_PATH --once
EOF
  cat > "$SYSTEMD_TIMER" <<EOF
[Unit]
Description=Sub-Deck host agent timer

[Timer]
OnBootSec=30s
OnUnitActiveSec=60s

[Install]
WantedBy=timers.target
EOF
  chmod 644 "$SYSTEMD_UNIT" "$SYSTEMD_TIMER" || return 1
  systemctl daemon-reload || return 1
  systemctl enable --now "$PROG.timer" || return 1
  return 0
}

install_procd_schedule() {
  cat > "$PROCD_INIT" <<'EOF'
#!/bin/sh /etc/rc.common
USE_PROCD=1
START=95
STOP=10

start_service() {
	procd_open_instance
	procd_set_param command /usr/local/lib/subdeck-agent/subdeck-agent --loop
	procd_set_param respawn 3600 5 5
	procd_set_param stdout 1
	procd_set_param stderr 1
	procd_close_instance
}
EOF
  chmod 755 "$PROCD_INIT" || return 1
  "$PROCD_INIT" enable || return 1
  "$PROCD_INIT" restart >/dev/null 2>&1 || "$PROCD_INIT" start || return 1
  return 0
}

install_cron_schedule() {
  if [ -d /etc/cron.d ]; then
    {
      printf '%s\n' 'SHELL=/bin/sh'
      printf '%s\n' 'PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'
      printf '%s\n' "* * * * * root $BIN_PATH --once $CRON_MARKER"
    } > "$CRON_D" || return 1
    chmod 644 "$CRON_D" || return 1
  else
    command -v crontab >/dev/null 2>&1 || return 1
    current="$TMP_DIR/crontab.current"
    filtered="$TMP_DIR/crontab.filtered"
    if crontab -l > "$current" 2>/dev/null; then :; else : > "$current"; fi
    grep -v -F "$CRON_MARKER" "$current" > "$filtered" 2>/dev/null || : > "$filtered"
    printf '%s\n' "* * * * * $BIN_PATH --once $CRON_MARKER" >> "$filtered"
    crontab "$filtered" || return 1
  fi
  if [ -x /etc/init.d/cron ]; then
    /etc/init.d/cron restart >/dev/null 2>&1 || /etc/init.d/cron start >/dev/null 2>&1 || :
  elif command -v service >/dev/null 2>&1; then
    service cron restart >/dev/null 2>&1 || service crond restart >/dev/null 2>&1 || :
  fi
  return 0
}

install_schedule() {
  case "$SCHED_ACTUAL" in
    systemd)
      install_systemd_schedule || return 1
      remove_procd_schedule
      remove_cron_schedule
      ;;
    procd)
      if ! install_procd_schedule; then
        warn "procd 启动失败，改用 cron 兜底"
        "$PROCD_INIT" stop >/dev/null 2>&1 || :
        "$PROCD_INIT" disable >/dev/null 2>&1 || :
        rm -f "$PROCD_INIT"
        SCHED_ACTUAL=cron
        install_cron_schedule || return 1
        remove_systemd_schedule
        return 0
      fi
      remove_systemd_schedule
      remove_cron_schedule
      ;;
    cron)
      install_cron_schedule || return 1
      remove_systemd_schedule
      remove_procd_schedule
      ;;
  esac
  return 0
}

remove_previous_binary() {
  prev_path=$1
  if [ -L "$prev_path" ] || [ -f "$prev_path" ]; then
    rm -f "$prev_path" || :
  fi
}

remove_install_files() {
  rm -f "$CONFIG_DIR/.config.new" "$BIN_DIR/.$PROG.new"
  rm -f "$BIN_PATH" "$CONFIG_FILE" "$LOCK_FILE"
  remove_previous_binary "$BIN_PATH.prev"
  for prev_tmp in "$BIN_DIR"/.prev-*; do
    remove_previous_binary "$prev_tmp"
  done
  rmdir "$BIN_DIR" 2>/dev/null || :
  rmdir "$CONFIG_DIR" 2>/dev/null || :
}

cleanup_install() {
  remove_systemd_schedule
  remove_procd_schedule
  remove_cron_schedule
  remove_install_files
}

print_summary() {
  case "$SCHED_ACTUAL" in
    systemd) say "安装完成：调度方式 systemd（每 60 秒上报一次）" ;;
    procd) say "安装完成：调度方式 procd（每 60 秒上报一次）" ;;
    cron) say "安装完成：调度方式 cron（每 60 秒上报一次）" ;;
  esac
  say "配置文件：$CONFIG_FILE（权限 600）；延迟探测需要 root/CAP_NET_RAW，权限不足时显示「—」"
}

trial_report() {
  rc=0
  # 捕获试报输出：既要原样转给用户，也要识别采集器冻结的 429 行；
  # 429 与其他退出码 2 的失败共用退出码，只能按分类行区分。
  output=$("$BIN_PATH" --once 2>&1) || rc=$?
  if [ -n "$output" ]; then
    printf '%s\n' "$output" >&2
  fi
  case "$rc" in
    0) return 0 ;;
    3)
      cleanup_install
      warn "错误：token 无效或已轮换，本次安装已撤销；请在 Subdeck 重新复制安装命令"
      exit 3
      ;;
    4)
      warn "警告：试报被拒绝（可能时钟偏差），已保留调度；请校正 NTP/系统时间"
      return 4
      ;;
    *)
      # 锚定采集器固定诊断前缀（整行行首），避免服务端 error.message 内嵌
      # 「HTTP 429 上报过于频繁」等文本把 5xx/其他失败伪装成限流而跳过警告。
      if printf '%s\n' "$output" | grep -q '^subdeck-agent: report failed: HTTP 429 '; then
        warn "提示：试报被限流（429），已跳过试报；定时任务将在下一周期重试"
        return 2
      fi
      warn "警告：试报失败（网络或服务暂不可用），已保留调度，稍后将自动重试"
      return 2
      ;;
  esac
}

do_uninstall() {
  found=0
  for path in "$BIN_PATH" "$BIN_PATH.prev" "$CONFIG_FILE" "$SYSTEMD_UNIT" "$SYSTEMD_TIMER" "$PROCD_INIT" "$CRON_D"; do
    if [ -e "$path" ] || [ -L "$path" ]; then found=1; fi
  done
  for prev_tmp in "$BIN_DIR"/.prev-*; do
    if [ -f "$prev_tmp" ] || [ -L "$prev_tmp" ]; then found=1; fi
  done
  if command -v crontab >/dev/null 2>&1; then
    if crontab -l 2>/dev/null | grep -q -F "$CRON_MARKER"; then found=1; fi
  fi
  remove_systemd_schedule
  remove_procd_schedule
  remove_cron_schedule
  remove_install_files
  if [ "$found" -eq 0 ]; then
    say "未安装 subdeck-agent，无需卸载"
  else
    say "卸载完成"
  fi
}

run_install() {
  validate_inputs
  detect_system
  choose_scheduler
  detect_offline
  detect_tools
  check_target_paths
  create_tmp

  prepare_assets || fail "下载采集器产物或校验清单失败（请检查网络、系统时间与 CA 证书），未写入任何文件"
  verify_self
  verify_binary

  had_install=0
  if [ -x "$BIN_PATH" ] && [ -f "$CONFIG_FILE" ]; then had_install=1; fi

  if ! install_files; then
    if [ "$had_install" -eq 0 ]; then cleanup_install; fi
    fail "写入安装文件失败"
  fi

  if ! install_schedule; then
    if [ "$had_install" -eq 1 ]; then
      warn "调度配置失败；保留原有调度与安装文件，请稍后重试"
      exit 1
    fi
    cleanup_install
    fail "调度配置失败，本次安装已清理"
  fi

  trial_rc=0
  trial_report || trial_rc=$?
  print_summary
  exit "$trial_rc"
}

current_uid=$(id -u 2>/dev/null) || fail "无法确定当前用户（缺少 id 命令）"
case "$current_uid" in
  ''|*[!0-9]*) fail "无法确定当前用户" ;;
esac
if [ "$current_uid" -ne 0 ]; then
  if command -v sudo >/dev/null 2>&1; then
    # 生成脚本把 token 放在 shell 变量里；重执行时用 stdin 交给 root 进程，
    # 不放进 sudo 的 argv/环境。其余变量经 sudo env 显式转发。
    if [ -n "${SUBDECK_AGENT_TOKEN:-}" ]; then
      sudo_rc=0
      if [ -n "${SUBDECK_AGENT_PING_TARGET+x}" ]; then
        printf '%s' "$SUBDECK_AGENT_TOKEN" | sudo env \
          "SUBDECK_AGENT_BASE_URL=${SUBDECK_AGENT_BASE_URL:-}" \
          "SUBDECK_AGENT_VERSION=${SUBDECK_AGENT_VERSION:-}" \
          "SUBDECK_AGENT_PING_TARGET=${SUBDECK_AGENT_PING_TARGET}" \
          "SUBDECK_AGENT_SCHEDULER=${SUBDECK_AGENT_SCHEDULER:-auto}" \
          sh "$0" "$@" || sudo_rc=$?
      else
        printf '%s' "$SUBDECK_AGENT_TOKEN" | sudo env \
          "SUBDECK_AGENT_BASE_URL=${SUBDECK_AGENT_BASE_URL:-}" \
          "SUBDECK_AGENT_VERSION=${SUBDECK_AGENT_VERSION:-}" \
          "SUBDECK_AGENT_SCHEDULER=${SUBDECK_AGENT_SCHEDULER:-auto}" \
          sh "$0" "$@" || sudo_rc=$?
      fi
      exit "$sudo_rc"
    fi
    if [ -n "${SUBDECK_AGENT_PING_TARGET+x}" ]; then
      exec sudo env \
        "SUBDECK_AGENT_BASE_URL=${SUBDECK_AGENT_BASE_URL:-}" \
        "SUBDECK_AGENT_VERSION=${SUBDECK_AGENT_VERSION:-}" \
        "SUBDECK_AGENT_PING_TARGET=${SUBDECK_AGENT_PING_TARGET}" \
        "SUBDECK_AGENT_SCHEDULER=${SUBDECK_AGENT_SCHEDULER:-auto}" \
        sh "$0" "$@"
    else
      exec sudo env \
        "SUBDECK_AGENT_BASE_URL=${SUBDECK_AGENT_BASE_URL:-}" \
        "SUBDECK_AGENT_VERSION=${SUBDECK_AGENT_VERSION:-}" \
        "SUBDECK_AGENT_SCHEDULER=${SUBDECK_AGENT_SCHEDULER:-auto}" \
        sh "$0" "$@"
    fi
  fi
  fail "需要 root 或 sudo 权限"
fi

case "${1:-}" in
  --uninstall)
    create_tmp
    do_uninstall
    exit 0
    ;;
  --help|-h)
    usage
    exit 0
    ;;
  '') ;;
  *)
    fail "未知参数：$1"
    ;;
esac

TOKEN=${SUBDECK_AGENT_TOKEN:-}
if [ -z "$TOKEN" ]; then
  if ! IFS= read -r TOKEN; then
    :
  fi
fi
[ -n "$TOKEN" ] || fail "缺少 token：请通过标准输入传入安装命令中的 token"

run_install

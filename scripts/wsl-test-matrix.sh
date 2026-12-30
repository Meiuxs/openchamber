#!/usr/bin/env bash

set -u -o pipefail

usage() {
  cat <<'EOF'
Usage: bash scripts/wsl-test-matrix.sh <command> [target]

Run merge verification in an isolated WSL checkout on the Linux filesystem.

Commands:
  preflight       Prepare the environment and run the runner's preflight check
  start [target]  Start a verification target detached (default: all)
  status          Show the running target and recent log; reports its exit when finished
  stop            Stop the process group and restore packages/sdk/node_modules

Targets:
  all, scripts, corpctl, sdk, ui, vscode, electron, web  run-test-matrix.sh suites
  smoke                                                 node scripts/fork-merge-smoke.mjs
  intranet                                              intranet regression gate

Environment:
  OC_WSL_REPO          WSL ext4 checkout to test (default: the checkout containing this script)
  OC_WSL_HOME          Isolated HOME (default: $HOME/openchamber-wsl-test-home)
  OC_WSL_CACHE         Populated Bun cache (default: $HOME/.bun/install/cache)
  OC_WSL_STATE         State and log directory (default: /tmp/openchamber-wsl-test-<hash>)
  OC_WSL_ELECTRON_LIBS Colon-separated Electron and piper-phonemize library directories
EOF
}

version_at_least() {
  [ "$(printf '%s\n%s\n' "$2" "$1" | sort -V | head -n 1)" = "$2" ]
}

find_node() {
  local path version
  for path in "$REAL_HOME"/.nvm/versions/node/v*/bin/node "$REAL_HOME"/.local/bin/node /usr/local/bin/node /usr/bin/node; do
    [ -x "$path" ] || continue
    version="$("$path" --version 2>/dev/null)" || continue
    if version_at_least "${version#v}" "24.14.0"; then
      printf '%s\n' "$path"
      return 0
    fi
  done
  path="$(command -v node 2>/dev/null || true)"
  case "$path" in /mnt/*|'') return 1 ;; esac
  version="$("$path" --version 2>/dev/null)" || return 1
  version_at_least "${version#v}" "24.14.0" || return 1
  printf '%s\n' "$path"
}

find_bun() {
  local path version
  for path in "$REAL_HOME"/.bun/bin/bun "$REAL_HOME"/.local/bin/bun /usr/local/bin/bun /usr/bin/bun; do
    [ -x "$path" ] || continue
    version="$("$path" --version 2>/dev/null)" || continue
    if version_at_least "$version" "1.5.0"; then
      printf '%s\n' "$path"
      return 0
    fi
  done
  path="$(command -v bun 2>/dev/null || true)"
  case "$path" in /mnt/*|'') return 1 ;; esac
  version="$("$path" --version 2>/dev/null)" || return 1
  version_at_least "$version" "1.5.0" || return 1
  printf '%s\n' "$path"
}

usage_or_exit() {
  local command_name="${1:-}"
  case "$command_name" in
    '')
      usage >&2
      exit 2
      ;;
    -h|--help|help)
      usage
      exit 0
      ;;
  esac
}

command_name="${1:-}"
usage_or_exit "$command_name"

REAL_HOME="${HOME:-$(getent passwd "$(id -u)" 2>/dev/null | cut -d: -f6)}"
script_repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
root="${OC_WSL_REPO:-$script_repo}"
if [ ! -d "$root" ]; then
  printf 'error: OC_WSL_REPO is not a directory: %s\n' "$root" >&2
  exit 2
fi
root="$(cd "$root" && pwd -P)"
case "$root" in
  /mnt/*)
    printf 'error: test checkout %s is on a Windows mount; copy it to a WSL ext4 directory and set OC_WSL_REPO\n' "$root" >&2
    exit 2
    ;;
esac

isolated_home="${OC_WSL_HOME:-$REAL_HOME/openchamber-wsl-test-home}"
cache="${OC_WSL_CACHE:-$REAL_HOME/.bun/install/cache}"
root_hash="$(printf '%s' "$root" | sha256sum | cut -c 1-8)"
state="${OC_WSL_STATE:-${TMPDIR:-/tmp}/openchamber-wsl-test-$root_hash}"
log="$state/run.log"
pid_file="$state/pid"
exit_file="$state/exit"
target_file="$state/target"
head_file="$state/head"
identity_file="$state/identity"
lock_file="$state/lock"
sdk_modules="$root/packages/sdk/node_modules"
sdk_backup="$state/sdk-node_modules"

mkdir -p "$state" || exit 1
if ! command -v flock >/dev/null 2>&1; then
  printf 'error: flock is required to serialize launcher state changes\n' >&2
  exit 1
fi
exec 9>"$lock_file" || exit 1
flock 9

restore_sdk_modules() {
  if [ ! -d "$sdk_backup" ]; then
    return 0
  fi
  if [ -e "$sdk_modules" ]; then
    printf 'error: both %s and %s exist; inspect and remove one before continuing\n' "$sdk_modules" "$sdk_backup" >&2
    return 1
  fi
  if ! mv "$sdk_backup" "$sdk_modules"; then
    printf 'error: failed to restore %s from %s\n' "$sdk_modules" "$sdk_backup" >&2
    return 1
  fi
  printf 'restored packages/sdk/node_modules\n'
}

move_sdk_modules() {
  restore_sdk_modules || return 1
  if [ -e "$sdk_modules" ]; then
    if ! mv "$sdk_modules" "$sdk_backup"; then
      printf 'error: failed to move %s aside to %s\n' "$sdk_modules" "$sdk_backup" >&2
      return 1
    fi
    printf 'moved packages/sdk/node_modules aside so npm pack tests do not follow its zod link\n'
  fi
}

session_pids() {
  local sid="$1"
  ps -eo pid=,sid= | awk -v sid="$sid" '$2 == sid { print $1 }'
}

descendants() {
  local parent="$1" child
  for child in $(ps -eo pid=,ppid= | awk -v parent="$parent" '$2 == parent { print $1 }'); do
    descendants "$child"
    printf '%s\n' "$child"
  done
}

process_groups() {
  local p
  for p in "$@"; do
    [ -n "$p" ] || continue
    ps -o pgid= -p "$p" 2>/dev/null | tr -d ' '
  done | sort -u
}

run_identity_matches() {
  local pid="$1" boot_now start_now boot_saved="" start_saved=""
  [ -n "$pid" ] || return 1
  [ -r "/proc/$pid/stat" ] || return 1
  [ -r "$identity_file" ] || return 1
  boot_now="$(cat /proc/sys/kernel/random/boot_id 2>/dev/null || true)"
  start_now="$(awk '{ print $22 }' "/proc/$pid/stat" 2>/dev/null || true)"
  read -r boot_saved start_saved < "$identity_file" || return 1
  [ -n "$start_now" ] && [ -n "$start_saved" ] || return 1
  if [ "$boot_saved" != "-" ] && [ -n "$boot_saved" ] && [ -n "$boot_now" ] && [ "$boot_saved" != "$boot_now" ]; then
    return 1
  fi
  [ "$start_now" = "$start_saved" ]
}

current_pid() {
  local pid
  [ -f "$pid_file" ] || return 1
  pid="$(cat "$pid_file" 2>/dev/null || true)"
  run_identity_matches "$pid" || return 1
  kill -0 "$pid" 2>/dev/null || return 1
  printf '%s\n' "$pid"
}

status() {
  local pid stat code
  if [ -f "$pid_file" ]; then
    pid="$(current_pid || true)"
    if [ -n "$pid" ]; then
      printf 'running: %s pid %s' "$(cat "$target_file" 2>/dev/null || echo unknown)" "$pid"
      if [ -f "$head_file" ]; then
        printf ' (HEAD %s)' "$(cat "$head_file")"
      fi
      printf '\nlog: %s\n' "$log"
      ps -o pid=,stat=,etime=,args= -p "$pid" 2>/dev/null || true
      stat="$(ps -o stat= -p "$pid" 2>/dev/null | tr -d ' ')"
      case "$stat" in
        T*)
          printf 'warning: the process is stopped (T state); run stop and launch it again detached\n' >&2
          ;;
      esac
      [ -f "$log" ] && tail -n 25 "$log"
      exit 0
    fi
    rm -f "$pid_file" "$identity_file"
  fi
  if [ -f "$exit_file" ]; then
    code="$(tr -d '[:space:]' < "$exit_file")"
    case "$code" in
      ''|*[!0-9]*) code=1 ;;
    esac
    printf 'finished: %s exit %s' "$(cat "$target_file" 2>/dev/null || echo unknown)" "$code"
    if [ -f "$head_file" ]; then
      printf ' (HEAD %s)' "$(cat "$head_file")"
    fi
    printf '\nlog: %s\n' "$log"
    [ -f "$log" ] && tail -n 60 "$log"
    exit "$code"
  fi
  printf 'not running: no recorded run in %s\n' "$state"
  exit 2
}

stop() {
  local pid sid pids pgids p pg deadline alive extra
  if [ -f "$pid_file" ]; then
    pid="$(current_pid || true)"
    if [ -n "$pid" ]; then
      sid="$(ps -o sid= -p "$pid" 2>/dev/null | tr -d ' ')"
      [ -n "$sid" ] || sid="$pid"
      pids="$(session_pids "$sid"; descendants "$pid"; printf '%s\n' "$pid")"
      pgids="$(process_groups $pids)"
      for pg in $pgids; do
        [ -n "$pg" ] && kill -TERM -- "-$pg" 2>/dev/null || true
      done
      for p in $pids; do
        [ -n "$p" ] && kill -TERM "$p" 2>/dev/null || true
      done
      deadline=$((SECONDS + 10))
      alive=1
      while [ "$alive" -ne 0 ] && [ "$SECONDS" -lt "$deadline" ]; do
        alive=0
        for p in $pids; do
          if kill -0 "$p" 2>/dev/null; then
            alive=1
            break
          fi
        done
        if [ "$alive" -eq 0 ]; then
          for p in $(session_pids "$sid"); do
            if kill -0 "$p" 2>/dev/null; then
              alive=1
              break
            fi
          done
        fi
        [ "$alive" -eq 0 ] && break
        sleep 0.1
      done
      if [ "$alive" -ne 0 ]; then
        pids="$pids $(session_pids "$sid")"
        for p in $pids; do
          [ -n "$p" ] || continue
          if kill -0 "$p" 2>/dev/null; then
            extra="$(descendants "$p")" || true
            [ -n "$extra" ] && pids="$pids $extra"
          fi
        done
        pgids="$(process_groups $pids)"
        for pg in $pgids; do
          [ -n "$pg" ] && kill -KILL -- "-$pg" 2>/dev/null || true
        done
        for p in $pids; do
          [ -n "$p" ] && kill -KILL "$p" 2>/dev/null || true
        done
        printf 'killed process tree rooted at %s\n' "$pid"
      else
        printf 'stopped process tree rooted at %s\n' "$pid"
      fi
    else
      printf 'not running (ignored stale pid file)\n'
    fi
    rm -f "$pid_file" "$identity_file" "$exit_file"
  else
    printf 'not running\n'
  fi
  restore_sdk_modules
}

if [ "$command_name" = "status" ]; then
  status
fi
if [ "$command_name" = "stop" ]; then
  stop
  exit $?
fi

node_bin="$(find_node)" || {
  printf 'error: Node.js 24.14 or newer is required on a Linux path\n' >&2
  exit 1
}
bun_bin="$(find_bun)" || {
  printf 'error: Bun 1.5 or newer is required on a Linux path\n' >&2
  exit 1
}
node_dir="$(dirname "$node_bin")"
bun_dir="$(dirname "$bun_bin")"

mkdir -p "$isolated_home" || exit 1
if [ ! -d "$cache" ]; then
  printf 'error: Bun cache is missing at %s; run bun install or set OC_WSL_CACHE\n' "$cache" >&2
  exit 1
fi

electron_libs="${OC_WSL_ELECTRON_LIBS:-}"
if [ -z "$electron_libs" ]; then
  for dir in "$REAL_HOME/electron-libs" "$REAL_HOME/electron-libs/usr/lib" "$REAL_HOME/electron-libs/usr/lib/x86_64-linux-gnu"; do
    if [ -d "$dir" ]; then
      electron_libs="${electron_libs:+$electron_libs:}$dir"
    fi
  done
fi

export HOME="$isolated_home"
export PATH="$node_dir:$bun_dir:$PATH"
export BUN_INSTALL_CACHE_DIR="$cache"
export OPENCHAMBER_SKIP_BUNDLED_OPENCODE_SERVER="${OPENCHAMBER_SKIP_BUNDLED_OPENCODE_SERVER:-1}"
if [ -n "$electron_libs" ]; then
  export LD_LIBRARY_PATH="$electron_libs${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
fi

if [ ! -f "$root/scripts/run-test-matrix.sh" ]; then
  printf 'error: %s is not an OpenChamber checkout (scripts/run-test-matrix.sh missing)\n' "$root" >&2
  exit 2
fi

if [ "$command_name" = "preflight" ]; then
  if [ -f "$pid_file" ]; then
    active_pid="$(current_pid || true)"
    if [ -n "$active_pid" ]; then
      printf 'error: %s is running as pid %s; use status or stop before preflight\n' "$(cat "$target_file" 2>/dev/null || echo a target)" "$active_pid" >&2
      exit 1
    fi
    rm -f "$pid_file" "$identity_file"
  fi
  restore_sdk_modules || exit 1
  cd "$root" || exit 1
  bash scripts/run-test-matrix.sh preflight
  exit $?
fi

if [ "$command_name" != "start" ]; then
  printf 'Unknown command: %s\n\n' "$command_name" >&2
  usage >&2
  exit 2
fi

target="${2:-all}"
case "$target" in
  all|scripts|corpctl|sdk|ui|vscode|electron|web|smoke|intranet) ;;
  *)
    printf 'Unknown target: %s\n\n' "$target" >&2
    usage >&2
    exit 2
    ;;
esac

if [ -f "$pid_file" ]; then
  old_pid="$(current_pid || true)"
  if [ -n "$old_pid" ]; then
    printf 'error: %s is already running as pid %s; use status or stop first\n' "$(cat "$target_file" 2>/dev/null || echo a target)" "$old_pid" >&2
    exit 1
  fi
  rm -f "$pid_file" "$identity_file"
fi

if ! command -v setsid >/dev/null 2>&1; then
  printf 'error: setsid is required to detach the test process from the terminal\n' >&2
  exit 1
fi

move_sdk_modules || exit 1
: > "$log"
rm -f "$pid_file" "$identity_file" "$exit_file" "$head_file"
head="$(git -C "$root" rev-parse --short HEAD 2>/dev/null || printf unknown)"
printf '%s\n' "$target" > "$target_file"
printf '%s\n' "$head" > "$head_file"

export OC_WSL_ROOT="$root"
export OC_WSL_TARGET="$target"
export OC_WSL_STATE="$state"
export OC_WSL_EXIT="$exit_file"

setsid bash -c '
  state="$OC_WSL_STATE"
  root="$OC_WSL_ROOT"
  printf "%s\n" "$$" > "$state/pid"
  boot_id="$(cat /proc/sys/kernel/random/boot_id 2>/dev/null || true)"
  [ -n "$boot_id" ] || boot_id="-"
  start_ticks="$(awk "{ print \$22 }" "/proc/$$/stat" 2>/dev/null || true)"
  if [ -z "$start_ticks" ]; then
    printf "error: cannot read process identity from /proc/$$/stat\n" >&2
    exit 1
  fi
  printf "%s %s\n" "$boot_id" "$start_ticks" > "$state/identity"
  restore_sdk() {
    if [ -d "$state/sdk-node_modules" ] && [ ! -e "$root/packages/sdk/node_modules" ]; then
      if ! mv "$state/sdk-node_modules" "$root/packages/sdk/node_modules"; then
        printf "warning: failed to restore packages/sdk/node_modules from %s\n" "$state/sdk-node_modules" >&2
      fi
    elif [ -d "$state/sdk-node_modules" ] && [ -e "$root/packages/sdk/node_modules" ]; then
      printf "warning: both %s and %s exist; backup left for inspection\n" "$root/packages/sdk/node_modules" "$state/sdk-node_modules" >&2
    fi
  }
  cleanup() {
    restore_sdk
    if [ "$(cat "$state/pid" 2>/dev/null || true)" = "$$" ]; then
      rm -f "$state/pid" "$state/identity"
    fi
  }
  trap cleanup EXIT
  trap "exit 143" TERM INT HUP
  cd "$root" || exit 1
  printf "target: %s\n" "$OC_WSL_TARGET"
  printf "HEAD %s\n" "$(git log --oneline -1 2>/dev/null || echo unknown)"
  case "$OC_WSL_TARGET" in
    smoke) node scripts/fork-merge-smoke.mjs ;;
    intranet) node .agents/skills/upstream-merge/scripts/intranet-regression.mjs ;;
    *) bash scripts/run-test-matrix.sh "$OC_WSL_TARGET" ;;
  esac
  status=$?
  printf "%s\n" "$status" > "$state/exit"
  exit "$status"
' >> "$log" 2>&1 < /dev/null 9>&- &
disown 2>/dev/null || true

for _ in $(seq 1 100); do
  if [ -s "$pid_file" ] && [ -s "$identity_file" ]; then
    break
  fi
  [ -f "$exit_file" ] && break
  sleep 0.1
done
if [ ! -s "$pid_file" ] || [ ! -s "$identity_file" ]; then
  if [ -f "$exit_file" ]; then
    code="$(tr -d '[:space:]' < "$exit_file")"
    case "$code" in
      ''|*[!0-9]*) code=1 ;;
    esac
    printf 'target finished before PID capture (exit %s); log: %s\n' "$code" "$log"
    restore_sdk_modules || exit 1
    exit "$code"
  fi
  printf 'error: launcher exited before recording a PID; log: %s\n' "$log" >&2
  tail -n 20 "$log" >&2 || true
  restore_sdk_modules || exit 1
  exit 1
fi

printf 'started %s as pid %s (HEAD %s)\n' "$target" "$(cat "$pid_file")" "$head"
printf 'log: %s\n' "$log"
printf 'next: bash scripts/wsl-test-matrix.sh status\n'

#!/usr/bin/env bash

set -u -o pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MIN_NODE_VERSION=24.14.0
MIN_BUN_VERSION=1.5.0
TIMEOUT_SECONDS="${OC_TEST_TIMEOUT:-1800}"

usage() {
  cat <<'EOF'
Usage: bash scripts/run-test-matrix.sh <suite>

Runs the isolated test matrix from this checkout. Set OC_TEST_TIMEOUT to change
the per-step timeout (default: 1800 seconds).

Suites:
  preflight  Check the isolated runtime environment only
  scripts    Isolated tests under scripts/
  corpctl    corpctl node:test suite
  sdk        packages/sdk test script
  ui         packages/ui test script
  vscode     packages/vscode test script
  electron   packages/electron test script
  web        packages/web vitest (2 workers) and opencode-server tests
  all        Every suite above, in that order, collecting all failures
EOF
}

fail_preflight() {
  printf 'preflight: %s\n' "$1" >&2
  PREFLIGHT_FAILED=1
}

preflight() {
  PREFLIGHT_FAILED=0

  if ! command -v node >/dev/null 2>&1; then
    fail_preflight 'node is not on PATH'
  elif ! node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 24 || (major === 24 && minor >= 14) ? 0 : 1)'; then
    fail_preflight "node $(node --version 2>/dev/null) is older than $MIN_NODE_VERSION"
  fi

  if ! command -v bun >/dev/null 2>&1; then
    fail_preflight 'bun is not on PATH'
  else
    local bun_version
    bun_version="$(bun --version 2>/dev/null || true)"
    if [ -z "$bun_version" ] || ! node -e 'const [major, minor] = process.argv[1].split(".").map(Number); process.exit(major > 1 || (major === 1 && minor >= 5) ? 0 : 1)' "$bun_version"; then
      fail_preflight "bun ${bun_version:-version unavailable} is older than $MIN_BUN_VERSION"
    fi
  fi

  if ! command -v git >/dev/null 2>&1; then
    fail_preflight 'git is not on PATH'
  fi
  if ! timeout --version >/dev/null 2>&1; then
    fail_preflight 'GNU timeout (coreutils) is not on PATH'
  fi

  if [ -z "${HOME:-}" ] || [ ! -d "$HOME" ] || [ ! -w "$HOME" ]; then
    fail_preflight 'HOME must point to an existing writable isolated directory'
  else
    local home_real passwd_home passwd_real
    home_real="$(cd "$HOME" && pwd -P)"
    passwd_home="$(getent passwd "$(id -u)" 2>/dev/null | cut -d: -f6 || true)"
    if [ -n "$passwd_home" ] && [ -d "$passwd_home" ]; then
      passwd_real="$(cd "$passwd_home" && pwd -P)"
      if [ "$home_real" = "$passwd_real" ]; then
        fail_preflight "HOME ($HOME) is the account home; point HOME at an isolated directory"
      fi
    fi
  fi

  local bun_cache="${BUN_INSTALL_CACHE_DIR:-${HOME:-}/.bun/install/cache}"
  if [ ! -d "$bun_cache" ] || [ ! -w "$bun_cache" ] || [ -z "$(ls -A "$bun_cache" 2>/dev/null)" ]; then
    fail_preflight "Bun cache is missing, empty or not writable at $bun_cache (set BUN_INSTALL_CACHE_DIR)"
  else
    local knip_spec knip_status=0
    knip_spec="$(node -e 'const script = require(process.argv[1]).scripts["dead-code"]; const match = script.match(/knip@[0-9.]+/); process.stdout.write(match ? match[0] : "knip")' "$ROOT/package.json" 2>/dev/null || true)"
    [ -n "$knip_spec" ] || knip_spec='knip@5.80.0'
    timeout 15 bun x --no-install "$knip_spec" --version >/dev/null 2>&1 || knip_status=$?
    if [ "$knip_status" -ne 0 ]; then
      fail_preflight "Bun cannot run $knip_spec offline from $bun_cache (populate it or point BUN_INSTALL_CACHE_DIR at the shared cache)"
    fi
  fi

  if [ ! -x "$ROOT/packages/web/node_modules/.bin/vitest" ]; then
    fail_preflight "packages/web vitest is missing at $ROOT; install dependencies first"
  fi

  if [ -r /proc/sys/net/ipv4/ip_local_port_range ]; then
    local port_min='' port_max=''
    read -r port_min port_max < /proc/sys/net/ipv4/ip_local_port_range || true
    if [ -z "$port_min" ] || [ -z "$port_max" ] \
      || ! [[ "$port_min" =~ ^[0-9]+$ && "$port_max" =~ ^[0-9]+$ ]] \
      || [ "$port_max" -le "$port_min" ] \
      || [ $((port_max - port_min + 1)) -lt 16384 ]; then
      fail_preflight "ephemeral port range ${port_min:-?}-${port_max:-?} has fewer than 16384 ports; parallel loopback tests will hit EADDRINUSE (set net.ipv4.ip_local_port_range = 32768 60999 in /etc/sysctl.d/ and apply sysctl)"
    fi
  fi

  local dns_status=0
  timeout 5 node -e 'require("node:dns").lookup("example.com", (error, address) => process.exit(!error && address === "127.0.0.1" ? 0 : 1))' || dns_status=$?
  if [ "$dns_status" -eq 124 ]; then
    fail_preflight 'example.com lookup timed out (add "127.0.0.1 example.com" to /etc/hosts and check DNS)'
  elif [ "$dns_status" -ne 0 ]; then
    fail_preflight 'example.com must resolve to 127.0.0.1 (add "127.0.0.1 example.com" to /etc/hosts)'
  fi

  local loopback_status=0
  timeout 5 node -e 'const http = require("node:http"); const server = http.createServer((request, response) => response.end("ok")); const deadline = setTimeout(() => process.exit(2), 4000); server.listen(0, "127.0.0.1", () => { const { port } = server.address(); http.get({ host: "127.0.0.1", port, path: "/" }, (response) => { if (response.statusCode !== 200) process.exit(1); response.resume(); response.on("end", () => { clearTimeout(deadline); server.close(() => process.exit(0)); }); }).on("error", () => process.exit(1)); });' || loopback_status=$?
  if [ "$loopback_status" -eq 124 ]; then
    fail_preflight 'loopback HTTP check timed out (in WSL mirrored networking run: ip rule add pref 0 from all to 127.0.0.0/8 lookup local)'
  elif [ "$loopback_status" -ne 0 ]; then
    fail_preflight 'loopback HTTP check failed (in WSL mirrored networking run: ip rule add pref 0 from all to 127.0.0.0/8 lookup local)'
  fi

  if [ "$PREFLIGHT_FAILED" -ne 0 ]; then
    return 1
  fi
  printf 'preflight: ok (node %s, bun %s, HOME=%s, cache=%s)\n' "$(node --version)" "$(bun --version)" "$HOME" "$bun_cache"
}

run_step_in() {
  local directory="$1"
  local label="$2"
  shift 2
  printf '\n==> %s\n' "$label"
  local status=0
  (
    cd "$directory" || exit 1
    timeout --kill-after=15s "$TIMEOUT_SECONDS" "$@"
  ) || status=$?
  if [ "$status" -eq 124 ]; then
    printf '<== %s: timed out after %ss (exit %d)\n' "$label" "$TIMEOUT_SECONDS" "$status" >&2
  else
    printf '<== %s: exit %d\n' "$label" "$status"
  fi
  return "$status"
}

suite_scripts() {
  run_step_in "$ROOT" scripts node scripts/run-isolated-tests.mjs scripts
}

suite_corpctl() {
  run_step_in "$ROOT" corpctl node --test "tools/corpctl/test/*.test.mjs"
}

suite_sdk() {
  run_step_in "$ROOT" sdk bun run --cwd packages/sdk test
}

suite_ui() {
  run_step_in "$ROOT" ui bun run --cwd packages/ui test
}

suite_vscode() {
  run_step_in "$ROOT" vscode bun run --cwd packages/vscode test
}

suite_electron() {
  run_step_in "$ROOT" electron bun run --cwd packages/electron test
}

suite_web() {
  local failed=0
  run_step_in "$ROOT/packages/web" web-vitest ./node_modules/.bin/vitest run --maxWorkers=2 || failed=1
  run_step_in "$ROOT/packages/web" web-opencode-server node --test "opencode-server/*.test.mjs" || failed=1
  return "$failed"
}

unset http_proxy https_proxy HTTP_PROXY HTTPS_PROXY all_proxy ALL_PROXY no_proxy NO_PROXY
unset npm_config_proxy npm_config_https_proxy NPM_CONFIG_PROXY NPM_CONFIG_HTTPS_PROXY

command_name="${1:-}"
case "$command_name" in
  '')
    usage >&2
    exit 2
    ;;
  -h|--help|help)
    usage
    exit 0
    ;;
  preflight)
    preflight
    exit $?
    ;;
esac

preflight || exit 1

case "$command_name" in
  scripts|corpctl|sdk|ui|vscode|electron|web)
    "suite_$command_name"
    exit $?
    ;;
  all)
    failed_suites=0
    for name in scripts corpctl sdk ui vscode electron web; do
      if ! "suite_$name"; then
        failed_suites=$((failed_suites + 1))
        printf 'SUITE FAILED: %s\n' "$name" >&2
      fi
    done
    if [ "$failed_suites" -ne 0 ]; then
      printf '\n%d suite(s) failed\n' "$failed_suites" >&2
      exit 1
    fi
    printf '\nAll suites passed\n'
    ;;
  *)
    printf 'Unknown suite: %s\n\n' "$command_name" >&2
    usage >&2
    exit 2
    ;;
esac

# Merge test matrix

Run this matrix after every conflict resolution and fork code edit is finished. A suite
result describes only the tree it ran against; an edit after a suite starts invalidates that
suite's evidence.

## Isolated environment

On Windows, run the suites in a Linux WSL copy of the checkout. The host test runs have
environment-specific failures, while the WSL copy matches the CI runtime. Point the
environment at an isolated copy and home directory before invoking the runner:

| Variable | Required value |
|---|---|
| `HOME` | Existing writable directory different from the account home; the runner rejects the real home so tests cannot read or write user settings |
| `BUN_INSTALL_CACHE_DIR` | Writable shared Bun cache; a fresh isolated home has no cache and `bun x knip` times out without it |
| `PATH` | Node 24.14 or newer, Bun 1.5 or newer, and `git` ahead of system defaults |
| `LD_LIBRARY_PATH` | Electron and `piper-phonemize` libraries when running the Electron suite on Linux |
| npm config | Keep npm user config inside the isolated home |
| `OPENCHAMBER_SKIP_BUNDLED_OPENCODE_SERVER` | `1` when the bundled server is not present in the Linux copy |

`/etc/hosts` needs `127.0.0.1 example.com`; the gatekeeper program test resolves that name
without contacting the network. WSL regenerates `/etc/hosts` on a full restart, so add
`generateHosts = false` under `[network]` in `/etc/wsl.conf` before appending the entry.

Parallel suites reserve loopback ports before binding them, so Linux needs at least 16384
ports in `net.ipv4.ip_local_port_range`. A WSL environment started with only 4096 ports
(41890-45985) repeatedly lost reserved ports to other workers and failed with `EADDRINUSE`;
persist the default range in `/etc/sysctl.d/60-openchamber-ports.conf`:

```ini
net.ipv4.ip_local_port_range = 32768 60999
```

Apply it with `sysctl -p /etc/sysctl.d/60-openchamber-ports.conf` (systemd applies the file
on the next WSL start).

WSL mirrored networking can route `127.0.0.0/8` through `loopback0` (`ip route get
127.0.0.1` shows `dev loopback0`); when that host relay stops answering, every loopback
connection hangs. Keep loopback in the Linux local table at boot in `/etc/wsl.conf`:

```ini
[boot]
command=/bin/sh -c 'ip rule add pref 0 from all to 127.0.0.0/8 lookup local 2>/dev/null || true'
```

`scripts/run-test-matrix.sh` checks the required Node, Bun, cache, hosts, isolated home,
installed vitest, Linux ephemeral port range and a loopback HTTP round trip before running
any suite. Run its check alone first:

```sh
bash scripts/run-test-matrix.sh preflight
```

The runner clears proxy variables, gives each step a 1800 second timeout (`OC_TEST_TIMEOUT`
overrides it), and prints the real exit status of every step. A timed-out step exits 124.
A wrapper that prints `EXIT:$?` through an extra shell expansion can report 0 after a
failure; trust the runner status and the suite summary in its own output instead.

## Order

1. Fast static gate and fork-delta check:

   ```sh
   bun run check:changed -- --base HEAD
   node scripts/fork-deltas.mjs --check --base HEAD
   ```

2. Full isolated suites, in the same order as `package.json`:

   ```sh
   bash scripts/run-test-matrix.sh all
   ```

   The runner executes `scripts` (isolated files) → `corpctl` → `sdk` → `ui` → `vscode` →
   `electron` → `web`. The `web` suite runs vitest with `--maxWorkers=2`, then
   `opencode-server/*.test.mjs`. Eight vitest workers reproduced cross-worker loopback
   collisions in WSL; two workers kept the complete web suite stable. `all` continues after
   a failed suite and exits nonzero if any failed, so one run collects every failing suite.

3. Intranet regression gate when the merge touched host Git, GitLab, enterprise policy or
   `corpctl`:

   ```sh
   node .agents/skills/upstream-merge/scripts/intranet-regression.mjs
   ```

4. If any failure needed an edit, rerun the affected suite and any gate whose inputs
   changed. Do not report earlier passing output for the edited files.

## Evidence to keep

Keep each suite's pass/fail counts and the runner's exit status. `web` passes only when both
the vitest step and the `opencode-server` step pass. The `all` runner prints a `SUITE FAILED`
line for each failed suite and exits nonzero; a run stops being evidence at the first
unexplained failure.

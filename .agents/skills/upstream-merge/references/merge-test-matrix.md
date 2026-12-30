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

## WSL launcher

`scripts/wsl-test-matrix.sh` wraps the isolated setup and manages long runs without
holding a terminal. Run it from the WSL ext4 checkout. From a checkout on `/mnt/*`, pass
`OC_WSL_REPO=/home/<user>/openchamber-wsl-test` so it knows where the Linux checkout
lives.

```sh
bash scripts/wsl-test-matrix.sh preflight
bash scripts/wsl-test-matrix.sh start smoke
bash scripts/wsl-test-matrix.sh status
bash scripts/wsl-test-matrix.sh start all
bash scripts/wsl-test-matrix.sh status
bash scripts/wsl-test-matrix.sh stop    # cancel or clean up
```

`start` returns immediately and accepts the runner suites plus `smoke` and `intranet`.
`status` shows recent log lines and exits with the run's status once finished. The
launcher resolves Node 24.14+ and Bun 1.5+ from Linux paths (preferring nvm and
`~/.bun/bin` over anything on `/mnt`), chooses an isolated `HOME`, the shared Bun cache,
Electron libraries when present, and `OPENCHAMBER_SKIP_BUNDLED_OPENCODE_SERVER=1`. It
records the HEAD commit, target, PID, exit status and log under
`/tmp/openchamber-wsl-test-<hash>`. Override `OC_WSL_HOME`, `OC_WSL_CACHE`,
`OC_WSL_ELECTRON_LIBS` or `OC_WSL_STATE` when the defaults do not match; `preflight`
prints the effective toolchain and isolated home/cache.

Keep a disposable ext4 copy with its own dependencies. To move it to the candidate
commit:

```sh
cd ~/openchamber-wsl-test
git fetch /mnt/d/Code/projects/openchamber <branch>
git reset --hard FETCH_HEAD    # only in the disposable WSL test copy
bun install --frozen-lockfile  # first setup or when the lock changed
```

Keep the test copy on ext4: the checkout under `/mnt` has Windows `node_modules` and
line endings, and the runner assumes Linux files.

## Known WSL traps

- Windows Bun is 1.4.4 while the matrix requires Bun 1.5 and Node 24.14. Use the WSL
  toolchain; the launcher finds it without changing the Windows installation.
- An unreachable nameserver in `/etc/resolv.conf` (for example `10.255.255.254`) makes
  `bun install` hang before any test starts. Replace it with the reachable DNS for the
  active network before installing. Tests run from the local cache and checkout, so a
  populated cache avoids registry lookups.
- npm 11 crashes while packing when it follows the workspace symlink under
  `packages/sdk/node_modules/zod`. The launcher moves `packages/sdk/node_modules` into
  its state directory before a run and restores it on normal exit and on `stop`. If a
  run was killed hard, `stop` or the next `start` restores the backup before launching.
- Do not run the matrix through a foreground PTY wrapper with job control, or under a
  tool timeout that later backgrounds it. A child placed in a new process group can stop
  with `SIGTTIN`/`SIGTTOU` after touching the terminal, sit in `T` state, and look hung.
  Use `start`, `status` and `stop`; `status` warns about a stopped process and `stop`
  kills its process group. Do not leave orphan WSL test processes behind.
- The full matrix takes about nine minutes, with the web vitest step around seven. Run
  the smoke first, and after an edit rerun only the affected suite and the gates whose
  inputs changed.

## Order

1. Fast static gate and fork-delta check:

   ```sh
   bun run check:changed -- --base HEAD
   node scripts/fork-deltas.mjs --check --base HEAD
   ```

2. Post-merge fork smoke, in the same prepared WSL environment:

   ```sh
   bash scripts/wsl-test-matrix.sh start smoke
   bash scripts/wsl-test-matrix.sh status
   ```

   This runs `scripts/fork-merge-smoke.mjs`, covering fork UI seams (i18n loading,
   settings, composer, rate gate, terminal, diff and database), web seams (relay message
   counts, Git 2.20, worktrees, GitLab, skills, enterprise policy and database bindings),
   and VS Code bridge/Git/skills tests. Run it before paying for the full matrix; it is
   also safe to run directly with `node scripts/fork-merge-smoke.mjs` in a prepared
   environment.

3. Full isolated suites, in the same order as `package.json`:

   ```sh
   bash scripts/wsl-test-matrix.sh start all
   bash scripts/wsl-test-matrix.sh status
   ```

   The runner executes `scripts` (isolated files) → `corpctl` → `sdk` → `ui` → `vscode` →
   `electron` → `web`. The `web` suite runs vitest with `--maxWorkers=2`, then
   `opencode-server/*.test.mjs`. Eight vitest workers reproduced cross-worker loopback
   collisions in WSL; two workers kept the complete web suite stable. `all` continues after
   a failed suite and exits nonzero if any failed, so one run collects every failing suite.

4. Intranet regression gate when the merge touched host Git, GitLab, enterprise policy or
   `corpctl`:

   ```sh
   bash scripts/wsl-test-matrix.sh start intranet
   bash scripts/wsl-test-matrix.sh status
   ```

   The same script can be run directly with
   `node .agents/skills/upstream-merge/scripts/intranet-regression.mjs`.

5. Record `main`'s SHA before starting the final full matrix and check it again before
   landing. If `main` advanced, merge it into the merge branch, resolve, and rerun from
   step 1 on the new candidate. Freezing `main` for the verification window avoids
   paying for a second full matrix.

6. If any failure needed an edit, rerun the affected suite and any gate whose inputs
   changed. Do not report earlier passing output for the edited files.

## Evidence to keep

Keep each suite's pass/fail counts and the runner's exit status; with the launcher, keep
the state log and the exit reported by `status`. `web` passes only when both the vitest
step and the `opencode-server` step pass. The `all` runner prints a `SUITE FAILED` line
for each failed suite and exits nonzero; a run stops being evidence at the first
unexplained failure.

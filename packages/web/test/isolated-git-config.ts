import { devNull } from 'node:os';

// Git still reads command-scoped overrides after global and system config are disabled.
for (const key of Object.keys(process.env)) {
  if (/^GIT_CONFIG(?:_|$)/i.test(key)) delete process.env[key];
}
// Git for Windows opens NUL, not the \\.\nul device path os.devNull reports there.
process.env.GIT_CONFIG_GLOBAL = process.platform === 'win32' ? 'NUL' : devNull;
process.env.GIT_CONFIG_NOSYSTEM = '1';
// The suites build repositories under the temp directory, past MAX_PATH there.
if (process.platform === 'win32') {
  process.env.GIT_CONFIG_COUNT = '1';
  process.env.GIT_CONFIG_KEY_0 = 'core.longpaths';
  process.env.GIT_CONFIG_VALUE_0 = 'true';
}

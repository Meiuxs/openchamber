import { readFileSync } from 'node:fs';

const packageJson = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
);

/** Version of the corpctl package, sourced from its package.json. */
export const VERSION = packageJson.version;

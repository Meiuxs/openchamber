import { LFS_DISCOVERY_LIMITS, scanLfsPushObjects } from './lfs-discovery.js';

type LocalGitQuery = (args: string[], input: Buffer, maxOutputBytes: number) => Promise<Buffer>;
type PushEndpointListing = () => Promise<string>;

const OBJECT_ID = '[0-9a-f]{40}(?:[0-9a-f]{24})?';
const LISTED_TIP = new RegExp(`^(${OBJECT_ID})\\t\\S+$`);
const PRESENT_TIP = new RegExp(`^(${OBJECT_ID}) (?:commit|tag) [0-9]+$`);

type ScanFailureDetail = { code?: unknown; cancelled?: unknown; timedOut?: unknown; stderr?: unknown; message?: unknown };
const hasFailureFields = (value: unknown): value is ScanFailureDetail => value !== null && value !== undefined;
const failureOf = <Value>(cause: Value): ScanFailureDetail => hasFailureFields(cause) ? cause : {};

const isInterruption = <Value>(cause: Value) => {
  const { cancelled, timedOut, code } = failureOf(cause);
  return cancelled === true || timedOut === true || code === 'CANCELLED' || code === 'TIMEOUT' || code === 'UNKNOWN';
};

const scanFrom = async (sourceSha: string, excluded: string[], query: LocalGitQuery) => {
  const revisions = [sourceSha, ...excluded.map((sha) => `^${sha}`)].map((line) => `${line}\n`).join('');
  const input = Buffer.from(revisions);
  let objects: Buffer;
  try {
    objects = await query(['rev-list', '--objects', '--no-object-names', '--stdin'], input, LFS_DISCOVERY_LIMITS.maxFilesBytes);
  } catch (cause) {
    const failure = failureOf(cause);
    if (failure.code === 129 || /unknown (option|switch)|no-object-names/i.test(String(failure.stderr || failure.message || ''))) {
      objects = await query(['rev-list', '--objects', '--stdin'], input, LFS_DISCOVERY_LIMITS.maxFilesBytes);
    } else {
      throw cause;
    }
  }
  return scanLfsPushObjects(objects, (args, input) => query(args, input ?? Buffer.alloc(0), LFS_DISCOVERY_LIMITS.maxBatchBytes));
};

const tipsPresentLocally = async (listPushEndpoint: PushEndpointListing, query: LocalGitQuery) => {
  let listing: string;
  try { listing = await listPushEndpoint(); }
  catch (cause) {
    if (isInterruption(cause)) throw cause;
    return [];
  }
  const lines = listing.split('\n');
  lines.pop();
  const listed = new Set(lines.flatMap((line) => LISTED_TIP.exec(line)?.[1] ?? []));
  if (!listed.size) return [];
  const metadata = String(await query(['cat-file', '--batch-check'], Buffer.from([...listed].map((sha) => `${sha}\n`).join('')),
    LFS_DISCOVERY_LIMITS.maxFilesBytes));
  return metadata.split('\n').flatMap((line) => PRESENT_TIP.exec(line)?.[1] ?? []).filter((sha) => listed.has(sha));
};

export async function scanLfsPublication(sourceSha: string, query: LocalGitQuery, listPushEndpoint: PushEndpointListing) {
  try {
    return await scanFrom(sourceSha, [], query);
  } catch (cause) {
    if (failureOf(cause).code !== 'LFS_DISCOVERY_LIMIT_EXCEEDED') throw cause;
    const published = await tipsPresentLocally(listPushEndpoint, query);
    if (!published.length) throw cause;
    return scanFrom(sourceSha, published, query);
  }
}

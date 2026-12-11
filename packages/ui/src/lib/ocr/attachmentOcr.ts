import { attachmentBasename } from '@/lib/attachmentIdentity';
import { createContextPart, type ImageOcrContext } from '@/lib/messages/contextParts';
import { opencodeClient } from '@/lib/opencode/client';
import { useConfigStore } from '@/stores/useConfigStore';
import type { FilesForModelOptions, OcrRunSummary } from '@/sync/model-attachment-paths';
import { getAttachmentInputModality } from '@/sync/attachment-files';
import { decodeDataUrl } from '@/sync/model-attachment-paths';

type OcrFilePart = { mime: string; url: string; filename: string };

const toBase64 = (bytes: Uint8Array): string => {
  let binary = '';
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return btoa(binary);
};

const mapWithConcurrency = async <T, R>(items: T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> => {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await run(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
};

const isOcrCandidate = (file: OcrFilePart): boolean => (
  file.url.startsWith('data:') && getAttachmentInputModality(file.mime) === 'image'
);

const readImageText = async (file: OcrFilePart): Promise<ImageOcrContext | null> => {
  const bytes = decodeDataUrl(file.url);
  if (!bytes) return null;
  if (bytes.byteLength > useConfigStore.getState().ocrMaxImageBytes) return null;
  const result = await opencodeClient.extractImageText({
    mimeType: file.mime.split(';', 1)[0].trim().toLowerCase(),
    data: toBase64(bytes),
  });
  if (!result || result.text.trim().length === 0) return null;
  return {
    kind: 'image-ocr',
    filename: attachmentBasename(file.filename),
    engine: result.engine,
    truncated: result.truncated,
    characters: result.characters,
    text: result.text,
  };
};

type OcrAttempt = { payload: ImageOcrContext | null; error: boolean };

const attemptImageText = async (file: OcrFilePart): Promise<OcrAttempt> => {
  try {
    return { payload: await readImageText(file), error: false };
  } catch {
    return { payload: null, error: true };
  }
};

export const runAttachmentOcr = async (
  files: OcrFilePart[],
  paths: readonly (string | null | undefined)[],
  isCurrentRuntime: () => boolean,
  options: FilesForModelOptions,
): Promise<void> => {
  const summary: OcrRunSummary = { attempted: 0, succeeded: 0, failed: 0, disabled: 0 };
  const candidates = files.flatMap((file, index) => (paths[index] && isOcrCandidate(file) ? [file] : []));
  if (candidates.length > 0) {
    const { ocrEnabled, ocrConcurrency } = useConfigStore.getState();
    if (!ocrEnabled) {
      summary.disabled = candidates.length;
    } else {
      summary.attempted = candidates.length;
      const attempts = await mapWithConcurrency(candidates, ocrConcurrency, attemptImageText);
      if (isCurrentRuntime()) {
        for (const attempt of attempts) {
          if (attempt.error) {
            summary.failed += 1;
            continue;
          }
          if (!attempt.payload) {
            summary.attempted -= 1;
            summary.disabled += 1;
            continue;
          }
          summary.succeeded += 1;
          options.onTextPart?.(createContextPart(attempt.payload));
        }
      }
    }
  }
  if (isCurrentRuntime()) options.onOcrSummary?.(summary);
};

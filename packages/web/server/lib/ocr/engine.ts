import { z } from 'zod';

export type OcrEngineInput = {
  bytes: Uint8Array;
  mimeType: string;
  languages: string[];
  signal: AbortSignal;
};

export type OcrEngineResult = { text: string; engine: string };

export type OcrEngine = {
  name: string;
  extract(input: OcrEngineInput): Promise<OcrEngineResult>;
};

export type OcrFailureCode = 'unavailable' | 'timeout' | 'upstream' | 'invalid_response';

export class OcrEngineError extends Error {
  readonly code: OcrFailureCode;

  constructor(code: OcrFailureCode, message: string) {
    super(message);
    this.name = 'OcrEngineError';
    this.code = code;
  }
}

export const isHttpOcrEndpointAllowed = (value: string): boolean => {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
};

const jsonTextSchema = z.object({ text: z.string() });

export const createHttpOcrEngine = (options: { endpoint: string; apiKey: string }): OcrEngine | null => {
  if (!isHttpOcrEndpointAllowed(options.endpoint)) return null;
  return {
    name: 'http',
    async extract(input) {
      const headers = {
        'Content-Type': input.mimeType,
        Accept: 'text/plain, application/json',
        'X-OCR-Languages': input.languages.join(','),
      };
      if (options.apiKey) Object.assign(headers, { Authorization: `Bearer ${options.apiKey}` });

      let response: Response;
      try {
        response = await fetch(options.endpoint, {
          method: 'POST',
          headers,
          body: new Uint8Array(input.bytes),
          signal: input.signal,
          redirect: 'error',
        });
      } catch (error) {
        if (input.signal.aborted) throw new OcrEngineError('timeout', 'The OCR service timed out');
        throw new OcrEngineError('unavailable', error instanceof Error ? error.message : 'The OCR service is unreachable');
      }

      if (!response.ok) {
        throw new OcrEngineError('upstream', `The OCR service returned status ${response.status}`);
      }
      const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
      if (contentType.includes('application/json')) {
        const parsed = jsonTextSchema.safeParse(await response.json().catch(() => null));
        if (!parsed.success) {
          throw new OcrEngineError('invalid_response', 'The OCR service returned an unexpected JSON body');
        }
        return { text: parsed.data.text, engine: 'http' };
      }
      return { text: await response.text(), engine: 'http' };
    },
  };
};

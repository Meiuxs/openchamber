import { z } from 'zod'
import { runtimeFetch } from '@/lib/runtime-fetch'

const ocrResponseSchema = z.object({
  text: z.string(),
  engine: z.string().optional(),
  truncated: z.boolean().optional(),
  characters: z.number().int().nonnegative().optional(),
})

const ocrRefusalSchema = z.object({ code: z.string().optional() })

export async function requestImageText(
  input: { mimeType: string; data: string; languages?: string[] },
  options?: { isCurrentRuntime?: () => boolean },
): Promise<{ text: string; engine: string; truncated: boolean; characters: number } | null> {
  if (options?.isCurrentRuntime && !options.isCurrentRuntime()) {
    throw new Error("The image was not read because the runtime changed.")
  }
  const response = await runtimeFetch("/api/openchamber/ocr", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  })
  if (response.status === 503 || response.status === 403) {
    const refusal = ocrRefusalSchema.safeParse(await response.json().catch(() => null))
    if (refusal.success && (refusal.data.code === "ocr_disabled" || refusal.data.code === "enterprise_mode")) {
      return null
    }
    if (response.status === 403) throw new Error("OCR request was denied")
    throw new Error("The OCR service is unavailable")
  }
  if (!response.ok) throw new Error(`OCR request failed with status ${response.status}`)
  const parsed = ocrResponseSchema.safeParse(await response.json().catch(() => null))
  if (!parsed.success) throw new Error("OCR response was not understood")
  return {
    text: parsed.data.text,
    engine: parsed.data.engine ?? "http",
    truncated: parsed.data.truncated === true,
    characters: parsed.data.characters ?? parsed.data.text.length,
  }
}

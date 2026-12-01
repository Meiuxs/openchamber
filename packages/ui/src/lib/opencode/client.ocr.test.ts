import { afterEach, describe, expect, spyOn, test } from "bun:test"

import { opencodeClient } from "./client"

const restores: Array<() => void> = []
afterEach(() => {
  while (restores.length > 0) restores.pop()?.()
})

const mockFetch = (response: () => Response) => {
  const spy = spyOn(globalThis, "fetch").mockImplementation(async () => response())
  restores.push(() => spy.mockRestore())
  return spy
}

describe("extractImageText", () => {
  test("posts the image and returns the extracted text", async () => {
    const fetchSpy = mockFetch(() => Response.json({ text: "HTTP 500", engine: "http", truncated: false }))
    const result = await opencodeClient.extractImageText({ mimeType: "image/png", data: "aGVsbG8=" })
    expect(result).toEqual({
      text: "HTTP 500",
      engine: "http",
      truncated: false,
      characters: 8,
    })
    const [input, init] = fetchSpy.mock.calls[0] ?? []
    expect(String(input)).toContain("/api/openchamber/ocr")
    expect(init?.method).toBe("POST")
  })

  test("returns null when OCR is disabled or unavailable", async () => {
    mockFetch(() => Response.json({ code: "ocr_disabled" }, { status: 503 }))
    expect(await opencodeClient.extractImageText({ mimeType: "image/png", data: "aGVsbG8=" })).toBeNull()
  })

  test("returns null when enterprise mode has no pinned service", async () => {
    mockFetch(() => Response.json({ code: "enterprise_mode" }, { status: 403 }))
    expect(await opencodeClient.extractImageText({ mimeType: "image/png", data: "aGVsbG8=" })).toBeNull()
  })

  test("throws on other failures", async () => {
    mockFetch(() => new Response("nope", { status: 500 }))
    let error: unknown
    try {
      await opencodeClient.extractImageText({ mimeType: "image/png", data: "aGVsbG8=" })
    } catch (caught) {
      error = caught
    }
    expect(error).toBeInstanceOf(Error)
    expect(error instanceof Error ? error.message : '').toContain("500")
  })
})

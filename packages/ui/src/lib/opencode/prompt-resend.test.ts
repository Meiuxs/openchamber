import { describe, expect, test } from "bun:test"

import { markUndeliveredTransportFailure } from "@/lib/relay/transport-error"
import { resendWhileUndelivered, stopPendingResends } from "./prompt-resend"

describe("prompt resends", () => {
  test("a definite unreachable failure is resent with the same send", async () => {
    let attempts = 0
    const send = async () => {
      attempts += 1
      if (attempts < 2) throw markUndeliveredTransportFailure(new Error("OpenCode could not be reached"))
      return "ok"
    }
    expect(await resendWhileUndelivered("ses_resend_ok", send, () => {})).toBe("ok")
    expect(attempts).toBe(2)
  })

  test("an ambiguous failure is handed back at once, because OpenCode may have it", async () => {
    let attempts = 0
    const send = async () => {
      attempts += 1
      throw new Error("connection reset")
    }
    await expect(resendWhileUndelivered("ses_resend_ambiguous", send, () => {})).rejects.toThrow("connection reset")
    expect(attempts).toBe(1)
  })

  test("stopping the session ends a resend that is already waiting", async () => {
    let attempts = 0
    const send = async () => {
      attempts += 1
      throw markUndeliveredTransportFailure(new Error("OpenCode could not be reached"))
    }
    const pending = resendWhileUndelivered("ses_resend_stop", send, () => {})
    setTimeout(() => stopPendingResends("ses_resend_stop"), 100)
    await expect(pending).rejects.toThrow("OpenCode could not be reached")
    expect(attempts).toBe(1)
  })
})

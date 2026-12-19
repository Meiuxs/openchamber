import type { OpenCodeEvent } from "@opencode/client"
import { z } from "zod"
import { isEphemeralGenerationMetadata } from "@/lib/sessionEphemeralMetadata"
import { subscribeRuntimeEndpointWillChange } from "@/lib/runtime-switch"
import type { SyncEvent } from "../events"
import type {
  FilePart,
  JsonValue,
  Message,
  Metadata,
  ModelRef,
  Session,
  StructuredError,
  TokenUsageInfo,
} from "../model"

export type SessionPatch = {
  title?: string
  directory?: string
  projectID?: string
  subpath?: string | null
  agent?: string
  model?: ModelRef
  cost?: number
  tokens?: TokenUsageInfo
  permissions?: Session["permissions"]
  revert?: Session["revert"] | null
  outcome?: Session["outcome"]
  metadata?: Metadata
  time?: Partial<Omit<Session["time"], "archived">> & { archived?: number | null }
}

export type MessagePatch = {
  time?: { created?: number; firstToken?: number; streamed?: number; completed?: number }
  finish?: Extract<Message, { role: "assistant" }>["finish"]
  error?: StructuredError
  cost?: number
  tokens?: TokenUsageInfo
  snapshot?: { start?: string; end?: string; files?: string[] }
  retry?: Extract<Message, { role: "assistant" }>["retry"] | null
  shell?: { status: "running" | "exited" | "timeout" | "killed"; exit?: number; signal?: string; output?: Extract<Message, { role: "shell" }>["output"] }
}

export type ToolTransition =
  | { kind: "input"; raw: string }
  | { kind: "called"; input: Record<string, JsonValue>; executed: boolean; start: number }
  | { kind: "progress"; metadata: Metadata }
  | { kind: "success"; output: string; attachments?: FilePart[]; metadata?: Metadata; executed: boolean; end: number }
  | { kind: "failed"; error: string; errorType?: string; output?: string; metadata?: Metadata; executed: boolean; end: number }

export type ForkSyncEvent =
  | { type: "openchamber.permission-auto-accept"; properties: { sessions: Record<string, boolean>; modes?: Record<string, "ask" | "safety" | "auto">; revision?: number; spaceId?: string } }
  | { type: "openchamber.permission-left-for-user"; properties: { permissionId: string; sessionId: string; directory: string | null; spaceId?: string } }

const ephemeralGenerationIDs = new Set<string>()
subscribeRuntimeEndpointWillChange(() => ephemeralGenerationIDs.clear())

export const isKnownEphemeralGenerationSession = (sessionID: string | null | undefined): boolean => (
  sessionID !== null && sessionID !== undefined && ephemeralGenerationIDs.has(sessionID)
)

const wireEventSessionIDSchema = z.object({
  data: z.object({ sessionID: z.string().optional().catch(undefined) }).optional().catch(undefined),
})

const wireEventSessionID = (event: OpenCodeEvent): string | undefined => {
  const parsed = wireEventSessionIDSchema.safeParse(event)
  return parsed.success ? parsed.data.data?.sessionID : undefined
}

export function withForkWireEventFilter(
  translate: (event: OpenCodeEvent) => SyncEvent[],
): (event: OpenCodeEvent) => SyncEvent[] {
  return (event) => {
    const wireSessionID = wireEventSessionID(event)
    if (wireSessionID) {
      if (event.type === "session.created") {
        if (isEphemeralGenerationMetadata(event.data.metadata)) {
          ephemeralGenerationIDs.add(wireSessionID)
          return []
        }
      } else if (event.type === "session.deleted") {
        ephemeralGenerationIDs.delete(wireSessionID)
      } else if (ephemeralGenerationIDs.has(wireSessionID)) {
        return []
      }
    }
    return translate(event)
  }
}

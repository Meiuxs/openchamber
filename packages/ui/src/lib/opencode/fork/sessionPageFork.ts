import { isEphemeralGenerationSession } from '@/lib/sessionEphemeralMetadata'
import { sessionPageHiddenCountSchema, type SessionPage } from '../session-page'

export function withForkSessionPage(response: unknown, page: SessionPage): SessionPage {
  const sessions = page.sessions.filter((session) => !isEphemeralGenerationSession(session))
  const hiddenCountResult = sessionPageHiddenCountSchema.safeParse(response)
  const upstreamHidden = hiddenCountResult.success ? hiddenCountResult.data.hiddenCount ?? 0 : 0
  const hiddenCount = upstreamHidden + (page.sessions.length - sessions.length)
  if (sessions.length === page.sessions.length && hiddenCount === 0) return page
  const next: SessionPage = { ...page, sessions }
  if (hiddenCount > 0) next.hiddenCount = hiddenCount
  return next
}

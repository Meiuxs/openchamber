/**
 * The one thing the detail and the list still read from the old rail: whether
 * the session a run is polling right now is working.
 */
import { useWaitingBlink } from '@/hooks/useDurationTicker';
import { cn } from '@/lib/utils';

export const SessionDot = ({ status, label }: { status: 'busy' | 'idle' | null; label: string }) => {
  // A session that is working blinks every other second; a finished one stays still.
  const dim = useWaitingBlink(status === 'busy');
  if (!status) return null;
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={cn(
        'size-1.5 rounded-full',
        status === 'busy' ? 'bg-[var(--status-info)]' : 'bg-[var(--status-success)]',
        dim,
      )}
    />
  );
};

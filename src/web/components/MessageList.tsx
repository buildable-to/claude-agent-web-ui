import { useEffect, useRef } from 'react';
import type { SessionStatus } from '@shared/protocol';
import type { Turn } from '@/lib/transcript';
import { TurnView } from './TurnView';

type Props = {
  turns: Turn[];
  status: SessionStatus | 'connecting';
  loading: boolean;
  projectName: string;
  onSuggest: (text: string) => void;
  /** Send a refused message again (the out of credits note's button). */
  onRetry?: (uuid: string) => void;
  /** Empty-state copy; the defaults suit a code project, Buildable passes its own. */
  kicker?: string;
  title?: string;
  blurb?: string;
  suggestions?: string[];
  /** No manuals in this chat: the "Browse skills" pill is not offered. */
  noSkills?: boolean;
};

const SNAP_PX = 64;

const SUGGESTIONS = [
  'Walk me through how this project is structured',
  'Find the riskiest code here and explain why',
  'Run the tests and fix whatever fails',
];

function Skeleton() {
  return (
    <div className="space-y-4 pt-2" aria-label="Loading conversation">
      <div className="ml-auto h-10 w-2/5 rounded-xl bg-panel-2 breathe" />
      <div className="h-24 w-4/5 rounded-xl bg-panel-2 breathe" />
      <div className="h-8 w-1/2 rounded-xl bg-panel-2 breathe" />
    </div>
  );
}

export function MessageList({
  turns,
  status,
  loading,
  projectName,
  onSuggest,
  onRetry,
  kicker,
  title = 'What are we building?',
  blurb,
  suggestions = SUGGESTIONS,
  noSkills = false,
}: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onScroll = () => {
      stick.current = el.scrollHeight - el.scrollTop - el.clientHeight <= SNAP_PX;
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [turns, status]);

  // …and when the content grows on its own while the engineer is at the
  // bottom: a sheet picture the agent posted loads after its turn did, and
  // the chat stayed up above it while the agent kept working (ezdxf-flask
  // #723, Luka 2026-10-12)
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current, inner = body.current;
    if (!el || !inner || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(inner);
    return () => ro.disconnect();
  }, []);

  return (
    <div ref={ref} className="min-h-0 flex-1 overflow-y-auto">
      <div ref={body} className="mx-auto max-w-3xl space-y-5 px-6 py-6 max-sm:px-4">
        {loading && <Skeleton />}

        {!loading && turns.length === 0 && (
          <div className="rise pt-20 max-sm:pt-6">
            <div className="px-6 py-6 text-center">
              <p className="text-[11px] font-semibold tracking-[0.3em] text-ink-3 uppercase">
                {kicker ?? `Claude Agent · ${projectName}`}
              </p>
              <h2 className="font-display mt-3 text-[26px] leading-tight font-semibold text-ink text-balance">
                {title}
              </h2>
              <p className="mx-auto mt-3 max-w-md text-[13px] leading-relaxed text-ink-2">
                {blurb ??
                  'Claude can read and edit files and run commands in this project. It asks before anything it isn’t already allowed to do.'}
              </p>
              <div className="mt-6 flex flex-wrap justify-center gap-2">
                {suggestions.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => onSuggest(s)}
                    className="pill active:translate-y-px"
                  >
                    {s}
                  </button>
                ))}
                {!noSkills && (
                  <button
                    type="button"
                    onClick={() => onSuggest('/')}
                    className="pill border-accent/40 text-accent active:translate-y-px"
                    title="Type / in the composer to see every skill"
                  >
                    Browse skills <span className="font-mono">/</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {turns.map((turn) => (
          <TurnView key={turn.id} turn={turn} onRetry={onRetry} />
        ))}

      </div>
    </div>
  );
}

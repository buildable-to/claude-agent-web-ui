import { AlertTriangle, Eye, FileText, Info } from 'lucide-react';
import { memo, useState } from 'react';
import { splitMentions } from '@/lib/mentions';
import { useMentions } from '@/lib/mentionsLive';
import { isPicturePath, splitAttachments } from '@/lib/attachments';
import { splitViewing } from '@/lib/studio';
import { chosenNames } from '@/lib/spot';
import { showLine, useViewing } from '@/lib/viewingLive';
import { HIDDEN_TOOLS, NO_RESPONSE, type Block, type ToolBlock, type ToolImage, type Turn } from '@/lib/transcript';
import Markdown from './Markdown';
import { Mention } from './Mention';
import { ElementChip, pointedElements } from './ElementChip';
import { FanOut } from './AgentBoard';
import { isFanOut } from '@/lib/agents';
import { Steps } from './Steps';
import { Lightbox } from './Lightbox';
import { saidAtLabel } from '@/lib/saidAt';

type Piece = { kind: 'text'; text: string } | { kind: 'steps'; blocks: ToolBlock[] };

/** The agent's words, and between them the stretches of work. */
function groupBlocks(blocks: Block[]): Piece[] {
  const pieces: Piece[] = [];
  let run: ToolBlock[] = [];
  const flush = () => {
    if (run.length) pieces.push({ kind: 'steps', blocks: run });
    run = [];
  };
  for (const b of blocks) {
    if (b.type === 'text') {
      const text = b.text.trim();
      if (!text || text === NO_RESPONSE) continue;
      flush();
      pieces.push({ kind: 'text', text: b.text });
    } else if (!HIDDEN_TOOLS.has(b.name)) {
      run.push(b);
    }
  }
  flush();
  return pieces;
}

/** More chosen names than this are counted. */
const CHIPS = 12;

/** The pictures the engineer sent, small in their bubble; click for large. */
function SentPictures({ images, below, big = false }: { images: ToolImage[]; below: boolean; big?: boolean }) {
  const [shown, setShown] = useState<number | null>(null);
  return (
    <div className={`flex flex-wrap gap-1.5 ${below ? 'mt-2' : ''}`}>
      {images.map((im, i) => (
        <button
          key={i}
          type="button"
          onClick={() => setShown(i)}
          title="See the picture"
          className={`block overflow-hidden rounded-[10px] border border-white/15 bg-black/20 ${big ? 'h-44 max-w-full' : 'h-24 max-w-48'}`}
        >
          {im.data ? (
            <img src={`data:${im.mediaType};base64,${im.data}`} alt="" className="h-full w-auto object-cover" />
          ) : (
            <span className="flex h-full items-center px-3 text-[12px] text-white/70">picture</span>
          )}
        </button>
      ))}
      {shown !== null && (
        <Lightbox pictures={images.map((image) => ({ image }))} index={shown} onClose={() => setShown(null)} />
      )}
    </div>
  );
}

type TurnProps = {
  turn: Turn;
  /** Send a refused message again as it was (the out of credits note). */
  onRetry?: (uuid: string) => void;
};

function SaidAt({ at, className = '' }: { at: number; className?: string }) {
  return (
    <time dateTime={new Date(at).toISOString()} title={new Date(at).toLocaleString()} className={`text-[11px] text-ink-3 ${className}`}>
      {saidAtLabel(at)}
    </time>
  );
}

export const TurnView = memo(function TurnView({ turn, onRetry }: TurnProps) {
  const mentions = useMentions();
  const marks = mentions.marks.map((m) => m.mark);
  const viewing = useViewing();
  const views = viewing?.views ?? [];
  if (turn.kind === 'user') {
    // the looking-at line the composer put in front of the words is folded
    // back off: a small grey line above the bubble says what the agent was
    // told the engineer was looking at, and the bubble holds only their words
    // and the attached files' lines off the end: the pictures show as
    // themselves, any other file as its name
    const { viewing, text: said } = splitViewing(turn.text);
    const { text, files } = splitAttachments(said);
    const others = files.filter((f) => !isPicturePath(f));
    // asked on the spot: the bubble shows what was chosen, its picture and its names, over the words
    const chosen = chosenNames(viewing);
    const pointed = pointedElements(splitMentions(text), (token) =>
      mentions.library.find((e) => e.id === token) ?? mentions.marks.find((x) => x.element.id === token)?.element,
    );
    return (
      <div className="rise flex flex-col items-end pl-10">
        {viewing && !chosen.length && (
          <button
            type="button"
            className="mb-1 flex max-w-[min(34rem,78%)] max-sm:max-w-[88%] items-center gap-1 text-[11px] text-ink-3 hover:text-ink"
            title="What the agent was told you were looking at — click to show it in the studio"
            onClick={() => showLine(viewing)}
          >
            <Eye className="size-3 shrink-0" />
            <span className="truncate">{viewing.replace(/ \[[^\]]+\]$/, '')}</span>
          </button>
        )}
        <div className="max-w-[min(34rem,78%)] max-sm:max-w-[88%] rounded-[18px] rounded-br-[5px] border border-line-2 bg-bubble px-3.5 py-2 text-[13.5px] leading-[1.5] whitespace-pre-wrap break-words text-white shadow-[0_1px_2px_rgba(0,0,0,.25)]">
          {chosen.length > 0 && (
            <div className="mb-2">
              {turn.images.length > 0 && <SentPictures images={turn.images} below={false} big />}
              <div className="mt-2 flex flex-wrap gap-1" title="What was chosen in the 3D">
                {chosen.slice(0, CHIPS).map((name, i) => (
                  <span key={i} className="rounded-[5px] border border-white/15 bg-black/20 px-1.5 py-0.5 text-[11.5px]">
                    {name}
                  </span>
                ))}
                {chosen.length > CHIPS && (
                  <span className="px-1 py-0.5 text-[11.5px] text-white/70" title={chosen.slice(CHIPS).join(', ')}>
                    +{chosen.length - CHIPS}
                  </span>
                )}
              </div>
            </div>
          )}
          {splitMentions(text).map((part, i) =>
            typeof part === 'string' ? part : <Mention key={i} token={part.mention} light />,
          )}
          {/* the elements the sentence points at, as a file is shown: picture, name, kind; a click opens it */}
          {pointed.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {pointed.map((p) => (
                <ElementChip key={p.token} el={p} sent />
              ))}
            </div>
          )}
          {turn.images.length > 0 && !chosen.length && <SentPictures images={turn.images} below={!!text} />}
          {others.length > 0 && (
            <div className={`flex flex-wrap gap-1.5 ${text || turn.images.length ? 'mt-2' : ''}`}>
              {others.map((f) => (
                <span
                  key={f}
                  title={f}
                  className="flex max-w-full items-center gap-1.5 rounded-[10px] border border-white/15 bg-black/20 px-2.5 py-1.5 text-[12px]"
                >
                  <FileText className="size-3.5 shrink-0 text-white/70" />
                  <span className="truncate">{f.slice(f.lastIndexOf('/') + 1)}</span>
                </span>
              ))}
            </div>
          )}
        </div>
        {turn.at && <SaidAt at={turn.at} className="mt-1" />}
      </div>
    );
  }

  // Out of credits: not an error. What happened, the way out as a real
  // button, and the refused message one press from going again.
  if (turn.kind === 'note' && turn.credits) {
    const { url, action, retry } = turn.credits;
    const btn = 'inline-flex h-8 items-center rounded-md px-3 text-[12.5px] font-medium transition-colors duration-150';
    return (
      <div className="rise rounded-lg border border-line bg-panel-2 px-3.5 py-3 text-[12.5px] text-ink-2" role="status">
        <p className="whitespace-pre-wrap break-words text-ink">{turn.text}</p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {url && (
            <a href={url} target="_blank" rel="noreferrer" className={`${btn} bg-ink text-paper hover:opacity-90`}>
              {action ?? 'See plans'}
            </a>
          )}
          {retry && onRetry && (
            <button
              type="button"
              onClick={() => onRetry(retry)}
              className={`${btn} border border-line-2 text-ink hover:bg-panel-3`}
              title="Send your last message again, once you have credits"
            >
              Send again
            </button>
          )}
        </div>
      </div>
    );
  }

  if (turn.kind === 'note') {
    const error = turn.level === 'error';
    return (
      <div
        className={`rise flex items-start gap-2 rounded-lg px-3.5 py-2.5 text-[12.5px] ${
          error ? 'bg-danger-soft text-danger' : 'bg-panel-2 text-ink-2'
        }`}
      >
        {error ? <AlertTriangle className="mt-0.5 size-3.5 shrink-0" /> : <Info className="mt-0.5 size-3.5 shrink-0" />}
        <span className="whitespace-pre-wrap break-words">{turn.text}</span>
      </div>
    );
  }

  // Whether the agent is still at it is the work line's job (WorkLine,
  // pinned above the composer), not the turn's.
  const pieces = groupBlocks(turn.blocks);

  // The agent speaks without a box: its mark at the left, its words as text,
  // the stretches of work as one quiet line between them.
  return (
    <div className="flex gap-3 pr-6">
      <span
        className="mt-[3px] grid size-5 shrink-0 place-items-center rounded-full bg-panel-2 text-accent"
        aria-hidden
      >
        <svg viewBox="0 0 24 24" className="size-3" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
          <path d="M12 3l1.9 5.6 5.6 1.9-5.6 1.9L12 18l-1.9-5.6L4.5 10.5l5.6-1.9z" />
        </svg>
      </span>
      <div className="min-w-0 flex-1 space-y-2.5">
        {pieces.map((piece, i) => {
          if (piece.kind === 'text') {
            const streamingText = turn.open && i === pieces.length - 1;
            return (
              <div key={i} className="rise text-[13.5px] leading-[1.6] text-ink">
                <Markdown marks={marks} views={views}>
                  {piece.text}
                </Markdown>
                {streamingText && (
                  <span className="ml-0.5 inline-block h-[1.1em] w-[2px] translate-y-[3px] bg-accent breathe" aria-hidden />
                )}
              </div>
            );
          }
          if (isFanOut(piece.blocks)) return <FanOut key={i} blocks={piece.blocks} live={turn.open} />;
          return <Steps key={i} blocks={piece.blocks} live={turn.open} />;
        })}
        {turn.at && !turn.open && <SaidAt at={turn.at} className="block" />}
      </div>
    </div>
  );
});

// An element a sentence points at ("@fdf17844"), shown the way a file is: a
// small picture, its name, its kind. In the composer it carries a cross that
// takes the mention out; in a sent bubble it opens the element.
// The picture is the library's own outline of the element (the same one a
// library card and the agent's element rows show), asked of the page that
// embeds us; where there is no such page, or it does not answer, a box.
import { Box, X } from 'lucide-react';
import { useState } from 'react';
import { parentOrigin } from '@/lib/page';

export type PointedElement = { token: string; label: string; kind: string };

/** The elements a sentence points at, once each, in the order they come. */
export function pointedElements(
  parts: Array<string | { mention: string }>,
  find: (token: string) => { name: string; kind: string } | undefined,
): PointedElement[] {
  const seen = new Set<string>();
  const out: PointedElement[] = [];
  for (const part of parts) {
    if (typeof part === 'string' || seen.has(part.mention)) continue;
    seen.add(part.mention);
    const el = find(part.mention);
    if (el) out.push({ token: part.mention, label: el.name || part.mention, kind: el.kind });
  }
  return out;
}

function Picture({ id, className }: { id: string; className: string }) {
  const origin = parentOrigin();
  const [failed, setFailed] = useState(false);
  if (!origin || failed) return <Box className="size-4 shrink-0 text-ink-3" />;
  return (
    <img
      src={`${origin}/element-v4/saved/${encodeURIComponent(id)}/thumb.svg?view=side`}
      alt=""
      loading="lazy"
      onError={() => setFailed(true)}
      className={className}
    />
  );
}

export function ElementChip({
  el,
  onRemove,
  sent,
}: {
  el: PointedElement;
  onRemove?: () => void;
  sent?: boolean;
}) {
  const origin = parentOrigin();
  if (sent) {
    return (
      <button
        type="button"
        title={`${el.label} — open it`}
        disabled={!origin}
        onClick={() => origin && window.open(`${origin}/element-v4/saved/${encodeURIComponent(el.token)}/studio`, '_blank')}
        className="flex max-w-full items-center gap-2 rounded-[10px] border border-white/15 bg-black/20 py-1 pr-2.5 pl-1.5 text-left text-[12px] hover:border-white/30 disabled:hover:border-white/15"
      >
        <span className="grid size-8 shrink-0 place-items-center overflow-hidden rounded-md bg-black">
          <Picture id={el.token} className="size-full object-contain p-0.5" />
        </span>
        <span className="min-w-0">
          <span className="block truncate font-medium">{el.label}</span>
          {el.kind && <span className="block truncate text-[11px] text-white/60">{el.kind}</span>}
        </span>
      </button>
    );
  }
  return (
    <span className="relative">
      <span
        title={`${el.label} · @${el.token}`}
        className="flex h-14 max-w-56 items-center gap-2 rounded-lg border border-line-2 bg-panel-2 pr-3 pl-1.5"
      >
        <span className="grid size-11 shrink-0 place-items-center overflow-hidden rounded-md bg-black">
          <Picture id={el.token} className="size-full object-contain p-0.5" />
        </span>
        <span className="min-w-0">
          <span className="block truncate text-[12px] font-medium text-ink">{el.label}</span>
          <span className="block truncate text-[11px] text-ink-3">{el.kind || 'element'}</span>
        </span>
      </span>
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          title="Leave this element out"
          aria-label={`Leave ${el.label} out`}
          className="absolute -top-1.5 -right-1.5 rounded-full border border-line-2 bg-panel-3 p-0.5 text-ink-2 hover:text-ink"
        >
          <X className="size-3" />
        </button>
      )}
    </span>
  );
}

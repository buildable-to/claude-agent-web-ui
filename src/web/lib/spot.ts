// ASKED ON THE SPOT: the engineer marked a place in the studio's 3D and typed there. The page posts the words, the
// line that names what was chosen and a picture of it; the chat sends them as a message of its own and tells the
// page how it goes, so the answer can stand where it was asked.
import type { ToolImage, Turn } from './transcript';
import { LOOKING_AT } from './studio';

export type SpotAsk = { id: string; text: string; line: string; picture: ToolImage | null };

const PICTURE = /^image\/(jpeg|png|webp)$/;

/** An `ask` off the wire, or null when it is not one. */
export function readSpotAsk(m: Record<string, unknown>): SpotAsk | null {
  if (m.type !== 'ask' || typeof m.id !== 'string' || !m.id) return null;
  const text = typeof m.text === 'string' ? m.text.trim() : '';
  const line = typeof m.line === 'string' ? m.line.trim() : '';
  if (!text || !line.startsWith(LOOKING_AT) || line.includes('\n')) return null;
  const p = m.picture as Record<string, unknown> | null | undefined;
  const picture =
    p && typeof p === 'object' && typeof p.data === 'string' && p.data && typeof p.mediaType === 'string' && PICTURE.test(p.mediaType)
      ? { mediaType: p.mediaType, data: p.data }
      : null;
  return { id: m.id, text, line, picture };
}

/** What was chosen, by name, read off the line; empty for a line of what is merely on screen. */
export function chosenNames(line: string | null): string[] {
  const m = line ? /· chosen in the 3D: (.+?) · where/.exec(line) : null;
  return m ? m[1]!.split(', ').filter(Boolean) : [];
}

export type SpotState = { state: 'working' | 'question' | 'done' | 'gone'; text: string; together?: boolean };

/** How the message `sent` goes: its answer is the last words said after it, once the agent rests. Messages sent while
 *  the agent works are answered in one go: `together` says the words may answer another one too. `gone`: another
 *  conversation is on screen. */
export function spotState(turns: readonly Turn[], sent: string, status: string): SpotState {
  const at = turns.findIndex((t) => t.kind === 'user' && t.id === sent);
  if (at < 0) return { state: 'gone', text: '' };
  const rest = turns.slice(at + 1);
  if (status === 'requires_action') return { state: 'question', text: '' };
  const together = rest.some((t) => t.kind === 'user');
  if (status !== 'idle' || rest.every((t) => t.kind === 'user')) return { state: 'working', text: '' };
  for (let i = rest.length - 1; i >= 0; i--) {
    const t = rest[i]!;
    if (t.kind === 'note') return { state: 'done', text: t.text, together };
    if (t.kind !== 'assistant') continue;
    const said = t.blocks.filter((b) => b.type === 'text' && b.text.trim());
    const last = said[said.length - 1];
    if (last && last.type === 'text') return { state: 'done', text: last.text.trim(), together };
  }
  return { state: 'done', text: '', together };
}

/** The picture's bytes, as the upload takes them. */
export function pictureBlob(p: ToolImage): Blob {
  const raw = atob(p.data);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return new Blob([bytes], { type: p.mediaType });
}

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

export type SpotState = { state: 'waiting' | 'working' | 'question' | 'done' | 'gone'; text: string; together?: boolean };

/** A sent ask, followed. `seen`: its message has been in the transcript. `told`: what the page was last told. `after`:
 *  how many messages the engineer had sent when it was told the answer. `waits`: it was sent while the agent was on something else, and its
 *  turn has not come. */
export type Spot = { sent: string; text: string; waits: boolean; seen: boolean; told: SpotState; after: number };
export const newSpot = (sent: string, text: string, waits = false): Spot => ({ sent, text, waits, seen: false, told: { state: 'working', text: '' }, after: 0 });

/** Its turn has come: the agent rested, or a reply ended after the message was sent. */
function turnCame(turns: readonly Turn[], sent: string, status: string): boolean {
  if (status === 'idle' || status === 'closed') return true;
  const at = turns.findIndex((t) => t.kind === 'user' && t.id === sent);
  return turns.slice(at + 1).some((t) => t.kind === 'assistant' && !t.open && !!lastWords(t));
}

// a note that is the end of the story: an error, out of credits, work that was stopped; not "context was compacted"
const ends = (t: Turn) => t.kind === 'note' && (t.level === 'error' || !!t.credits || !!t.stoppedWork);

/** The last words of a reply, or null where it says none. */
function lastWords(t: Turn): string | null {
  if (t.kind !== 'assistant') return null;
  const said = t.blocks.filter((b) => b.type === 'text' && b.text.trim());
  const last = said[said.length - 1];
  return last && last.type === 'text' ? last.text.trim() : null;
}

/** How the message `sent` goes: its answer is the last words said after it, once the agent rests. Messages sent while
 *  the agent works are answered in one go: `together` says the words may answer another one too. `gone`: it is not in
 *  this conversation. */
export function spotState(turns: readonly Turn[], sent: string, status: string): SpotState {
  const at = turns.findIndex((t) => t.kind === 'user' && t.id === sent);
  if (at < 0) return { state: 'gone', text: '' };
  const rest = turns.slice(at + 1);
  if (status === 'requires_action') return { state: 'question', text: '' };
  const together = rest.some((t) => t.kind === 'user');
  const rests = status === 'idle' || status === 'closed';
  if (!rests || rest.every((t) => t.kind === 'user')) return { state: 'working', text: '' };
  // Messages that waited are often answered one after the other, each in a reply of its own, all after the last of
  // them: as many replies as messages, and this one's is the first. Fewer replies: they were answered in one.
  const asked = rest.filter((t) => t.kind === 'user').length;
  const replies = rest.slice(rest.map((t) => t.kind).lastIndexOf('user') + 1).flatMap((t) => lastWords(t) ?? []);
  if (asked && replies.length === asked + 1 && !rest.some(ends)) return { state: 'done', text: replies[0]!, together: false };
  for (let i = rest.length - 1; i >= 0; i--) {
    const t = rest[i]!;
    if (t.kind === 'note' && ends(t)) return { state: 'done', text: t.text, together };
    const words = lastWords(t);
    if (words) return { state: 'done', text: words, together };
  }
  return { state: 'done', text: '', together };
}

/** One look at a followed ask: what to tell the page (null: nothing new), and whether it is followed on. An answered
 *  one is followed until the engineer sends the next message: a message sent while the agent was finishing something
 *  else is answered by the run after this one, and an error may come a moment after the rest. */
export function follow(spot: Spot, turns: readonly Turn[], status: string): { spot: Spot; tell: SpotState | null; keep: boolean } {
  let now = spotState(turns, spot.sent, status);
  if (now.state === 'gone' && !spot.seen) {
    // the same words twice in a row are one bubble: this ask is that one
    const same = [...turns].reverse().find((t) => t.kind === 'user');
    if (!same || same.kind !== 'user' || same.text !== spot.text) return { spot, tell: null, keep: true };
    return follow({ ...spot, sent: same.id }, turns, status);
  }
  // in line: what the agent does or asks now is about something else
  const waits = spot.waits && !turnCame(turns, spot.sent, status);
  if (waits && (now.state === 'working' || now.state === 'question')) now = { state: 'waiting', text: '' };
  const users = turns.filter((t) => t.kind === 'user').length;
  const answered = spot.after > 0;
  if (answered && (now.state === 'gone' || users > spot.after)) return { spot, tell: null, keep: false };
  const next: Spot = { ...spot, waits, seen: true, after: now.state === 'done' ? users : spot.after };
  if (now.state === spot.told.state && now.text === spot.told.text && !now.together === !spot.told.together) return { spot: next, tell: null, keep: true };
  return { spot: { ...next, told: now }, tell: now, keep: now.state !== 'gone' };
}

/** The picture's bytes, as the upload takes them. */
export function pictureBlob(p: ToolImage): Blob {
  const raw = atob(p.data);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return new Blob([bytes], { type: p.mediaType });
}

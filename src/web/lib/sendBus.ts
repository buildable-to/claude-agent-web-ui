// The chat box's send, for a button outside it: an element card's Use — in
// the chat, or in the studio's element popup — answers the agent as if the
// engineer had typed it, and every card of that element shows it is used.
let sender: ((text: string) => void) | null = null;
const titles = new Map<string, string>();
const answered = new Set<string>();
const listeners = new Set<() => void>();

export function setSender(fn: ((text: string) => void) | null) {
  sender = fn;
}

export function sendText(text: string): boolean {
  if (!sender) return false;
  sender(text);
  return true;
}

export function knowElement(id: string, title: string) {
  if (!titles.has(id)) titles.set(id, title);
}

export function isUsed(id: string): boolean {
  return answered.has(id);
}

export function onAnswers(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Use this element: the words the agent reads. */
export function chooseElement(id: string): boolean {
  const title = titles.get(id) ?? `element ${id}`;
  const ok = sendText(`Use ${title} (element ${id}).`);
  if (ok) {
    answered.add(id);
    listeners.forEach((fn) => fn());
  }
  return ok;
}

// The message being written, for a card outside the box: an element shown
// in a list ("show me the columns…") is SELECTED into the sentence, as an
// "@" pick would put it there, and the card shows that it is in.
let draftNow = '';
let editDraft: ((change: (draft: string) => string) => void) | null = null;
const draftListeners = new Set<() => void>();

export function setDraftEditor(fn: ((change: (draft: string) => string) => void) | null) {
  editDraft = fn;
}

/** The box says what it holds now. */
export function tellDraft(draft: string) {
  if (draft === draftNow) return;
  draftNow = draft;
  draftListeners.forEach((fn) => fn());
}

export function onDraft(fn: () => void): () => void {
  draftListeners.add(fn);
  return () => draftListeners.delete(fn);
}

const mentioned = (draft: string, id: string) => new RegExp(`(^|\\s)@${id}(?![A-Za-z0-9_.-])`).test(draft);

export function isSelected(id: string): boolean {
  return mentioned(draftNow, id);
}

/** Put the element into the sentence, or take it out again. False when no
 *  box is listening (a card outside a chat). */
export function toggleSelected(id: string): boolean {
  if (!editDraft) return false;
  editDraft((draft) => {
    if (mentioned(draft, id)) {
      return draft.replace(new RegExp(`(^|\\s)@${id}(?![A-Za-z0-9_.-]) ?`), '$1');
    }
    return `${draft && !/\s$/.test(draft) ? `${draft} ` : draft}@${id} `;
  });
  return true;
}

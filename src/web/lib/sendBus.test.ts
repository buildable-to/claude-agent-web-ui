import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isUsed, knowElement, onAnswers, sendText, setSender, chooseElement } from './sendBus';
import { isSelected, onDraft, setDraftEditor, tellDraft, toggleSelected } from './sendBus';

test('an element answer is sent as words and remembered for every card of it', () => {
  const sent: string[] = [];
  setSender((t) => sent.push(t));
  let heard = 0;
  const off = onAnswers(() => heard++);
  knowElement('508a662b', 'Column 600 × 600 × 15830');
  knowElement('508a662b', 'a later title does not replace the first');
  assert.equal(chooseElement('508a662b'), true);
  assert.deepEqual(sent, ['Use Column 600 × 600 × 15830 (element 508a662b).']);
  assert.equal(isUsed('508a662b'), true);
  assert.equal(heard, 1);
  off();
  setSender(null);
});

test('without a chat box nothing is sent and nothing is marked', () => {
  setSender(null);
  assert.equal(sendText('hello'), false);
  assert.equal(chooseElement('e2'), false);
  assert.equal(isUsed('e2'), false);
});

test('a shown element is selected into the message, and out again', () => {
  let draft = '';
  let told = 0;
  const stop = onDraft(() => (told += 1));
  setDraftEditor((change) => {
    draft = change(draft);
    tellDraft(draft);
  });
  assert.equal(isSelected('a1'), false);
  assert.equal(toggleSelected('a1'), true);
  assert.equal(draft, '@a1 ');
  assert.equal(isSelected('a1'), true);
  toggleSelected('b2');
  assert.equal(draft, '@a1 @b2 ');
  // words written after it stay; the element goes out with its space
  draft = 'make one like @a1 @b2 , 500 longer';
  tellDraft(draft);
  toggleSelected('a1');
  assert.equal(draft, 'make one like @b2 , 500 longer');
  assert.equal(isSelected('a1'), false);
  assert.equal(isSelected('b2'), true);
  // an id that only starts the same is another element
  assert.equal(isSelected('b'), false);
  assert.ok(told >= 3);
  stop();
  setDraftEditor(null);
  assert.equal(toggleSelected('a1'), false); // no box listening
});

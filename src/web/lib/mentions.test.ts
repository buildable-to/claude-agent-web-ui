import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  compareMarks,
  hrefToken,
  insertMention,
  linkMarks,
  matchMentions,
  mentionItems,
  mentionLabel,
  dropMention,
  mentionQuery,
  mentionQueryIn,
  splitMentions,
  type Mentions,
} from './mentions';

const M: Mentions = {
  project: 'p1',
  marks: [
    { mark: 'C10', element: { id: 'e3', name: 'Tall column', kind: 'column' }, count: 2, ids: ['o9', 'o10'] },
    { mark: 'C1', element: { id: 'e1', name: 'Corbel column 600×600', kind: 'column' }, count: 8, ids: ['o1'] },
    { mark: 'B1', element: { id: 'e2', name: 'Gutter beam', kind: 'beam' }, count: 1, ids: ['o5'] },
  ],
  library: [{ id: 'fc7b86b4', name: 'Purlin 250×350', kind: 'roof_beam' }],
};

test('the list is marks in natural order, then the library; an element inserts its id', () => {
  const items = mentionItems(M);
  assert.deepEqual(
    items.map((i) => i.label),
    ['B1', 'C1', 'C10', 'Purlin 250×350'],
  );
  assert.equal(items[1]!.hint, 'Corbel column 600×600 · 8 pieces');
  assert.equal(items[3]!.insert, 'fc7b86b4');
  assert.ok(compareMarks('C2', 'C10') < 0);
});

test('typing narrows by mark first, then by name, then by the hint', () => {
  const items = mentionItems(M);
  assert.deepEqual(matchMentions(items, 'c1').map((i) => i.label), ['C1', 'C10']);
  assert.deepEqual(matchMentions(items, 'gutter').map((i) => i.label), ['B1']);
  assert.deepEqual(matchMentions(items, '').length, 4);
});

test('the "@word" at the caret is found, and only there', () => {
  assert.deepEqual(mentionQuery('make @c', 7), { start: 5, query: 'c' });
  assert.deepEqual(mentionQuery('@', 1), { start: 0, query: '' });
  assert.equal(mentionQuery('mail me@home', 12), null); // not a word start
  assert.equal(mentionQuery('@C1 is fine', 11), null); // caret past the word
  assert.deepEqual(mentionQuery('@C1 and @B', 10), { start: 8, query: 'B' });
});

test('a pick replaces the word, adds a space, and says where the caret goes', () => {
  const r = insertMention('check @c please', 8, { start: 6 }, 'C1');
  assert.equal(r.value, 'check @C1 please');
  assert.equal(r.caret, 10);
  const end = insertMention('@', 1, { start: 0 }, 'B1');
  assert.deepEqual(end, { value: '@B1 ', caret: 4 });
});

test('the engineer bubble splits words from mentions; a pill wears the name', () => {
  assert.deepEqual(splitMentions('make @C1 deeper, check @fc7b86b4'), [
    'make ',
    { mention: 'C1' },
    ' deeper, check ',
    { mention: 'fc7b86b4' },
  ]);
  assert.deepEqual(mentionLabel('c1', M), {
    label: 'C1',
    title: 'Corbel column 600×600 · 8 pieces — click to light them up',
    mark: 'C1',
  });
  // a page may say what the click does there, in its own words
  const kinds = { ...M, marks: [{ mark: 'Columns', element: { id: '', name: 'Columns of this building', kind: 'column' }, count: 27, ids: [], does: 'show them alone in the 3D' }] };
  assert.equal(mentionLabel('columns', kinds).title, 'Columns of this building · 27 pieces — click to show them alone in the 3D');
  assert.equal(mentionLabel('fc7b86b4', M).label, 'Purlin 250×350');
  assert.equal(mentionLabel('Z9', M).mark, null);
});

test("marks in the agent's words become pills — whole words, never inside code or links", () => {
  const md = 'Set **C1** and C10 deeper; @B1 too.\n`C1` stays, [C1](http://x) stays.\n```\nC1 in code\n```\nC1x is not C1.';
  const out = linkMarks(md, ['C1', 'C10', 'B1']);
  assert.ok(out.includes('**[C1](mention:C1)**'));
  assert.ok(out.includes('[C10](mention:C10) deeper'));
  assert.ok(out.includes('[B1](mention:B1) too'));
  assert.ok(out.includes('`C1` stays, [C1](http://x) stays.'));
  assert.ok(out.includes('\nC1 in code\n'));
  assert.ok(out.includes('C1x is not [C1](mention:C1).'));
});

test('a spacing is not a mention — a stirrup run survives the composer', () => {
  // The run sentence an engineer types for a cage. Every "@" here is a
  // spacing, not a mark, and the bubble must echo it back unchanged.
  const run = 'closed Ø8 stirrups, run 12@100 | @200 | 12@100';
  assert.deepEqual(splitMentions(run), [run]);

  // the picker stays shut while that run is typed
  assert.equal(mentionQuery('run 12@100', 10), null);
  assert.equal(mentionQuery('run 12@100 | @200', 17), null);

  // and marks still work, bare "@" still opens the picker to browse
  assert.deepEqual(mentionQuery('stand it on @C', 14), { start: 12, query: 'C' });
  assert.deepEqual(mentionQuery('stand it on @', 13), { start: 12, query: '' });
  assert.deepEqual(splitMentions('@C1 at 200'), [{ mention: 'C1' }, ' at 200']);

  // the agent's own words: a spacing stays text, a mark still becomes a pill
  const out = linkMarks('B1 takes Ø8 @200 hoops.', ['B1']);
  assert.ok(out.includes('[B1](mention:B1)'));
  assert.ok(out.includes('Ø8 @200 hoops'));
});

test('a Georgian mark comes back from its percent-encoded link', () => {
  assert.equal(hrefToken('mention:%E1%83%A1%E1%83%95.9', 'mention:'), 'სვ.9');
  assert.equal(hrefToken('mention:BR-1', 'mention:'), 'BR-1');
  assert.equal(hrefToken('mention:50%', 'mention:'), '50%');
});

test('a name of several words stays a query while it is still part of a name', () => {
  const items = mentionItems({
    project: null,
    marks: [{ mark: 'C1', element: { id: 'e1', name: 'Corbel column', kind: 'column' }, count: 1, ids: ['o1'] }],
    library: [
      { id: 'a1', name: 'Roof beam 18 m', kind: 'roof_beam' },
      { id: 'a2', name: 'Column C1', kind: 'column' },
    ],
  });
  // one word: as before
  assert.deepEqual(mentionQueryIn('like @roof', 10, items), { start: 5, query: 'roof' });
  // the space no longer shuts it, and the second word narrows it
  assert.deepEqual(mentionQueryIn('like @roof ', 11, items), { start: 5, query: 'roof ' });
  assert.deepEqual(mentionQueryIn('like @roof beam 18', 18, items), { start: 5, query: 'roof beam 18' });
  assert.deepEqual(matchMentions(items, 'roof beam 18').map((i) => i.insert), ['a1']);
  // the pick replaces the whole phrase
  const at = mentionQueryIn('like @roof beam, longer', 15, items)!;
  assert.equal(insertMention('like @roof beam, longer', 15, at, 'a1').value, 'like @a1 , longer');
  // words that are no part of a name: the sentence went on
  assert.equal(mentionQueryIn('like @roof beam please', 22, items), null);
  // a finished mention is left alone, whatever follows it
  assert.equal(mentionQueryIn('@C1 is too long', 15, items), null);
  assert.equal(mentionQueryIn('@C1 col', 7, items), null);
  assert.equal(mentionQueryIn('@a2 column', 10, items), null);
  // a spacing is still not a mention
  assert.equal(mentionQueryIn('run 12@100 | @200 c', 19, items), null);
});

test('the cross on a chip takes that mention out of the sentence, and only that one', () => {
  assert.equal(dropMention('one like @a1 , 500 longer', 'a1'), 'one like , 500 longer');
  assert.equal(dropMention('@a1 and @C1 and @a1 again', 'a1'), 'and @C1 and again');
  assert.equal(dropMention('nothing here @C1', 'a1'), 'nothing here @C1');
  assert.equal(dropMention('links @200 stay', '200'), 'links @200 stay'); // a spacing is no mention
});

test('an element id that starts with a digit is a mention; a spacing is not', () => {
  assert.deepEqual(splitMentions('like @663f5564 , longer'), ['like ', { mention: '663f5564' }, ' , longer']);
  assert.deepEqual(splitMentions('@e970c377 and @0f97acfa'), [{ mention: 'e970c377' }, ' and ', { mention: '0f97acfa' }]);
  assert.deepEqual(splitMentions('draft @12ab34cd56ef ok'), ['draft ', { mention: '12ab34cd56ef' }, ' ok']);
  // spacings and plain numbers stay words
  assert.deepEqual(splitMentions('12@100 | @200'), ['12@100 | @200']);
  assert.deepEqual(splitMentions('@12345678'), ['@12345678']);
  assert.deepEqual(splitMentions('@663f5564x'), ['@663f5564x']);
  assert.equal(dropMention('one like @663f5564 , longer', '663f5564'), 'one like , longer');
});

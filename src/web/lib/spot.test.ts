import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chosenNames, follow, newSpot, readSpotAsk, spotState, type Spot } from './spot';
import type { Turn } from './transcript';

const LINE = 'Looking at the building Hall · chosen in the 3D: CL1, FB1 S-W · where (mm): p1 x 0 to 5, in the Studio [building b1 · pieces p1 p2]';
const user = (id: string): Turn => ({ kind: 'user', id, text: 'x', images: [] });
const said = (id: string, text: string): Turn => ({ kind: 'assistant', id, open: false, blocks: [{ type: 'text', text }] });

test('an ask is read whole, and a broken one is not read', () => {
  const ask = { type: 'ask', id: 'a1', text: ' lower it ', line: LINE, picture: { mediaType: 'image/jpeg', data: 'AAAA' } };
  assert.deepEqual(readSpotAsk(ask), { id: 'a1', text: 'lower it', line: LINE, picture: ask.picture });
  assert.equal(readSpotAsk({ ...ask, picture: { mediaType: 'text/html', data: 'x' } })?.picture, null);
  assert.equal(readSpotAsk({ ...ask, text: ' ' }), null);
  assert.equal(readSpotAsk({ ...ask, line: 'do this' }), null);
  assert.equal(readSpotAsk({ ...ask, type: 'viewing' }), null);
});

test('the chosen names come off the line', () => {
  assert.deepEqual(chosenNames(LINE), ['CL1', 'FB1 S-W']);
  assert.deepEqual(chosenNames('Looking at the building Hall [building b1]'), []);
  assert.deepEqual(chosenNames(null), []);
});

test('the answer is the last words after the message, once the agent rests', () => {
  assert.equal(spotState([user('u')], 'u', 'idle').state, 'working');           // sent, not started yet
  assert.equal(spotState([user('u'), said('a', 'I look')], 'u', 'running').state, 'working');
  assert.equal(spotState([user('u'), said('a', 'Which?')], 'u', 'requires_action').state, 'question');
  assert.deepEqual(spotState([user('u'), said('a', 'I look'), said('b', 'Yes.')], 'u', 'idle'), { state: 'done', text: 'Yes.', together: false });
});

test('two asked at once are answered together, when the agent rests', () => {
  const turns = [user('u'), said('a', 'Looking'), user('v'), said('b', 'Both: 4 t, 1200 x 1200.')];
  assert.equal(spotState([user('u'), user('v')], 'u', 'idle').state, 'working');
  assert.equal(spotState(turns, 'u', 'running').state, 'working');
  assert.deepEqual(spotState(turns, 'u', 'idle'), { state: 'done', text: 'Both: 4 t, 1200 x 1200.', together: true });
  assert.deepEqual(spotState(turns, 'v', 'idle'), { state: 'done', text: 'Both: 4 t, 1200 x 1200.', together: false });
});

test('another conversation lets it go', () => {
  assert.equal(spotState([user('v')], 'u', 'idle').state, 'gone');
});

test('a stopped engine ends it, and a compaction note is not an answer', () => {
  const note = (text: string, level: 'info' | 'error'): Turn => ({ kind: 'note', id: text, level, text });
  assert.deepEqual(spotState([user('u'), said('a', 'I look'), note('It failed.', 'error')], 'u', 'closed'), { state: 'done', text: 'It failed.', together: false });
  assert.equal(spotState([user('u'), said('a', 'Yes.'), note('Earlier context was compacted', 'info')], 'u', 'idle').text, 'Yes.');
});

/** The looks one after the other, and what the page was told. */
const told = (looks: Array<[Turn[], string]>) => {
  let spot: Spot = newSpot('u', 'x');
  const out: string[] = [];
  for (const [turns, status] of looks) {
    const now = follow(spot, turns, status);
    spot = now.spot;
    if (now.tell) out.push(now.tell.state + (now.tell.text ? `: ${now.tell.text}` : ''));
    if (!now.keep) return [...out, 'let go'];
  }
  return out;
};

test('asked while an older reply ends: the card gets the real answer after it', () => {
  const old = [user('u'), said('a', 'Old reply.')];
  const both = [...old, said('b', 'The answer.')];
  assert.deepEqual(told([[old, 'running'], [old, 'idle'], [old, 'running'], [both, 'idle'], [[...both, user('v')], 'running']]),
    ['done: Old reply.', 'working', 'done: The answer.', 'let go']);
});

test('an ask not in the transcript yet is waited for, and one in another conversation is let go', () => {
  assert.deepEqual(told([[[], 'idle'], [[user('u')], 'running'], [[user('z')], 'idle']]), ['gone', 'let go']);
  assert.deepEqual(told([[[user('u'), said('a', 'Yes.')], 'idle'], [[user('z')], 'idle']]), ['done: Yes.', 'let go']);
});

test('the same words twice in a row are one bubble', () => {
  assert.deepEqual(told([[[user('first'), said('a', 'Yes.')], 'idle']]), ['done: Yes.']);
});

test('two that waited and were answered one after the other get each its own answer', () => {
  const steps: Turn = { kind: 'assistant', id: 's', open: false, blocks: [] };
  const turns = [user('u'), steps, user('v'), said('a', '5300 mm.'), said('b', 'C30/37.')];
  assert.deepEqual(spotState(turns, 'u', 'idle'), { state: 'done', text: '5300 mm.', together: false });
  assert.deepEqual(spotState(turns, 'v', 'idle'), { state: 'done', text: 'C30/37.', together: false });
});

test('the page hears it when an answer turns out to be its own alone', () => {
  const first = [user('u'), user('v'), said('a', 'One.')];
  const one = follow(newSpot('u', 'x'), first, 'idle');
  assert.equal(one.tell?.together, true);
  assert.equal(follow(one.spot, [...first, said('b', 'Two.')], 'idle').tell?.together, false);
});

test('sent while the agent is on something else it waits, and a question of then is not its own', () => {
  const look = (spot: Spot, turns: Turn[], status: string) => follow(spot, turns, status);
  const open: Turn = { kind: 'assistant', id: 'a', open: true, blocks: [{ type: 'text', text: 'On the first' }] };
  const one = look(newSpot('u', 'x', true), [user('u')], 'running');
  assert.equal(one.tell?.state, 'waiting');
  assert.equal(look(one.spot, [user('u'), open], 'requires_action').tell, null);
  const two = look(one.spot, [user('u'), { ...open, open: false }], 'running');
  assert.equal(two.tell?.state, 'working');
  assert.equal(look(two.spot, [user('u'), { ...open, open: false }], 'requires_action').tell?.state, 'question');
  assert.equal(look(newSpot('u', 'x'), [user('u')], 'running').tell, null);      // the agent was free: working, as told
});

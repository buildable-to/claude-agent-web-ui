import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chosenNames, readSpotAsk, spotState } from './spot';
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

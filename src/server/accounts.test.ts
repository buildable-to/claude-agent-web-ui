// The contract with the app, checked without a browser or an engine:
//   node --import tsx --test src/server/*.test.ts
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Accounts, AuthError, deskNote, signToken, verifyToken } from './accounts.js';

const SECRET = 'test-secret';
const now = () => Math.floor(Date.now() / 1000);

test('a token the app signs is accepted and its claims come back', () => {
  const t = signToken({ sub: '80f4a12e', email: 'test@buildable.to', sid: 'd8344502', exp: now() + 60 }, SECRET);
  const c = verifyToken(t, SECRET);
  assert.equal(c.sub, '80f4a12e');
  assert.equal(c.sid, 'd8344502');
});

test('every defect is an AuthError (401), never a plain error (500)', () => {
  const good = signToken({ sub: 'a', exp: now() + 60 }, SECRET);
  const cases: Array<[string, string]> = [
    ['malformed', 'a.b'],
    ['garbage', 'x.y.z'],
    ['wrong secret', signToken({ sub: 'a', exp: now() + 60 }, 'other')],
    ['expired', signToken({ sub: 'a', exp: now() - 1 }, SECRET)],
    ['no exp', signToken({ sub: 'a' }, SECRET)],
    ['no subject', signToken({ sub: '', exp: now() + 60 }, SECRET)],
    ['tampered', `${good.split('.')[0]}.${good.split('.')[1]}x.${good.split('.')[2]}`],
  ];
  for (const [name, token] of cases) {
    assert.throws(() => verifyToken(token, SECRET), AuthError, name);
  }
});

test('an account folder is made on first use, from the template, and marked trusted', () => {
  const root = mkdtempSync(join(tmpdir(), 'agents-'));
  const tpl = join(root, 'tpl.json');
  writeFileSync(tpl, JSON.stringify({ permissions: { allow: ['Edit(/scratch/**)'] } }));
  const claudeJson = join(root, 'claude.json');
  const accounts = new Accounts({ root, authSecret: SECRET, settingsTemplate: tpl, claudeConfigPath: claudeJson });
  const a = accounts.resolve(signToken({ sub: 'u1', sid: 'p1', exp: now() + 60 }, SECRET), undefined);
  assert.equal(a.id, 'u1');
  assert.equal(a.project, 'p1');
  assert.ok(existsSync(join(a.dir, 'scratch')));
  assert.deepEqual(JSON.parse(readFileSync(join(a.dir, '.claude', 'settings.json'), 'utf8')), {
    permissions: { allow: ['Edit(/scratch/**)'] },
  });
  const cfg = JSON.parse(readFileSync(claudeJson, 'utf8')) as { projects: Record<string, { hasTrustDialogAccepted: boolean }> };
  assert.equal(cfg.projects[a.dir]?.hasTrustDialogAccepted, true);
});

test('the folder says whose desk it is, in a CLAUDE.md the agent reads at every start', () => {
  // ezdxf-flask #461: Claude Code puts the desk's shared login e-mail in the
  // agent's context as `userEmail`; an agent read it as the engineer's and
  // aimed a draft at another account. The note sits beside that line.
  const root = mkdtempSync(join(tmpdir(), 'agents-'));
  const accounts = new Accounts({ root, authSecret: SECRET, claudeConfigPath: join(root, 'claude.json') });
  const a = accounts.resolve(signToken({ sub: 'd5483c48', email: 'oto@example.com', exp: now() + 60 }, SECRET), undefined);
  const note = readFileSync(join(a.dir, 'CLAUDE.md'), 'utf8');
  assert.equal(note, deskNote('d5483c48', 'oto@example.com'));
  assert.ok(note.startsWith('# This desk is Buildable account d5483c48'));
  assert.ok(note.includes('oto@example.com') && note.includes('never look one up by e-mail'));
  assert.deepEqual(JSON.parse(readFileSync(join(a.dir, '.account.json'), 'utf8')), { id: 'd5483c48', email: 'oto@example.com' });
  // no e-mail in the token: nothing to say, no note
  const b = accounts.resolve(signToken({ sub: 'u2', exp: now() + 60 }, SECRET), undefined);
  assert.equal(existsSync(join(b.dir, 'CLAUDE.md')), false);
});

test('without a token there is no account; a bad id is refused; a missing template is fatal', () => {
  const root = mkdtempSync(join(tmpdir(), 'agents-'));
  const accounts = new Accounts({ root, authSecret: SECRET, claudeConfigPath: join(root, 'claude.json') });
  assert.throws(() => accounts.resolve(undefined, undefined), AuthError);
  assert.throws(() => accounts.resolve(signToken({ sub: '../etc', exp: now() + 60 }, SECRET), undefined), AuthError);
  assert.throws(
    () => new Accounts({ root, authSecret: SECRET, settingsTemplate: join(root, 'missing.json'), claudeConfigPath: join(root, 'c.json') }),
    /template not found/,
  );
});

test('dev mode picks the folder from ?account= only when there is no secret', () => {
  const root = mkdtempSync(join(tmpdir(), 'agents-'));
  const dev = new Accounts({ root, authSecret: '', claudeConfigPath: join(root, 'claude.json') });
  assert.equal(dev.resolve(undefined, 'luka').id, 'luka');
  const prod = new Accounts({ root, authSecret: SECRET, claudeConfigPath: join(root, 'claude.json') });
  assert.throws(() => prod.resolve(undefined, 'luka'), AuthError);
});

test('a view token reads one project of the account and never rewrites whose desk it is', () => {
  const root = mkdtempSync(join(tmpdir(), 'agents-'));
  const accounts = new Accounts({ root, authSecret: SECRET, claudeConfigPath: join(root, 'claude.json') });
  accounts.resolve(signToken({ sub: 'u1', email: 'owner@example.com', exp: now() + 60 }, SECRET), undefined);
  const v = accounts.resolve(
    signToken({ sub: 'u1', email: 'admin@example.com', sid: 'p1', view: true, exp: now() + 60 }, SECRET),
    undefined,
  );
  assert.equal(v.viewOnly, true);
  assert.equal(v.project, 'p1');
  assert.deepEqual(JSON.parse(readFileSync(join(v.dir, '.account.json'), 'utf8')), { id: 'u1', email: 'owner@example.com' });
  // a view token names a project; the owner's own token is not view only
  assert.throws(() => accounts.resolve(signToken({ sub: 'u1', view: true, exp: now() + 60 }, SECRET), undefined), AuthError);
  assert.equal(accounts.resolve(signToken({ sub: 'u1', sid: 'p1', exp: now() + 60 }, SECRET), undefined).viewOnly, undefined);
});

test("a view token may name one library subject (a building) in place of a project, and nothing looser", () => {
  const root = mkdtempSync(join(tmpdir(), 'agents-'));
  const accounts = new Accounts({ root, authSecret: SECRET, claudeConfigPath: join(root, 'claude.json') });
  const mint = (claims: object) => signToken({ sub: 'u1', exp: now() + 60, ...claims } as Parameters<typeof signToken>[0], SECRET);
  const v = accounts.resolve(mint({ scope: 'library', view: true, subject: 'studio-be0c339f' }), undefined);
  assert.equal(v.viewOnly, true);
  assert.equal(v.scope, 'library');
  assert.equal(v.subject, 'studio-be0c339f');
  assert.equal(v.project, undefined);
  // neither a project nor a subject: the whole library, refused as before
  assert.throws(() => accounts.resolve(mint({ scope: 'library', view: true }), undefined), AuthError);
  assert.throws(() => accounts.resolve(mint({ view: true }), undefined), AuthError);
  // a subject that is not a building's, or not a string, is refused: never read as "no subject"
  for (const subject of ['e119082a', 'draft:76b82760', 'studio-', 'studio-be0c', 'studio-BE0C339F', 'studio-be0c339f/..', ' studio-be0c339f', '', '*', 7, null, ['studio-be0c339f'], true]) {
    assert.throws(() => accounts.resolve(mint({ scope: 'library', view: true, subject }), undefined), AuthError, JSON.stringify(subject));
  }
  // a subject without the library scope, or beside a project, is refused
  assert.throws(() => accounts.resolve(mint({ view: true, subject: 'studio-be0c339f' }), undefined), AuthError);
  assert.throws(() => accounts.resolve(mint({ view: true, sid: 'p1', subject: 'studio-be0c339f' }), undefined), AuthError);
  assert.throws(() => accounts.resolve(mint({ scope: 'library', view: true, sid: 'p1', subject: 'studio-be0c339f' }), undefined), AuthError);
  // the owner's own library token is not bound by a subject claim, and is not view only
  const own = accounts.resolve(mint({ scope: 'library', subject: 'studio-be0c339f' }), undefined);
  assert.equal(own.subject, undefined);
  assert.equal(own.viewOnly, undefined);
});

// security review 2026-11-08: a token minted for anything but this service never opens a desk
test('a token without the agent audience is refused', () => {
  const secret = 's'.repeat(32);
  const exp = Math.floor(Date.now() / 1000) + 60;
  const forged = (claims: object) => {
    const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const p = Buffer.from(JSON.stringify(claims)).toString('base64url');
    const s = createHmac('sha256', secret).update(`${h}.${p}`).digest('base64url');
    return `${h}.${p}.${s}`;
  };
  assert.throws(() => verifyToken(forged({ sub: 'u1', exp }), secret), /not for the agent/);          // the desktop JWT's shape
  assert.throws(() => verifyToken(forged({ sub: 'u1', exp, aud: 'other' }), secret), /not for the agent/);
  assert.equal(verifyToken(forged({ sub: 'u1', exp, aud: 'buildable-agent' }), secret).sub, 'u1');
});

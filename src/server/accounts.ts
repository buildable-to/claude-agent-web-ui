// Accounts: one folder per Buildable account under AGENTS_ROOT, chosen from a
// signed token the app hands the page. The token is an HS256 JWT signed with
// the app's own secret (PyJWT-compatible): { sub: accountId, email?, sid?, exp }
// for Project Studio, { sub, email?, scope: 'library', exp } for Element Studio.
// Without AGENTS_ROOT the server runs exactly as before: one --dir, no auth.

import { createHmac, timingSafeEqual } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { SessionManager, type SharedEngineInfo } from './session-manager.js';

export type Account = {
  /** Folder name and the app's user id. */
  id: string;
  email?: string;
  /** The project session the page was opened on, if any. */
  project?: string;
  /** Opened from Element Studio (the account's element library): no project,
   *  and none may be touched from this chat. Only ever from a signed claim. */
  scope?: 'library';
  /** An admin reading this account's chats from the app (`view: true` in
   *  the signed claim): it may read and watch, never send, answer or change. */
  viewOnly?: true;
  /** The one library subject (a building) a view token reads: its chats and
   *  no other chat of the library. Only ever from a signed view claim. */
  subject?: string;
  dir: string;
};

export type AccountsConfig = {
  root: string;
  /** Empty = dev mode: `?account=<id>` picks the folder with no signature check. */
  authSecret: string;
  /** Per-account `.claude/settings.json` to seed a new folder with. */
  settingsTemplate?: string;
  /** Claude Code's own config file, where a folder is marked trusted. */
  claudeConfigPath: string;
};

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

function fromB64url(s: string): Buffer {
  return Buffer.from(s, 'base64url');
}

export type TokenClaims = { sub: string; email?: string; sid?: string; scope?: string; subject?: string; exp?: number; role?: string; view?: boolean; aud?: string };

/** Every token the app mints for this service says so (`aud`). The app's other
 *  tokens (the desktop app's 30-day JWT) are signed with the same key while the
 *  keys are shared, and must not open a desk (security review 2026-11-08). */
export const AUDIENCE = 'buildable-agent';

/** The library subjects a view token may name: a building (`studio-<id>`). */
export const VIEW_SUBJECT_RE = /^studio-[0-9a-f]{6,}$/;

/** Verify an HS256 JWT and return its claims. Throws on any defect. */
export function verifyToken(token: string, secret: string): TokenClaims {
  const parts = token.split('.');
  if (parts.length !== 3) throw new AuthError('malformed token');
  const [h, p, s] = parts as [string, string, string];
  let header: { alg?: string };
  let claims: TokenClaims;
  try {
    header = JSON.parse(fromB64url(h).toString('utf8')) as { alg?: string };
    claims = JSON.parse(fromB64url(p).toString('utf8')) as TokenClaims;
  } catch {
    throw new AuthError('malformed token');
  }
  if (header.alg !== 'HS256') throw new AuthError('unsupported token algorithm');
  const expected = createHmac('sha256', secret).update(`${h}.${p}`).digest();
  const given = fromB64url(s);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    throw new AuthError('bad token signature');
  }
  if (typeof claims.sub !== 'string' || !claims.sub) throw new AuthError('token has no subject');
  if (claims.aud !== AUDIENCE) throw new AuthError('token is not for the agent');
  if (typeof claims.exp !== 'number') throw new AuthError('token has no expiry');
  if (claims.exp * 1000 < Date.now()) throw new AuthError('token expired');
  return claims;
}

/** Mint a token (tests and local tooling; the app mints the real ones). */
export function signToken(claims: TokenClaims, secret: string): string {
  const h = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const p = b64url(JSON.stringify({ aud: AUDIENCE, ...claims }));
  const s = createHmac('sha256', secret).update(`${h}.${p}`).digest('base64url');
  return `${h}.${p}.${s}`;
}

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export class Accounts {
  private readonly managers = new Map<string, SessionManager>();
  private readonly engineInfo: SharedEngineInfo = { value: null, probe: null };

  constructor(readonly config: AccountsConfig) {
    mkdirSync(config.root, { recursive: true });
    if (config.settingsTemplate && !existsSync(config.settingsTemplate)) {
      // Without the template a new folder would get no rules at all; better not to start.
      throw new Error(`account settings template not found: ${config.settingsTemplate}`);
    }
  }

  /** The account a request speaks for, from its token (or `?account=` in dev
   *  mode, where `?scope=library` stands in for the library claim). */
  /** Whose request this is, from the token alone: no folder is made or
   *  touched. Used to find the copy that owns the account (copies.ts). */
  identify(token: string | undefined, devAccount: string | undefined): string {
    let sub: string;
    if (this.config.authSecret) {
      if (!token) throw new AuthError('missing token');
      sub = verifyToken(token, this.config.authSecret).sub;
    } else {
      if (!devAccount) throw new AuthError('no account (dev mode: pass ?account=<id>)');
      sub = devAccount;
    }
    if (!SAFE_ID.test(sub)) throw new AuthError('bad account id');
    return sub;
  }

  resolve(token: string | undefined, devAccount: string | undefined, devScope?: string): Account {
    let claims: TokenClaims;
    if (this.config.authSecret) {
      if (!token) throw new AuthError('missing token');
      claims = verifyToken(token, this.config.authSecret);
    } else {
      if (!devAccount) throw new AuthError('no account (dev mode: pass ?account=<id>)');
      claims = { sub: devAccount, ...(devScope === 'library' ? { scope: 'library' } : {}) };
    }
    if (!SAFE_ID.test(claims.sub)) throw new AuthError('bad account id');
    const library = claims.scope === 'library';
    // A library chat must never touch a project: a token that says both is
    // the app's mistake, and guessing which it meant is not ours to do.
    if (library && claims.sid) throw new AuthError('a library token must not name a project');
    const view = claims.view === true;
    // A view token reads ONE thing's chats, never a whole library: a project
    // (`sid`), or one library subject (`subject` beside `scope: 'library'`).
    // The subject counts on a view token alone; anywhere else it is ignored.
    let subject: string | undefined;
    if (view && claims.subject !== undefined) {
      if (!library) throw new AuthError('a view token that names a subject must be a library token');
      if (typeof claims.subject !== 'string' || !VIEW_SUBJECT_RE.test(claims.subject)) {
        throw new AuthError('a view token names a subject it may not read');
      }
      subject = claims.subject;
    }
    if (view && !claims.sid && !subject) throw new AuthError('a view token must name a project or a subject');
    const dir = resolve(this.config.root, claims.sub);
    this.ensureDir(dir);
    // the email on a view token is the reader's, not the account's
    if (claims.email && !view) this.remember(dir, claims.sub, claims.email);
    return {
      id: claims.sub,
      ...(claims.email ? { email: claims.email } : {}),
      ...(claims.sid ? { project: claims.sid } : {}),
      ...(library ? { scope: 'library' as const } : {}),
      ...(view ? { viewOnly: true as const } : {}),
      ...(subject ? { subject } : {}),
      dir,
    };
  }

  /** An admin token (role: 'admin', minted by the app for its admins) opens the usage view. */
  verifyAdmin(token: string | undefined): TokenClaims {
    if (!this.config.authSecret) throw new AuthError('no admin access in dev mode');
    if (!token) throw new AuthError('missing token');
    const claims = verifyToken(token, this.config.authSecret);
    if (claims.role !== 'admin') throw new AuthError('not an admin token');
    return claims;
  }

  /** Every account folder under the root, with what we know of the account. */
  listAccounts(): Account[] {
    return readdirSync(this.config.root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && SAFE_ID.test(d.name))
      .map((d) => {
        const dir = resolve(this.config.root, d.name);
        let email: string | undefined;
        try {
          email = (JSON.parse(readFileSync(join(dir, '.account.json'), 'utf8')) as { email?: string }).email;
        } catch {
          // no record yet
        }
        return { id: d.name, ...(email ? { email } : {}), dir };
      });
  }

  /** Called once for each account folder this lifetime opens (index.ts
   *  continues what a stop cut there). */
  onOpen: ((accountId: string, manager: SessionManager) => void) | null = null;

  manager(account: Account): SessionManager {
    let m = this.managers.get(account.dir);
    if (!m) {
      m = new SessionManager(account.dir, account.id, this.engineInfo);
      this.managers.set(account.dir, m);
      this.onOpen?.(account.id, m);
    }
    return m;
  }

  /** At start: open the folders that may hold work a stop cut, so it goes on
   *  now (through onOpen), not when the account is next used. */
  openStopped(mine: (accountId: string) => boolean = () => true): number {
    let n = 0;
    for (const a of this.listAccounts()) {
      if (!existsSync(join(a.dir, '.agent-work.json')) || !mine(a.id)) continue;
      this.manager(a);
      n++;
    }
    return n;
  }

  closeAll() {
    for (const m of this.managers.values()) m.closeAll();
  }

  /** The accounts this lifetime has opened, with their managers. */
  opened(): { id: string; manager: SessionManager }[] {
    return [...this.managers.values()].map((manager) => ({ id: manager.accountId ?? '', manager }));
  }

  /** Let an account go (a retiring copy, once the account has no work): its
   *  idle engines close and the next copy to serve it reads the folder afresh. */
  drop(accountId: string) {
    const dir = resolve(this.config.root, accountId);
    this.managers.get(dir)?.closeAll('idle_timeout');
    this.managers.delete(dir);
  }

  /** At start: open the folders with runs an earlier lifetime cut or could
   *  not send (ezdxf-flask #1227), so they go now, not when the account is
   *  next used. */
  sendWaitingRuns(mine: (accountId: string) => boolean = () => true): number {
    let n = 0;
    for (const a of this.listAccounts()) {
      let open = false;
      try {
        open = Object.keys(JSON.parse(readFileSync(join(a.dir, '.agent-runs-open.json'), 'utf8')) as object).length > 0;
      } catch {
        // none
      }
      if ((open || existsSync(join(a.dir, '.agent-runs-unsent.jsonl'))) && mine(a.id)) {
        this.manager(a);
        n++;
      }
    }
    return n;
  }

  /** At start: the conversations the last stop (a deploy) cut go on by
   *  themselves. `refused` is the credit check, as for a typed message. */
  async continueStopped(
    refused?: ((accountId: string) => Promise<string | null>) | null,
    mine: (accountId: string) => boolean = () => true,
  ): Promise<number> {
    let n = 0;
    for (const a of this.listAccounts()) {
      if (!existsSync(join(a.dir, '.agent-work.json')) || !mine(a.id)) continue;
      n += await this.manager(a).continueStopped(async () => !refused || !(await refused(a.id)));
    }
    return n;
  }

  busy(): number {
    let n = 0;
    for (const m of this.managers.values()) n += m.busy();
    return n;
  }

  private readonly trusted = new Set<string>();
  private readonly remembered = new Set<string>();

  /** Keep the account's email beside its folder (for the usage view) and
   *  tell the agent whose desk it is: `CLAUDE.md` in the folder is read at
   *  every session start, right beside Claude Code's own `userEmail` note —
   *  which names the desk's shared login, not the engineer (ezdxf-flask
   *  #461: an agent looked that login up and aimed a draft at another
   *  account's canvas). Rewritten once per process, so every existing
   *  folder gets the note on its first session after a deploy. */
  private remember(dir: string, id: string, email: string) {
    const key = `${dir}:${email}`;
    if (this.remembered.has(key)) return;
    try {
      writeFileSync(join(dir, '.account.json'), JSON.stringify({ id, email }, null, 2) + '\n');
      writeFileSync(join(dir, 'CLAUDE.md'), deskNote(id, email));
      this.remembered.add(key);
    } catch (err) {
      console.error(`[accounts] could not write the desk note in ${dir} (will retry): ${String(err)}`);
    }
  }

  /** Make the folder on first use: `.claude/settings.json` from the template,
   *  `scratch/`, and the trust flag Claude Code needs before it honours the
   *  folder's own allow rules. The flag is checked on every first sight of a
   *  folder in this process, so a lost write is repaired next time. */
  private ensureDir(dir: string) {
    if (!existsSync(join(dir, '.claude', 'settings.json'))) {
      mkdirSync(join(dir, '.claude'), { recursive: true });
      mkdirSync(join(dir, 'scratch'), { recursive: true });
      if (this.config.settingsTemplate) {
        copyFileSync(this.config.settingsTemplate, join(dir, '.claude', 'settings.json'));
      } else {
        writeFileSync(join(dir, '.claude', 'settings.json'), '{}\n');
      }
      console.log(`[accounts] new folder ${basename(dir)} at ${dir}`);
    }
    if (this.trusted.has(dir)) return;
    try {
      const path = this.config.claudeConfigPath;
      const cfg = existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>) : {};
      const projects = (cfg.projects ?? {}) as Record<string, Record<string, unknown>>;
      if (projects[dir]?.hasTrustDialogAccepted !== true) {
        projects[dir] = { ...(projects[dir] ?? {}), hasTrustDialogAccepted: true };
        cfg.projects = projects;
        // atomic: the engines rewrite this file too; never leave it half-written
        const tmp = `${path}.${process.pid}.tmp`;
        writeFileSync(tmp, JSON.stringify(cfg, null, 2) + '\n');
        renameSync(tmp, path);
      }
      this.trusted.add(dir);
    } catch (err) {
      console.error(`[accounts] could not mark ${dir} trusted (will retry): ${String(err)}`);
    }
  }
}

/** The note in an account folder's `CLAUDE.md`: whose desk this is. The
 *  doors take the account from BUILDABLE_ACCOUNT on their own; this line is
 *  for the agent's understanding, so it never goes looking for an owner. */
export function deskNote(id: string, email: string): string {
  return [
    `# This desk is Buildable account ${id}`,
    '',
    `The engineer you work for is ${email} — Buildable account \`${id}\` — and this`,
    'folder is their desk. Every door (`perceive_project_v4`, `perceive_v4`,',
    '`describe_v4`) writes for this account on its own: never name an owner,',
    'never look one up by e-mail. Any other e-mail address in your system',
    "context is the desk's shared Claude login, not the engineer.",
    '',
  ].join('\n');
}

export class AuthError extends Error {
  readonly status = 401;
}

/** Claude Code's `.claude.json` (trust flags live there): beside the config
 *  dir it uses (CLAUDE_CONFIG_DIR or ~/.claude). Override with CLAUDE_JSON_PATH. */
export function defaultClaudeConfigPath(): string {
  return process.env.CLAUDE_JSON_PATH ?? join(process.env.CLAUDE_CONFIG_DIR ?? homedir(), '.claude.json');
}

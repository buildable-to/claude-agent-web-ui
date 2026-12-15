import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import type { ClientMessage, PermissionMode, ServerMessage } from '../shared/protocol.js';
import type { Account } from './accounts.js';
import { checkAttachments } from './attachments.js';
import { refusalText, type CreditCheck, type Refusal } from './billing.js';
import type { LiveSession } from './live-session.js';
import type { Scope, SessionManager } from './session-manager.js';

type Attachment = { unsubscribe: () => void };

/** The app refused the message for lack of credits (billing.ts). `uuid` is
 *  the refused message's, so the page can send that same message again. */
class OutOfCredits extends Error {
  constructor(
    readonly refusal: Refusal,
    readonly uuid?: string,
  ) {
    super(refusalText(refusal));
  }
}

/** Turns a token (or a dev-mode account id, and scope) into the folder's session manager. */
export type Resolver = (
  token: string | undefined,
  devAccount: string | undefined,
  devScope?: string,
) => { manager: SessionManager; dir: string; account?: Account };

/** Where a connection stands, from its token alone. */
export function scopeOf(account: Account | undefined): Scope {
  // a view bound to one subject stands in the library, on that subject alone
  if (account?.scope === 'library') return { library: true, ...(account.subject ? { subject: account.subject } : {}) };
  return account?.project ? { project: account.project } : {};
}

export type ServerState = {
  /** A restart is waiting for running turns: no new turn starts, the rest works. */
  draining: () => boolean;
  /** Whether an account may start a turn (billing.ts); none on a laptop. */
  credits?: CreditCheck | null;
  /** Side by side (copies.ts): where this account's connection is served,
   *  here (null), on the copy at that port, or nowhere reachable ('gone'). */
  place?: (req: IncomingMessage, url: URL) => number | 'gone' | null;
  /** Marks a message of this account as being handled until the returned
   *  function is called: a copy never lets an account go under one. */
  hold?: (accountId: string | undefined) => () => void;
  /** Splices the handshake through to the copy at that port. */
  pass?: (req: IncomingMessage, socket: Duplex, head: Buffer, port: number) => void;
};

export const DRAINING_MESSAGE =
  'The agent is restarting for an update and will be back in a minute. Your conversation is kept; send again then.';

export function attachWebSocket(
  server: Server,
  resolveCtx: Resolver,
  path = '/ws',
  state: ServerState = { draining: () => false },
) {
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req: IncomingMessage, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== path) {
      socket.destroy();
      return;
    }
    const place = state.place?.(req, url) ?? null;
    if (place === 'gone') {
      // the page connects again and the front door sends it to the right copy
      socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    if (place !== null && state.pass) {
      state.pass(req, socket, head, place);
      return;
    }
    // One connection speaks for one account, decided at the handshake.
    let ctx: ReturnType<Resolver>;
    try {
      ctx = resolveCtx(
        url.searchParams.get('token') ?? undefined,
        url.searchParams.get('account') ?? undefined,
        url.searchParams.get('scope') ?? undefined,
      );
    } catch (err) {
      socket.write(`HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n${err instanceof Error ? err.message : ''}`);
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req, ctx));
  });

  wss.on('connection', (ws: WebSocket, _req: IncomingMessage, ctx: ReturnType<Resolver>) => {
    const sessions = ctx.manager;
    // so a copy letting an account go can close that account's connections
    (ws as { accountId?: string }).accountId = ctx.account?.id;
    const attachments = new Map<string, Attachment>();
    const send = (message: ServerMessage) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
    };
    const fail = (message: string, sessionId?: string) =>
      send({ type: 'error', message, ...(sessionId ? { sessionId } : {}) });

    ws.on('message', async (raw) => {
      let msg: ClientMessage;
      try {
        const parsed: unknown = JSON.parse(String(raw));
        if (typeof parsed !== 'object' || parsed === null || typeof (parsed as { type?: unknown }).type !== 'string') {
          fail('Malformed message');
          return;
        }
        msg = parsed as ClientMessage;
      } catch {
        fail('Malformed message');
        return;
      }
      const done = state.hold?.(ctx.account?.id);
      try {
        await handle(msg);
      } catch (err) {
        const text = err instanceof Error ? err.message : String(err);
        const sessionId = 'sessionId' in msg ? (msg.sessionId ?? undefined) : undefined;
        if (err instanceof OutOfCredits) {
          // not an error of ours or theirs: the page shows the way out
          send({
            type: 'error',
            message: text,
            ...(sessionId ? { sessionId } : {}),
            credits: { ...err.refusal, ...(err.uuid ? { uuid: err.uuid } : {}) },
          });
        } else fail(text, sessionId);
      } finally {
        done?.();
      }
    });

    ws.on('close', () => {
      for (const a of attachments.values()) a.unsubscribe();
      attachments.clear();
    });

    async function handle(msg: ClientMessage) {
      // a view-only page watches; it never starts, sends, answers or changes a chat
      if (ctx.account?.viewOnly && msg.type !== 'attach' && msg.type !== 'detach') {
        fail('This chat is view only', 'sessionId' in msg ? (msg.sessionId ?? undefined) : undefined);
        return;
      }
      switch (msg.type) {
        case 'attach': {
          const refused = sessions.refusal(msg.sessionId, scopeOf(ctx.account));
          if (refused) {
            fail(refused, msg.sessionId);
            return;
          }
          const session = sessions.get(msg.sessionId);
          if (!session) {
            send({ type: 'not_live', sessionId: msg.sessionId, stoppedWork: sessions.stoppedWork(msg.sessionId) });
            return;
          }
          attach(session, msg.known);
          return;
        }
        case 'start': {
          if (state.draining()) throw new Error(DRAINING_MESSAGE);
          refuseUnlessAsking(msg.permissionMode);
          const files = checkAttachments(ctx.dir, msg.files);
          // opening a chat to read it is free; a message that starts a turn is not
          if (msg.text.trim() || files.length) await refuseWithoutCredits(msg.uuid);
          // The token's project is signed; the page's is not. A token that names
          // a project pins it, otherwise the page may say which one. A library
          // token has no project at all: whatever the page says is ignored.
          const library = ctx.account?.scope === 'library';
          const pinned = ctx.account?.project;
          if (!library && pinned && msg.project && msg.project !== pinned) {
            throw new Error('This page was opened for a different project');
          }
          const project = library ? undefined : (pinned ?? msg.project);
          if (msg.sessionId) {
            const refused = sessions.refusal(msg.sessionId, scopeOf(ctx.account));
            if (refused) throw new Error(refused);
          }
          const session = await sessions.open(msg.sessionId, {
            ...(msg.model ? { model: msg.model } : {}),
            ...(msg.permissionMode ? { permissionMode: msg.permissionMode } : {}),
            ...(project ? { project } : {}),
            ...(library ? { scope: 'library' as const } : {}),
            ...(msg.sessionId ? {} : { firstPrompt: msg.text }),
          });
          if (state.draining()) {
            session.close();
            throw new Error(DRAINING_MESSAGE);
          }
          attach(session);
          const text = msg.text.trim();
          if (text || files.length) session.send(text, msg.uuid, files);
          return;
        }
        case 'detach': {
          attachments.get(msg.sessionId)?.unsubscribe();
          attachments.delete(msg.sessionId);
          return;
        }
        case 'send': {
          if (state.draining()) throw new Error(DRAINING_MESSAGE);
          const session = requireLive(msg.sessionId);
          const files = checkAttachments(ctx.dir, msg.files);
          const text = msg.text.trim();
          if (!text && !files.length) return;
          await refuseWithoutCredits(msg.uuid);
          session.send(text, msg.uuid, files);
          return;
        }
        case 'permission': {
          const session = requireLive(msg.sessionId);
          if (!session.answerPermission(msg.requestId, msg.behavior, msg.always, msg.answers)) {
            fail('That permission request is no longer pending', msg.sessionId);
          }
          return;
        }
        case 'interrupt': {
          await requireLive(msg.sessionId).interrupt();
          return;
        }
        case 'set_permission_mode': {
          refuseUnlessAsking(msg.mode);
          await requireLive(msg.sessionId).setPermissionMode(msg.mode);
          return;
        }
        case 'set_model': {
          await requireLive(msg.sessionId).setModel(msg.model);
          return;
        }
      }
    }

    function attach(session: LiveSession, known?: readonly string[]) {
      attachments.get(session.sessionId)?.unsubscribe();
      const unsubscribe = session.subscribe(send);
      attachments.set(session.sessionId, { unsubscribe });
      send({
        type: 'attached',
        sessionId: session.sessionId,
        cwd: session.cwd,
        status: session.status,
        ...(session.busyForMs !== undefined ? { busyForMs: session.busyForMs } : {}),
        replay: session.replay(known),
        pending: session.pendingRequests,
        meta: session.meta,
        stoppedWork: sessions.stoppedWork(session.sessionId),
      });
    }

    /** On a shared server the two gates must reach a human. They do in every
     *  mode but Bypass: the ask rules (--real, --remember) still ask in Auto
     *  mode, where a classifier judges the rest (proven 2026-09-06,
     *  buildable-to/ezdxf-flask#391). Bypass would switch the gates off for
     *  everyone who can reach the page, so it never runs here. */
    function refuseUnlessAsking(mode: PermissionMode | undefined) {
      if (!ctx.account || !mode || mode === 'default' || mode === 'acceptEdits' || mode === 'plan' || mode === 'auto') return;
      throw new Error(`Mode "${mode}" is not available on a shared server`);
    }

    /** Out of credits: the turn does not start, and the page says why and
     *  where to get more. The app answers; when it cannot, the turn runs. */
    async function refuseWithoutCredits(uuid?: string) {
      if (!ctx.account || !state.credits) return;
      const refused = await state.credits(ctx.account.id);
      if (refused) throw new OutOfCredits(refused, uuid);
    }

    function requireLive(sessionId: string) {
      // every message that drives a chat is held to the page's scope, as
      // attach is: a page opened for one project never steers another's chat
      // (security review 2026-11-08)
      const refused = sessions.refusal(sessionId, scopeOf(ctx.account));
      if (refused) throw new Error(refused);
      const session = sessions.get(sessionId);
      if (!session) throw new Error('Session is not running. Reopen it to continue.');
      return session;
    }
  });

  return wss;
}

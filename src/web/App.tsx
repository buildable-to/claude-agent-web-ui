import { useCallback, useEffect, useRef, useState } from 'react';
import type { ServerConfig } from '@shared/protocol';
import { AgentDock } from './components/AgentDock';
import { ChatInput } from './components/ChatInput';
import { FileTree } from './components/FileTree';
import { dockLanes } from '@/lib/agents';
import { finishedFileSteps, runningAgents, stoppedWorkNotices } from '@/lib/transcript';
import { MessageList } from './components/MessageList';
import { PermissionBanner } from './components/PermissionBanner';
import { Sidebar } from './components/Sidebar';
import { WorkLine } from './components/WorkLine';
import { TopBar } from './components/TopBar';
import { api } from './lib/api';
import { questionText, readNotifyOn, turnError, writeNotifyOn } from './lib/notify';
import { armChime, chime, readChimeOn, shouldChime, shouldChimeForStoppedWork, writeChimeOn } from './lib/chime';
import { EMPTY_MENTIONS, type Mentions } from './lib/mentions';
import { listenForMentions, MentionsProvider } from './lib/mentionsLive';
import { BASE, page, tabStore, tellParent } from './lib/page';
import { firstAsk, withoutAsk } from './lib/ask';
import { hearParent, readViewing, withViewing, type Viewing } from './lib/studio';
import { canShow, showViewing, ViewingProvider } from './lib/viewingLive';
import { ws, type ConnectionState } from './lib/ws';
import { useEngineInfo } from './state/useEngineInfo';
import { useSession } from './state/useSession';
import { useSessions } from './state/useSessions';
import { withAttachments } from './lib/attachments';
import { follow, newSpot, pictureBlob, readSpotAsk, type Spot } from './lib/spot';
import { setSender, chooseElement, setDraftEditor, tellDraft } from './lib/sendBus';

ws.connect();

const embed = page.embed;

function readFilesOpen(): boolean {
  if (embed) return false;
  try {
    return localStorage.getItem('filesOpen') !== '0';
  } catch {
    return true;
  }
}

// Embedded in Project Studio the page speaks to a precast engineer about one
// project, not to a developer about a code base.
const EMBED_COPY = {
  kicker: 'Buildable · this project',
  blurb:
    'Describe what to build or change. The agent works through Buildable’s own doors and stops to ask you before it changes the project for real.',
  suggestions: [
    'Add four columns on pads at a 6 m grid, beams on top',
    'Check this project and list what is wrong',
    'Reinforce beam B1 to Eurocode 2',
  ],
};

// Embedded in Element Studio: the account's element library, no project.
const LIBRARY_COPY = {
  kicker: 'Buildable · element library',
  title: 'Build your element library',
  blurb:
    'Drop your drawing set into Drawings and ask me to make your elements. I’ll say what I found before I build anything.',
  suggestions: [
    'Make the elements from my drawings',
    'Reinforce this element to Eurocode 2',
    'Tidy this element’s drawing',
  ],
};

// …on the short rule sheet: what it does well today, said as the engineer would
const LIBRARY_SHORT_COPY = {
  ...LIBRARY_COPY,
  blurb: 'Ask about the element on your screen, or tell me what to change. I work on it where it is.',
  suggestions: ['How much steel is in this element?', 'Add stirrups every 200', 'Make the drawing for this element'],
};

export default function App() {
  const [config, setConfig] = useState<ServerConfig | null>(null);
  const [connection, setConnection] = useState<ConnectionState>(ws.state);
  // "offline" only once the line has been up: the first connect at load is not an outage
  const wasOpen = useRef(false);
  const [selected, setSelected] = useState<{ id: string | null; nonce: number }>({ id: null, nonce: 0 });
  const [draft, setDraft] = useState('');
  const [focusKey, setFocusKey] = useState(0);
  const [filesOpen, setFilesOpen] = useState(readFilesOpen);
  const [treeKey, setTreeKey] = useState(0);
  const { sessions, loaded: sessionsLoaded, refresh } = useSessions();
  const onTurnEnd = useCallback(() => {
    void refresh();
    setTreeKey((k) => k + 1);
  }, [refresh]);
  const session = useSession(selected.id, selected.nonce, onTurnEnd);
  const { state } = session;
  // A step that may have written a file finished (a sub-agent's too):
  // reload the files panel now, not only when the whole turn ends.
  const fileSteps = finishedFileSteps(state.transcript);
  const agentsRunning = runningAgents(state.transcript);
  // sub-agents still out, kept under the chat where the transcript cannot
  // scroll them away
  const dock = dockLanes(state.transcript);
  // The turn ended but sub-agents or backgrounded commands are still going:
  // to the engineer (the work line, the tab, Project Studio's bar) the agent
  // is still working.
  // the engine's own list only: a task the transcript still marks running
  // (a missed notification) must not keep the page "working" for ever
  const background = state.status === 'idle' && state.background.length > 0;
  const shownStatus = background ? 'running' : state.status;
  useEffect(() => {
    if (fileSteps > 0) setTreeKey((k) => k + 1);
  }, [fileSteps]);
  const { commands, models, loading: commandsLoading } = useEngineInfo(state.meta);
  const autoPicked = useRef(false);
  // the project's marks and elements for "@", posted in by the studio
  const [mentions, setMentions] = useState<Mentions>(EMPTY_MENTIONS);
  useEffect(() => (embed ? listenForMentions(setMentions) : undefined), []);
  // What is on the studio's screen, posted in whenever it changes. It rides
  // in front of the next message as a "Looking at …" line, always on; the ✕
  // on the chip drops it until the screen changes again (`viewingOff` holds
  // the text that was dismissed, so the next different screen shows anew).
  const [viewing, setViewing] = useState<Viewing | null>(null);
  const [viewingOff, setViewingOff] = useState<string | null>(null);
  useEffect(() => {
    if (!embed) return undefined;
    return hearParent((m) => {
      const v = readViewing(m);
      if (v) setViewing(v);
      // the studio's element popup answered Use this (#942)
      if (m.type === 'element_answer' && typeof m.id === 'string' && m.kind === 'use') chooseElement(m.id);
    });
  }, []);
  const viewingOn = viewing && viewing.text !== viewingOff ? viewing : null;

  // Embedded on a project: open the conversation the link names, else the
  // latest one, so the engineer continues where they left off instead of
  // starting blank every time.
  useEffect(() => {
    if (!embed || autoPicked.current || !sessionsLoaded) return;
    autoPicked.current = true; // decided once, on the first list; "New" later means new
    if (selected.id !== null || state.transcript.turns.length > 0 || state.status !== 'idle') return;
    // a stranger's request, typed before the project existed (ezdxf-flask
    // #809): a new chat starts on it at once. The address loses it first,
    // so a reload of the panel alone opens the latest chat instead.
    if (page.ask) {
      const text = page.ask;
      try {
        history.replaceState(history.state, '', withoutAsk(location.href));
      } catch {
        // the guard below still holds
      }
      if (firstAsk(text, page.project, tabStore())) {
        tellParent({ type: 'user_message', text });
        session.send(text);
        return;
      }
    }
    const named = page.conversation ? sessions.find((x) => x.sessionId === page.conversation) : undefined;
    // an element's page: the chat its address names (a draft's chat that
    // followed it into the element, not yet in this element's list) opens;
    // else this element's own latest; else a new one (ezdxf-flask #723)
    if (page.subject && page.conversation && !named) {
      setSelected((s) => ({ id: page.conversation, nonce: s.nonce + 1 }));
      return;
    }
    if (page.subject) {
      const own = sessions[0];
      if (own) setSelected((s) => ({ id: own.sessionId, nonce: s.nonce + 1 }));
      return;
    }
    // the library lists only its own chats: a link naming any other one
    // (a project's) opens a new library chat, not the latest
    if (page.scope === 'library' && page.conversation && !named) return;
    // one element's page starts its own chat; the others are in the list
    if (page.fresh && !named) return;
    const open = named ?? sessions[0];
    if (open) setSelected((s) => ({ id: open.sessionId, nonce: s.nonce + 1 }));
  }, [sessionsLoaded, sessions, selected.id, state.transcript.turns.length, state.status]);

  // The page that embeds us keeps the open conversation in its address, so a
  // link lands on this exact conversation and Back/Forward walk between them.
  // A new conversation has no id until its first turn; it is told then.
  const openConversation = selected.id ?? state.sessionId ?? null;

  // an element's page owns the conversation open on it: a new chat begun
  // here, or a draft's chat that followed it into the element, is about this
  // element from now on — its list shows it, other elements' do not
  const subjected = useRef(new Set<string>());
  useEffect(() => {
    const id = openConversation;
    // a reader (view only) tags nothing: the server would refuse it anyway
    if (!config || config.viewOnly || !page.subject || !id || subjected.current.has(id)) return;
    const row = sessions.find((x) => x.sessionId === id);
    if (row && row.subject === page.subject) {
      subjected.current.add(id);
      return;
    }
    if (!row && !state.sessionId) return;            // not started yet: no id to tag
    subjected.current.add(id);
    void api.setSubject(id, page.subject).then(() => refresh()).catch(() => subjected.current.delete(id));
  }, [openConversation, sessions, state.sessionId, refresh, config]);
  useEffect(() => {
    if (!embed) return;
    tellParent({ type: 'conversation', id: openConversation });
  }, [openConversation]);

  // The page that embeds us wants two things: when the project changed for
  // real (redraw), and whether the agent needs a human (badge the fold button).
  useEffect(() => {
    return ws.subscribe((m) => {
      if (m.type === 'project_changed') {
        tellParent({ type: 'project_changed', sessionId: m.sessionId, ...(m.project ? { project: m.project } : {}) });
      } else if (m.type === 'element_focus') {
        // what the agent read or saved: the same highlight note a pill sends,
        // carrying an id instead of a mark — and `auto`, because nobody
        // clicked: the Elements tab adds a row and counts it, it does not
        // jump (ezdxf-flask #469)
        tellParent({ type: 'highlight', auto: true, ...(m.kind === 'draft' ? { draft_id: m.id } : { element_id: m.id }) });
      }
    });
  }, []);
  useEffect(() => {
    // the line to the server is down: whatever the agent is doing, this page
    // cannot know — the studio must not keep saying "working" on its word
    // (while it retries it flips closed ↔ connecting: both are offline, or
    // the studio's bar flickers and refetches on every retry). Expired has
    // its own message and word on the bar.
    if (connection === 'expired') return;
    if (connection === 'open') wasOpen.current = true;
    const status = connection === 'open' || !wasOpen.current ? shownStatus : 'offline';
    // what the studio's notification says (ezdxf-flask #1203): the card's
    // question, why a turn ended. The server says the status a moment before
    // the card, and idle a moment before the turn's result: wait for them.
    if (status === 'running' || status === 'starting') turnFrom.current = transcriptNow.current.turns.length;
    const question = status === 'requires_action' ? questionText(state.pending) : null;
    const note: Record<string, unknown> = { type: 'status', status };
    if (question) note.question = question;
    const say = () => {
      if (status === 'idle') {
        const error = turnError(transcriptNow.current, turnFrom.current);
        if (error) note.reason = error;
        if (stoppedByUser.current) note.stopped_by = 'user';
        stoppedByUser.current = false;
      }
      tellParent(note);
    };
    if ((status === 'requires_action' && !question) || status === 'idle') {
      const t = setTimeout(say, status === 'idle' ? 300 : 500);
      return () => clearTimeout(t);
    }
    say();
    return undefined;
    // the transcript is read when the status changes, not followed
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownStatus, connection, state.pending.length > 0]);
  useEffect(() => {
    if (connection === 'expired') tellParent({ type: 'expired' });
  }, [connection]);

  // A card came up while the engineer's eyes were on the model: a chime,
  // unless this browser turned it off. The bell under the composer is the
  // switch; turning it on plays the chime once, so they hear what it is —
  // and that click is the gesture the browser wants before it lets the page
  // sound.
  const [chimeOn, setChimeOn] = useState(readChimeOn);
  // the bell's two other words, said to the studio that shows notifications
  const [notifyOn, setNotifyOn] = useState(readNotifyOn);
  // the studio answers the settings with notify_ready when it shows
  // notifications; an older studio never does, and the bell stays the chime
  const [notifyHost, setNotifyHost] = useState(false);
  useEffect(() => (embed ? hearParent((m) => { if (m.type === 'notify_ready') setNotifyHost(true); }) : undefined), []);
  useEffect(() => {
    if (embed) tellParent({ type: 'notify_settings', on: notifyOn, sound: chimeOn });
  }, [notifyOn, chimeOn]);
  const toggleNotify = useCallback(() => {
    writeNotifyOn(!notifyOn);
    setNotifyOn(!notifyOn);
  }, [notifyOn]);
  const testNotify = useCallback(() => tellParent({ type: 'notify_test' }), []);
  // Stop was pressed here: the engineer knows; the studio says no "finished"
  const stoppedByUser = useRef(false);
  // the transcript as it is now, and where this turn began in it
  const transcriptNow = useRef(state.transcript);
  transcriptNow.current = state.transcript;
  const turnFrom = useRef(0);
  const lastStatus = useRef(state.status);
  useEffect(() => {
    armChime();
  }, []);
  useEffect(() => {
    const prev = lastStatus.current;
    lastStatus.current = state.status;
    if (chimeOn && shouldChime(prev, state.status)) chime();
  }, [state.status, chimeOn]);
  useEffect(() => {
    if (shouldChimeForStoppedWork(stoppedWorkNotices(state.transcript), chimeOn)) chime();
  }, [state.transcript, chimeOn]);
  const toggleChime = useCallback(() => {
    const next = !chimeOn;
    writeChimeOn(next);
    setChimeOn(next);
    if (next) chime();
  }, [chimeOn]);

  // The tab itself reports state: a dot on the icon and a title prefix.
  useEffect(() => {
    const name = config?.projectName ?? 'Claude Agent Web UI';
    const attention = state.status === 'requires_action';
    // offline, this page no longer knows: the tab must not say working
    const working = connection === 'open' && (shownStatus === 'running' || state.status === 'starting');
    document.title = attention ? `● Needs you · ${name}` : working ? `… Working · ${name}` : name;
    const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (link) {
      link.href = `${BASE}/${attention ? 'favicon-attention.png' : working ? 'favicon-working.png' : 'favicon.png'}`;
    }
  }, [state.status, shownStatus, connection, config?.projectName]);

  useEffect(() => {
    api.config().then(setConfig).catch(() => setConfig(null));
    const off = ws.onState(setConnection);
    setConnection(ws.state);
    return off;
  }, []);

  useEffect(() => {
    if (state.sessionId && selected.id === null) void refresh();
  }, [state.sessionId, selected.id, refresh]);

  const select = useCallback((id: string | null) => {
    setSelected((s) => ({ id, nonce: s.nonce + 1 }));
    setFocusKey((k) => k + 1);
  }, []);

  const rename = useCallback(
    async (id: string, title: string) => {
      await api.rename(id, title).catch(() => undefined);
      void refresh();
    },
    [refresh],
  );

  const remove = useCallback(
    async (id: string) => {
      await api.remove(id).catch(() => undefined);
      if (state.sessionId === id) select(null);
      void refresh();
    },
    [refresh, select, state.sessionId],
  );

  const toggleFiles = useCallback(() => {
    setFilesOpen((o) => {
      try {
        localStorage.setItem('filesOpen', o ? '0' : '1');
      } catch {
        // ignore
      }
      return !o;
    });
  }, []);

  // a card in the conversation can put its element into the sentence (and
  // show that it is in): the box says what it holds, and takes an edit
  useEffect(() => {
    setDraftEditor((change) => {
      setDraft(change);
      setFocusKey((k) => k + 1);
    });
    return () => setDraftEditor(null);
  }, []);
  useEffect(() => tellDraft(draft), [draft]);

  const insertText = useCallback((text: string) => {
    setDraft((d) => (d && !d.endsWith(' ') ? `${d} ${text}` : `${d}${text}`));
    setFocusKey((k) => k + 1);
  }, []);

  const projectName = config?.projectName ?? '…';
  const projectDir = config?.projectDir ?? '';
  const pending = state.pending[0];

  // an element card's Use answers the agent as typed words (#942)
  useEffect(() => {
    setSender((text) => session.send(withViewing(text, viewingOn), [], []));
    return () => setSender(null);
  }, [session, viewingOn]);

  // Asked on the spot (lib/spot.ts): a place marked in the studio's 3D and words typed there, sent as a message. The
  // page is told when it is taken, and how it goes until it is answered.
  const spots = useRef(new Map<string, Spot>());
  const shownChat = useRef(selected);
  shownChat.current = selected;
  const takeSpot = useRef<(m: Record<string, unknown>) => void>(() => {});
  takeSpot.current = (m) => {
    const ask = readSpotAsk(m);
    if (!ask) return;
    const tell = (state: string, text = '') => tellParent({ type: 'ask_state', id: ask.id, state, text });
    if (config?.viewOnly) return tell('failed', 'this chat is view only.');
    if (state.status === 'connecting' || connection !== 'open' || !sessionsLoaded) return tell('failed', 'the chat is still opening. Try again in a moment.');
    tell('working');                   // taken: the page stops waiting, however long the picture takes
    const chat = selected;
    void (async () => {
      try {
        const files = ask.picture ? [await api.attach(pictureBlob(ask.picture), 'chosen-in-the-3d.jpg')] : [];
        if (shownChat.current.nonce !== chat.nonce) return tell('failed', 'another conversation was opened meanwhile.');
        stoppedByUser.current = false;
        tellParent({ type: 'user_message', text: ask.text });
        const waits = ['running', 'requires_action', 'starting'].includes(statusNow.current);
        const text = `${ask.line}\n${withAttachments(ask.text, files)}`;
        spots.current.set(ask.id, newSpot(sendNow.current(text, files, ask.picture ? [ask.picture] : []), text, waits));
      } catch (err) {
        tell('failed', err instanceof Error ? err.message : String(err));
      }
    })();
  };
  const statusNow = useRef<string>(shownStatus);
  statusNow.current = shownStatus;
  const sendNow = useRef(session.send);
  sendNow.current = session.send;
  useEffect(() => (embed ? hearParent((m) => takeSpot.current(m)) : undefined), []);
  useEffect(() => {
    if (!spots.current.size) return undefined;
    const look = () => {
      for (const [id, was] of spots.current) {
        const { spot, tell, keep } = follow(was, state.transcript.turns, shownStatus);
        if (keep) spots.current.set(id, spot);
        else spots.current.delete(id);
        if (tell) tellParent({ type: 'ask_state', id, ...tell });
      }
    };
    // the rest is said a moment before the turn's last words or its error, and before a waiting message's own run
    const rests = shownStatus === 'idle' || shownStatus === 'closed';
    if (!rests) {
      look();
      return undefined;
    }
    const t = setTimeout(look, 600);
    return () => clearTimeout(t);
  }, [state.transcript.turns, shownStatus]);

  return (
    <MentionsProvider value={mentions}>
    <ViewingProvider value={viewing}>
    <div className="flex h-full">
      {!embed && (
        <Sidebar
          sessions={sessions}
          activeId={state.sessionId}
          onSelect={select}
          onNew={() => select(null)}
          onRename={rename}
          onDelete={remove}
        />
      )}
      <div className="glass flex min-w-0 flex-1 flex-col">
        <TopBar
          projectName={projectName}
          projectDir={projectDir}
          status={state.status}
          agentsRunning={agentsRunning}
          connection={connection}
          meta={state.meta}
          models={models}
          filesOpen={filesOpen}
          hideFiles={embed}
          {...(embed ? { picker: { sessions, activeId: state.sessionId, onSelect: select } } : {})}
          onToggleFiles={toggleFiles}
          onModel={session.setModel}
          onMode={session.setPermissionMode}
        />
        <MessageList
          turns={state.transcript.turns}
          status={state.status}
          loading={state.loadingHistory}
          projectName={projectName}
          onRetry={session.retry}
          onSuggest={(text) => {
            setDraft(text);
            setFocusKey((k) => k + 1);
          }}
          {...(embed ? (page.scope === 'library' ? (config?.noSkills ? LIBRARY_SHORT_COPY : LIBRARY_COPY) : EMBED_COPY) : {})}
          noSkills={config?.noSkills === true}
        />
        {dock.length > 0 && <AgentDock lanes={dock} />}
        <WorkLine
          connection={connection}
          status={state.status}
          background={background ? state.background : null}
          since={state.busySince}
          transcript={state.transcript}
        />
        {connection === 'expired' && (
          <p className="mx-auto w-full max-w-3xl px-6 text-[12.5px] text-warn">
            This page’s access has expired. Reload the {page.scope === 'library' ? 'page' : 'project'} to continue.
          </p>
        )}
        {config?.viewOnly ? (
          <p className="mx-auto w-full max-w-3xl px-6 pb-4 pt-2 text-[12.5px] text-ink-3">
            View only: you are reading this account’s chat. Nothing you do here reaches it.
          </p>
        ) : (
        <>
        {pending && (
          <PermissionBanner
            key={pending.requestId}
            request={pending}
            queued={state.pending.length - 1}
            onAnswer={session.answerPermission}
          />
        )}
        <ChatInput
          value={draft}
          onChange={setDraft}
          status={state.status}
          onSend={(text, files, pictures) => {
            stoppedByUser.current = false;
            // the page that embeds us keeps the first thing the engineer says
            // on an empty project as its brief (Buildable issue #405) — the
            // brief is what the ENGINEER wrote, so the looking-at line stays
            // out of it and goes only to the engine, in front of the words
            if (text) tellParent({ type: 'user_message', text });
            session.send(withViewing(withAttachments(text, files), viewingOn), files, pictures);
          }}
          onStop={() => {
            if (shownStatus !== 'idle') stoppedByUser.current = true;
            session.interrupt();
          }}
          backgroundWork={background}
          connected={connection === 'open'}
          commands={commands}
          commandsLoading={commandsLoading}
          autoFocus
          focusKey={focusKey}
          mentions={mentions}
          viewing={viewingOn}
          onDismissViewing={() => setViewingOff(viewing ? viewing.text : null)}
          viewingDismissed={!!viewing && !viewingOn}
          onRestoreViewing={() => setViewingOff(null)}
          onShowViewing={canShow(viewingOn) ? () => showViewing(viewingOn) : undefined}
          chime={chimeOn}
          onChime={toggleChime}
          notify={embed && notifyHost ? { on: notifyOn, onToggle: toggleNotify, onTest: testNotify } : undefined}
          {...(embed
            ? {
                controls: {
                  meta: state.meta,
                  models,
                  locked: state.status === 'connecting',
                  onModel: session.setModel,
                  onMode: session.setPermissionMode,
                },
              }
            : {})}
        />
        </>
        )}
      </div>
      {filesOpen && !embed && <FileTree onPick={(p) => insertText(p)} refreshKey={treeKey} />}
    </div>
    </ViewingProvider>
    </MentionsProvider>
  );
}

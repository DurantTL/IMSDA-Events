"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { InitialsAvatar } from "@/components/initials-avatar";
import { useDebouncedCallback, useSearchTicket } from "@/components/search-as-you-type";
import { useConfirm } from "@/components/use-confirm";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { submitJson } from "@/lib/submit-json";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import {
  CHAT_SEARCH_MAX,
  MESSAGE_MAX,
  chatReactionKeys,
  chatReactionLabels,
  chatReactions,
  chatReportReasonLabels,
  chatReportReasons,
  initials,
  mergeMessages,
  searchCheckChunks,
  type MemberChatAction,
} from "@/modules/club-chat/domain";
import type { ChatConversation, ChatMessageView, ChatSearchResult } from "@/modules/club-chat/repository";
import styles from "./club-chat.module.css";

const POLL_MS = 8_000;
const when = (iso: string) => formatInConferenceTime(iso, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** One group's conversation. It refreshes by asking again every few seconds while the page is visible. */
export function ClubChatConversation({ groupId, initial }: { groupId: string; initial: ChatConversation }) {
  const router = useRouter();
  const { confirm, confirmDialog } = useConfirm();
  const [data, setData] = useState(initial);
  const [draft, setDraft] = useState("");
  useUnsavedChangesGuard(Boolean(draft.trim()), "You have a message you have not sent. Leave this page and discard it?");
  const [replyTo, setReplyTo] = useState<ChatMessageView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const scroller = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  // The oldest message on screen: each refresh rereads from here, so changes reach older messages too.
  const oldestLoaded = useRef<string | null>(initial.messages[0]?.id ?? null);
  const atBottom = useRef(true);
  const readUpTo = useRef<string | null>(null);
  const url = `/api/attendee/club-chat/${encodeURIComponent(groupId)}`;

  // Search: the results stand in for the message list until the box is cleared.
  const [search, setSearch] = useState("");
  const [found, setFound] = useState<{ results: ChatSearchResult[]; olderThan: string | null; words: string } | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const searchTicket = useSearchTicket();
  const searchSoon = useDebouncedCallback(() => void runSearch(search));
  const searchInput = useRef<HTMLInputElement>(null);
  // The ids of the open results, for the refresh to ask about.
  const foundIds = useRef<string[]>([]);
  useEffect(() => { foundIds.current = found?.results.map((result) => result.id) ?? []; }, [found]);

  async function runSearch(text: string, before?: string) {
    const words = text.trim();
    const ticket = searchTicket.next();
    setSearchError("");
    if (!words) {
      setFound(null);
      setSearching(false);
      return;
    }
    setSearching(true);
    try {
      const params = new URLSearchParams({ q: words, ...(before ? { before } : {}) });
      const response = await fetch(`${url}/search?${params}`, { cache: "no-store" });
      if (!searchTicket.isCurrent(ticket)) return;
      if (response.status === 401 || response.status === 403 || response.status === 404) {
        setFound(null);
        await refresh();
        return;
      }
      const page = await response.json() as { results: ChatSearchResult[]; olderThan: string | null; message?: string };
      if (!searchTicket.isCurrent(ticket)) return;
      if (!response.ok) throw new Error(page.message);
      setFound((current) => ({ words, olderThan: page.olderThan, results: before && current ? [...current.results, ...page.results] : page.results }));
    } catch (caught) {
      if (searchTicket.isCurrent(ticket)) setSearchError((caught instanceof Error && caught.message) || "The search did not work. Try again.");
    } finally {
      if (searchTicket.isCurrent(ticket)) setSearching(false);
    }
  }

  function clearSearch() {
    searchSoon.cancel();
    searchTicket.invalidate();
    setSearch("");
    setFound(null);
    setSearching(false);
    setSearchError("");
    searchInput.current?.focus();
  }

  const post = useCallback((action: MemberChatAction) => submitJson(url, action), [url]);

  const refresh = useCallback(async () => {
    try {
      const from = oldestLoaded.current;
      const [asked = [], ...others] = searchCheckChunks(foundIds.current);
      const params = new URLSearchParams({ ...(from ? { from } : {}), ...(asked.length > 0 ? { check: asked.join(",") } : {}) }).toString();
      const response = await fetch(params ? `${url}?${params}` : url, { cache: "no-store" });
      // Access can end at any time: leave the conversation as soon as the server says so.
      if (response.status === 401 || response.status === 403 || response.status === 404) {
        setData((current) => ({ ...current, messages: [], pinned: [] }));
        setFound(null);
        oldestLoaded.current = null;
        router.refresh();
        return;
      }
      if (!response.ok) return;
      const next = await response.json() as ChatConversation;
      // A result deleted, removed or no longer readable since the search leaves the list. Only ids a request answered
      // for can count as gone.
      const drop = (ids: string[], shown: string[]) => {
        const lost = new Set(ids.filter((id) => !shown.includes(id)));
        if (lost.size > 0) setFound((current) => current && { ...current, results: current.results.filter((result) => !lost.has(result.id)) });
      };
      drop(asked, next.stillShown);
      for (const chunk of others) {
        const more = await fetch(`${url}?${new URLSearchParams({ check: chunk.join(",") })}`, { cache: "no-store" });
        if (!more.ok) break;
        drop(chunk, (await more.json() as ChatConversation).stillShown);
      }
      // An answer asked for before older messages were loaded would drop them again.
      if (oldestLoaded.current !== from) return;
      oldestLoaded.current = next.messages[0]?.id ?? null;
      setData(next);
    } catch {
      // Offline for a moment: the next round tries again.
    }
  }, [url, router]);

  useEffect(() => {
    const timer = setInterval(() => { if (!document.hidden) void refresh(); }, POLL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const newest = data.messages.at(-1)?.id ?? null;
  const searchShown = found !== null;
  useEffect(() => {
    // Behind the search results nothing is scrolled or marked read.
    if (searchShown) return;
    if (atBottom.current && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
    if (newest && readUpTo.current !== newest && !document.hidden) {
      readUpTo.current = newest;
      void post({ action: "READ" });
    }
  }, [newest, post, searchShown]);

  async function run(action: MemberChatAction, done?: string) {
    setBusy(true);
    setError("");
    setNotice("");
    const response = await post(action);
    setBusy(false);
    if (!response.ok) {
      setError(typeof response.body.message === "string" ? response.body.message : "That did not work. Try again.");
      return false;
    }
    if (done) setNotice(done);
    await refresh();
    return true;
  }

  async function remove(message: ChatMessageView) {
    if (await confirm({ title: "Delete this message", body: "Its words are removed for everyone and cannot be brought back. If it has been reported, conference staff can still read it until they close the report.", confirmLabel: "Delete message", destructive: true })) await run({ action: "DELETE", messageId: message.id });
  }

  async function send(event: React.FormEvent) {
    event.preventDefault();
    if (!draft.trim()) return;
    atBottom.current = true;
    if (await run({ action: "SEND", body: draft.trim(), replyToId: replyTo?.id ?? null })) {
      setDraft("");
      setReplyTo(null);
    }
  }

  async function loadOlder() {
    if (!data.olderThan) return;
    setBusy(true);
    try {
      const response = await fetch(`${url}?before=${encodeURIComponent(data.olderThan)}`, { cache: "no-store" });
      if (!response.ok) throw new Error();
      const page = await response.json() as ChatConversation;
      atBottom.current = false;
      oldestLoaded.current = page.messages[0]?.id ?? oldestLoaded.current;
      setData((current) => ({ ...current, messages: mergeMessages(page.messages, current.messages), olderThan: page.olderThan }));
    } catch {
      setError("Older messages could not be loaded.");
    } finally {
      setBusy(false);
    }
  }

  function reply(message: ChatMessageView) {
    setReplyTo(message);
    composer.current?.focus();
  }

  async function leave() {
    if (!(await confirm({ title: `Leave ${data.group.name}`, body: "Only conference staff can add you again.", confirmLabel: "Leave group", destructive: true }))) return;
    setBusy(true);
    const response = await post({ action: "LEAVE" });
    setBusy(false);
    if (!response.ok) { setError("You could not leave. Try again."); return; }
    router.push("/account/groups");
    router.refresh();
  }

  const { messages, olderThan } = data;
  const { group, me } = data;
  const results = found?.results ?? [];

  return (
    <section className={`${styles.card} ${styles.chat}`} aria-labelledby="club-chat-title">
      <div className={styles.head}>
        <div>
          <h2 id="club-chat-title">{group.name}</h2>
          <p className={styles.fine}>
            {`${data.memberCount} ${data.memberCount === 1 ? "member" : "members"}`}
            {group.announcementsOnly ? " · Announcements only" : ""}
            {group.closed ? " · Closed" : ""}
          </p>
          {group.description && <p className={styles.fine}>{group.description}</p>}
          {group.hasMinors && <p className={styles.fine}><strong>This group includes members under 18.</strong> Their parents can read it.</p>}
        </div>
        <div className={styles.tools}>
          <button className={`secondary-button ${styles.pill} ${me.muted ? styles.on : ""}`} type="button" disabled={busy} aria-pressed={me.muted} onClick={() => void run({ action: "MUTE", muted: !me.muted })}>
            {me.muted ? "Muted" : "Mute"}
          </button>
          {me.admin && !group.closed && (
            <button className={`secondary-button ${styles.pill} ${group.announcementsOnly ? styles.on : ""}`} type="button" disabled={busy} aria-pressed={group.announcementsOnly} onClick={() => void run({ action: "ANNOUNCEMENTS_ONLY", on: !group.announcementsOnly })}>
              Announcements only
            </button>
          )}
          <button className={`secondary-button ${styles.pill}`} type="button" disabled={busy} onClick={() => void leave()}>Leave group</button>
        </div>
      </div>

      <form
        className={styles.search}
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          searchSoon.cancel();
          void runSearch(search);
        }}
      >
        <label htmlFor="club-chat-search">Search messages</label>
        <div>
          <input
            ref={searchInput}
            id="club-chat-search"
            type="search"
            autoComplete="off"
            maxLength={CHAT_SEARCH_MAX}
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              if (!event.target.value.trim()) {
                searchSoon.cancel();
                void runSearch(event.target.value);
              } else searchSoon.schedule();
            }}
          />
          <button className={`secondary-button ${styles.pill}`} type="submit">{searching ? "Searching…" : "Search"}</button>
          {search && <button className={`secondary-button ${styles.pill}`} type="button" onClick={clearSearch}>Clear filters</button>}
        </div>
        {searchError && <p className="form-error" role="alert">{searchError}</p>}
        <p className="sr-only" role="status">{found ? `${results.length} ${results.length === 1 ? "message" : "messages"} shown for ${found.words}.` : ""}</p>
      </form>

      {found && (
        <section className={styles.results} aria-label="Search results" tabIndex={0}>
          {results.length === 0 && <p className={styles.fine}>No messages match. Try fewer or different words, or choose Clear filters.</p>}
          {results.map((result) => (
            <article key={result.id} className={styles.message}>
              <InitialsAvatar initials={initials(result.authorName)} name={result.authorName} photo={result.authorPhoto} />
              <div className={styles.bubble}>
                <p className={styles.who}><strong>{result.isOwn ? "You" : result.authorName}</strong><time dateTime={result.createdAt}>{when(result.createdAt)}</time></p>
                <p className={styles.body}>{result.body}</p>
              </div>
            </article>
          ))}
          {found.olderThan && <button className={`secondary-button ${styles.pill}`} type="button" disabled={searching} onClick={() => void runSearch(found.words, found.olderThan!)}>Show older matches</button>}
        </section>
      )}

      {!found && data.pinned.length > 0 && (
        <section className={styles.pinned} aria-label="Pinned messages">
          {data.pinned.map((message) => (
            <div key={message.id}>
              <p><strong>{`Pinned · ${message.authorName}: `}</strong>{message.body}</p>
              {me.admin && !group.closed && <button className={`secondary-button ${styles.pill}`} type="button" disabled={busy} onClick={() => void run({ action: "PIN", messageId: message.id, pinned: false })}>Unpin</button>}
            </div>
          ))}
        </section>
      )}

      {/* Focusable so the keyboard can scroll it. */}
      <div
        className={styles.scroll}
        hidden={searchShown}
        ref={scroller}
        role="log"
        aria-label="Messages"
        tabIndex={0}
        onScroll={(event) => {
          const node = event.currentTarget;
          atBottom.current = node.scrollHeight - node.scrollTop - node.clientHeight < 60;
        }}
      >
        {olderThan && <button className={`secondary-button ${styles.pill}`} type="button" disabled={busy} onClick={() => void loadOlder()}>Show older messages</button>}
        {messages.length === 0 && <p className={styles.fine}>No messages yet.</p>}
        {messages.map((message) => (
          <article key={message.id} className={`${styles.message} ${message.isOwn ? styles.own : ""}`}>
            <InitialsAvatar initials={initials(message.authorName)} name={message.authorName} photo={message.authorPhoto} />
            <div className={styles.bubble}>
              <p className={styles.who}><strong>{message.isOwn ? "You" : message.authorName}</strong><time dateTime={message.createdAt}>{when(message.createdAt)}</time></p>
              {message.replyTo && <p className={styles.quote}><strong>{message.replyTo.authorName}</strong>{message.replyTo.snippet}</p>}
              {message.state === "shown" && <p className={styles.body}>{message.body}</p>}
              {message.state === "deleted" && <p className={styles.gone}>Message deleted</p>}
              {message.state === "hidden" && <p className={styles.gone}>Removed by the conference</p>}
              {message.reactions.length > 0 && (
                <div className={styles.reactions}>
                  {message.reactions.map((reaction) => (
                    <button key={reaction.key} className={`secondary-button ${styles.pill} ${reaction.mine ? styles.on : ""}`} type="button" disabled={busy || group.closed || (me.waiting && !reaction.mine)} aria-pressed={reaction.mine} aria-label={`${chatReactionLabels[reaction.key]}: ${reaction.count}`} onClick={() => void run({ action: "REACT", messageId: message.id, reaction: reaction.key, on: !reaction.mine })}>
                      {chatReactions[reaction.key]} {reaction.count}
                    </button>
                  ))}
                </div>
              )}
              <MessageMenu message={message} admin={me.admin} closed={group.closed || me.waiting} canSend={me.canSend} busy={busy} run={run} reply={reply} remove={remove} />
            </div>
          </article>
        ))}
      </div>

      {error && <p className="form-error" role="alert">{error}</p>}
      {notice && <p className={styles.fine} role="status">{notice}</p>}

      {me.canSend ? (
        <form className={styles.compose} onSubmit={(event) => void send(event)}>
          {replyTo && (
            <div className={styles.send}>
              <p className={styles.quote}><strong>{`Replying to ${replyTo.authorName}`}</strong>{replyTo.body.slice(0, 140)}</p>
              <button className={`secondary-button ${styles.pill}`} type="button" onClick={() => setReplyTo(null)}>Cancel reply</button>
            </div>
          )}
          <label>
            Message
            <textarea ref={composer} value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={MESSAGE_MAX} rows={2} />
          </label>
          <div className={styles.send}>
            <p className={styles.fine}>{group.hasMinors ? "Everyone in this group, and parents of members under 18, can read what you write." : "Adults only. Everyone in this group can read what you write."}</p>
            <button className={`primary-button ${styles.primary} ${styles.sendButton}`} type="submit" disabled={busy || !draft.trim()}>Send</button>
          </div>
        </form>
      ) : (
        <p className={styles.fine}>{group.closed ? "This group is closed. You can read it, but not post." : me.waiting ? "This group includes members under 18. Posting opens when at least three members can use it, including an adult." : "Only group admins post here."}</p>
      )}
      {confirmDialog}
    </section>
  );
}

function MessageMenu({ message, admin, closed, canSend, busy, run, reply, remove }: {
  message: ChatMessageView;
  admin: boolean;
  closed: boolean;
  canSend: boolean;
  busy: boolean;
  run: (action: MemberChatAction, done?: string) => Promise<boolean>;
  reply: (message: ChatMessageView) => void;
  remove: (message: ChatMessageView) => Promise<void>;
}) {
  const shown = message.state === "shown";
  const [reason, setReason] = useState<(typeof chatReportReasons)[number]>("CONDUCT");
  const canDelete = message.isOwn && message.state !== "deleted";
  if (!shown && !canDelete) return null;
  return (
    <details className={styles.menu}>
      <summary>Options<span className="sr-only">{` for message from ${message.authorName}, ${when(message.createdAt)}`}</span></summary>
      <div>
        {shown && canSend && <button className={`secondary-button ${styles.pill}`} type="button" onClick={() => reply(message)}>Reply</button>}
        {shown && !closed && chatReactionKeys.map((key) => (
          <button key={key} className={`secondary-button ${styles.pill}`} type="button" disabled={busy} aria-label={chatReactionLabels[key]} onClick={() => void run({ action: "REACT", messageId: message.id, reaction: key, on: true })}>{chatReactions[key]}</button>
        ))}
        {shown && admin && !closed && (
          <button className={`secondary-button ${styles.pill}`} type="button" disabled={busy} onClick={() => void run({ action: "PIN", messageId: message.id, pinned: !message.pinned })}>{message.pinned ? "Unpin" : "Pin"}</button>
        )}
        {canDelete && (
          <button className={`secondary-button ${styles.pill}`} type="button" disabled={busy} onClick={() => void remove(message)}>Delete</button>
        )}
      </div>
      {shown && !message.isOwn && (message.reported ? <p className={styles.fine}>You reported this message.</p> : (
        <div>
          <label className={styles.field}>
            Report reason
            <select value={reason} onChange={(event) => setReason(event.target.value as typeof reason)}>
              {chatReportReasons.map((value) => <option key={value} value={value}>{chatReportReasonLabels[value]}</option>)}
            </select>
          </label>
          <button className={`secondary-button ${styles.pill}`} type="button" disabled={busy} onClick={() => void run({ action: "REPORT", messageId: message.id, reason, detail: "" }, "Reported. Conference staff will look at it.")}>Report</button>
        </div>
      ))}
    </details>
  );
}

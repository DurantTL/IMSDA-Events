"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { BarChart3, Bell, CheckCircle2, Flag, Heart, Lock, MessageCircle, Pencil, Pin, Send, ShieldCheck, Trash2 } from "lucide-react";
import { EVENT_PHOTO_RETENTION_DAYS } from "@/modules/event-photos/domain";
import { CommunityBadges } from "@/components/community-badges";
import { MentionText, MentionTextarea, writtenPicks, type MentionPick } from "@/components/community-mention-field";
import { CommunityPoll, CommunityPollFields, type CommunityPollData } from "@/components/community-poll";
import { CommunityRecentPhotos, CommunitySharePhoto, type CommunityPhotos } from "@/components/community-event-photos";
import { initialsFor, InitialsAvatar } from "@/components/initials-avatar";
import { useConfirm } from "@/components/use-confirm";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { eventPhotoStateLabels } from "@/components/attendee-event-photos";
import { EventPhotoTakedownRequest, eventPhotoTakedownSentText, type EventPhotoTakedownDraft } from "@/components/event-photo-takedown";
import { useDebouncedCallback, useSearchTicket } from "@/components/search-as-you-type";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { communityTopicLabels, communityTopics, parseCommunityTopic, type CommunityTopic } from "@/modules/community/domain";
import type { CommunityBadgeKey } from "@/modules/community/points-domain";
import type { EventPhotoState } from "@/modules/event-photos/visibility";
import styles from "./attendee-community-board.module.css";

export type AttendeeCommunityPost = {
  id: string;
  parentId: string | null;
  body: string;
  status: "PUBLISHED" | "HIDDEN" | "REMOVED";
  topic: CommunityTopic;
  pinned: boolean;
  amenCount: number;
  hasAmen: boolean;
  createdAt: string;
  authorName: string;
  authorPhoto?: string | null;
  authorBadges?: CommunityBadgeKey[];
  isOwn: boolean;
  isReported: boolean;
  authorDeleted: boolean;
  editedAt: string | null;
  photo: { id: string; state: EventPhotoState } | null;
  mentions: string[];
  poll: CommunityPollData | null;
  replies: AttendeeCommunityPost[];
};

export type AttendeeCommunityBoardData = {
  eventId: string;
  eventName: string;
  /** Past its closing date: read-only, and after `expired` not readable either. */
  closed: boolean;
  expired: boolean;
  closesAt: string;
  deletesAt: string;
  /** Event photos are on, so the feed can hold photo posts. */
  photosOn?: boolean;
  settings: {
    isEnabled: boolean;
    allowNewPosts: boolean;
    allowReplies: boolean;
    conductVersion: number;
    conductText: string;
    retentionDays: number;
  };
  participation: {
    conductAccepted: boolean;
    notificationPreference: "NONE" | "REPLIES" | "ALL";
  };
  posts: AttendeeCommunityPost[];
  nextPostCursor: string | null;
  notifications: Array<{
    id: string;
    kind: "NEW_POST" | "REPLY" | "MENTION";
    read: boolean;
    createdAt: string;
    actorName: string;
    postId: string;
    excerpt: string;
  }>;
};

type CommunitySearchResult = {
  id: string;
  parentId: string | null;
  body: string;
  topic: CommunityTopic;
  createdAt: string;
  authorName: string;
  authorPhoto?: string | null;
  authorBadges?: CommunityBadgeKey[];
  isOwn: boolean;
  mentions: string[];
};

/** A saved draft list (mention choices, poll options) from this device, or nothing. */
function storedList<T>(raw: string): T[] | null {
  try {
    const value = JSON.parse(raw) as unknown;
    return Array.isArray(value) ? value as T[] : null;
  } catch {
    return null;
  }
}

function mentionRefs(body: string, picked: MentionPick[]) {
  return writtenPicks(body, picked).map((person) => person.ref);
}

/** The Edit box of one's own post or reply, with the same "@" suggestions as writing a new one. */
function EditFields({ endpoint, body, label }: { endpoint: string; body: string; label: string }) {
  const [value, setValue] = useState(body);
  const [picked, setPicked] = useState<MentionPick[]>([]);
  return (
    <>
      <MentionTextarea aria-label={label} endpoint={endpoint} maxLength={1500} name="body" onPickedChange={setPicked} onValueChange={setValue} picked={picked} required rows={3} value={value} />
      {mentionRefs(value, picked).map((ref) => <input key={ref} name="mention" type="hidden" value={ref} />)}
    </>
  );
}

function dateTime(value: string) {
  return formatInConferenceTime(value, { dateStyle: "medium", timeStyle: "short" });
}

function Avatar({ name, photo, small = false }: { name: string; photo?: string | null; small?: boolean }) {
  return <InitialsAvatar initials={initialsFor(name)} name={name} photo={photo} small={small} />;
}

/** Replaces one post or reply by id. */
function updatePost(
  posts: AttendeeCommunityPost[],
  id: string,
  change: (post: AttendeeCommunityPost) => AttendeeCommunityPost,
): AttendeeCommunityPost[] {
  return posts.map((post) => post.id === id ? change(post) : { ...post, replies: post.replies.map((reply) => reply.id === id ? change(reply) : reply) });
}

export function AttendeeCommunityBoard({
  community,
  initialTopic = null,
  previewPath,
  side,
  lead,
  photos,
}: {
  community: AttendeeCommunityBoardData;
  initialTopic?: CommunityTopic | null;
  /** Set for the read-only staff preview: the address topic links stay on. */
  previewPath?: string;
  /** Announcements, rules and other side content, rendered on the server. */
  side: ReactNode;
  /** Shown above the feed on narrow screens only, where the side column falls below it. */
  lead?: ReactNode;
  /** Set when event photos are on and this viewer may open them. Nothing of it shows in the staff preview. */
  photos?: CommunityPhotos;
}) {
  const preview = Boolean(previewPath);
  // The action in progress, so only the button that started it changes its label (B10).
  const [working, setWorking] = useState<string | null>(null);
  const busy = working !== null;
  const [notice, setNotice] = useState("");
  const [feedFailed, setFeedFailed] = useState(false);
  // One Amen request per post at a time, so quick taps cannot leave the page and the saved value apart.
  const amenInFlight = useRef(new Set<string>());
  const [amenPending, setAmenPending] = useState<ReadonlySet<string>>(new Set());
  const { confirm, confirmDialog } = useConfirm();
  const [error, setError] = useState("");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  // Who was chosen from the "@" suggestions, by draft, and the options of a poll being written.
  const [picks, setPicks] = useState<Record<string, MentionPick[]>>({});
  const [pollOptions, setPollOptions] = useState<string[] | null>(null);
  const [votePending, setVotePending] = useState<ReadonlySet<string>>(new Set());
  const voteInFlight = useRef(new Set<string>());
  const [topic, setTopic] = useState<CommunityTopic | null>(initialTopic);
  const [composeTopic, setComposeTopic] = useState<CommunityTopic>(initialTopic ?? "GENERAL");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<CommunitySearchResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [posts, setPosts] = useState(community.posts);
  const [nextPostCursor, setNextPostCursor] = useState(community.nextPostCursor);
  const [loadingFeed, setLoadingFeed] = useState(false);
  // A post or reply with typed text that is not sent yet (B6, #1468). The drafts also stay on this device, so the
  // reload after an action never asks.
  const hasUnsentDraft = Object.values(drafts).some((body) => body.trim() !== "");
  // A chosen photo or typed description is not kept on the device, so the reload after an action asks about it.
  const [photoDirty, setPhotoDirty] = useState(false);
  // Removal requests typed but not sent, by post. Like a chosen photo, they are not kept on the device.
  const [takedownDrafts, setTakedownDrafts] = useState<Record<string, EventPhotoTakedownDraft>>({});
  const takedownDraftsNow = useRef(takedownDrafts);
  // Changes after an in-place save, so the post cards start fresh as they would after a reload.
  const [feedVersion, setFeedVersion] = useState(0);
  // Read after a save returns, so a photo chosen while it was saving also counts.
  const photoDirtyNow = useRef(false);
  const router = useRouter();
  const changePhotoDirty = (dirty: boolean) => {
    photoDirtyNow.current = dirty;
    setPhotoDirty(dirty);
  };
  const changeTakedownDraft = (postId: string, draft: EventPhotoTakedownDraft | null) => {
    const next = { ...takedownDraftsNow.current };
    if (draft) next[postId] = draft;
    else delete next[postId];
    takedownDraftsNow.current = next;
    setTakedownDrafts(next);
  };
  const takedownDirty = Object.keys(takedownDrafts).length > 0;
  const allowNavigation = useUnsavedChangesGuard(
    hasUnsentDraft || photoDirty || takedownDirty,
    photoDirty
      ? "You have a photo that is not sent. Leave this page and discard it?"
      : takedownDirty
        ? "You have a removal request that is not sent. Leave this page and discard it?"
        : "You have a post or reply that is not sent. Leave this page and discard it?",
  );
  const endpoint = `/api/attendee/events/${encodeURIComponent(community.eventId)}/community`;
  const draftPrefix = `imsda-community-draft:${community.eventId}:`;
  const noticeKey = `imsda-community-notice:${community.eventId}`;
  const picksPrefix = `imsda-community-mentions:${community.eventId}:`;
  const pollKey = `imsda-community-poll:${community.eventId}`;
  const unread = community.notifications.filter((notification) => !notification.read);
  const readable = community.settings.isEnabled && !community.expired && community.participation.conductAccepted;
  // Reading, reporting and removing your own go on after closing; nothing new is added.
  const readOnly = community.closed;
  // Photos go sooner than posts; once that day has passed there is nothing more to say about them.
  const [openedAt] = useState(() => Date.now());
  const photosGoAt = new Date(community.deletesAt).getTime() - (community.settings.retentionDays - EVENT_PHOTO_RETENTION_DAYS) * 86_400_000;
  const closedOn = formatInConferenceTime(community.closesAt, { dateStyle: "long" });

  function draftKey(parentId?: string) {
    return parentId ?? "new-post";
  }

  useEffect(() => {
    if (preview || community.closed) return;
    const frame = window.requestAnimationFrame(() => {
      try {
        const options = storedList<string>(window.localStorage.getItem(pollKey) ?? "");
        if (options) setPollOptions(options);
        const recovered: Record<string, string> = {};
        const chosen: Record<string, MentionPick[]> = {};
        for (let index = 0; index < window.localStorage.length; index += 1) {
          const storageKey = window.localStorage.key(index);
          if (storageKey?.startsWith(picksPrefix)) {
            const list = storedList<MentionPick>(window.localStorage.getItem(storageKey) ?? "");
            if (list) chosen[storageKey.slice(picksPrefix.length)] = list.filter((pick) => typeof pick.ref === "string");
          }
          if (!storageKey?.startsWith(draftPrefix)) continue;
          const body = window.localStorage.getItem(storageKey);
          if (body) recovered[storageKey.slice(draftPrefix.length)] = body;
        }
        if (Object.keys(recovered).length > 0) setDrafts(recovered);
        setPicks(chosen);
      } catch {
        // Draft recovery is a convenience. Private browsing or storage policy
        // must never prevent an attendee from using the community.
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [draftPrefix, picksPrefix, pollKey, preview, community.closed]);

  // A confirmation carried over the reload that follows a new post or reply.
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      try {
        const saved = window.sessionStorage.getItem(noticeKey);
        if (!saved) return;
        window.sessionStorage.removeItem(noticeKey);
        setNotice(saved);
      } catch {
        // Without storage the new post itself is the confirmation.
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [noticeKey]);

  function keep(storageKey: string, value: string) {
    try {
      if (value) window.localStorage.setItem(storageKey, value);
      else window.localStorage.removeItem(storageKey);
    } catch {
      // See draft-recovery note above.
    }
  }

  function savePicks(parentId: string | undefined, picked: MentionPick[]) {
    const key = draftKey(parentId);
    setPicks((current) => ({ ...current, [key]: picked }));
    keep(`${picksPrefix}${key}`, picked.length > 0 ? JSON.stringify(picked) : "");
  }

  function savePoll(options: string[] | null) {
    setPollOptions(options);
    keep(pollKey, options ? JSON.stringify(options) : "");
  }

  function saveDraft(parentId: string | undefined, body: string) {
    const key = draftKey(parentId);
    setDrafts((current) => ({ ...current, [key]: body }));
    try {
      if (body) window.localStorage.setItem(`${draftPrefix}${key}`, body);
      else window.localStorage.removeItem(`${draftPrefix}${key}`);
    } catch {
      // See draft-recovery note above.
    }
  }

  function clearDraft(parentId?: string) {
    const key = draftKey(parentId);
    savePicks(parentId, []);
    if (!parentId) savePoll(null);
    setDrafts((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
    try {
      window.localStorage.removeItem(`${draftPrefix}${key}`);
    } catch {
      // See draft-recovery note above.
    }
  }

  async function send(body: Record<string, unknown>, url = endpoint, method = "POST") {
    const response = await fetch(url, {
      method,
      headers: { "content-type": "application/json" },
      ...(method === "DELETE" ? {} : { body: JSON.stringify(body) }),
    });
    const result = await response.json() as { message?: string; poll?: CommunityPollData };
    if (!response.ok) throw new Error(result.message ?? "The community action failed.");
    return result;
  }

  async function action(key: string, body: Record<string, unknown>, onSuccess?: () => void, url?: string, method?: string) {
    setWorking(key);
    setError("");
    setNotice("");
    try {
      await send(body, url, method);
      onSuccess?.();
      if (photoDirtyNow.current || Object.keys(takedownDraftsNow.current).length > 0) {
        await refreshInPlace();
        return;
      }
      allowNavigation();
      window.location.reload();
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "The community action failed.";
      setError(body.action === "CREATE_POST" ? `${message} Your draft is still saved on this device.` : message);
      setWorking(null);
    }
  }

  /** A reload would drop a chosen photo, so the feed and the page's data are read again instead. */
  async function refreshInPlace() {
    let saved: string | null = null;
    try {
      saved = window.sessionStorage.getItem(noticeKey);
      window.sessionStorage.removeItem(noticeKey);
    } catch {
      // See the confirmation note above.
    }
    setNotice(saved ?? "Your change is saved.");
    // A new post under another topic's filter has already moved the address to its topic.
    const next = parseCommunityTopic(new URL(window.location.href).searchParams.get("topic"));
    setTopic(next);
    // Search results would keep the old words, and an open Edit box its old text.
    clearSearch();
    router.refresh();
    await loadFeed(next);
    setFeedVersion((version) => version + 1);
    setWorking(null);
  }

  /** Amen updates in place, so the reader keeps their spot; a refusal puts the count back. */
  async function toggleAmen(post: AttendeeCommunityPost) {
    if (amenInFlight.current.has(post.id)) return;
    amenInFlight.current.add(post.id);
    setAmenPending(new Set(amenInFlight.current));
    const amen = !post.hasAmen;
    const set = (value: boolean) => setPosts((current) => updatePost(current, post.id, (item) => item.hasAmen === value
      ? item
      : { ...item, hasAmen: value, amenCount: item.amenCount + (value ? 1 : -1) }));
    setError("");
    set(amen);
    try {
      await send({ action: "SET_AMEN", postId: post.id, amen });
      // A topic reload may have replaced the list while this was saving.
      set(amen);
    } catch (caught) {
      set(!amen);
      setError(caught instanceof Error ? caught.message : "The community action failed.");
    } finally {
      amenInFlight.current.delete(post.id);
      setAmenPending(new Set(amenInFlight.current));
    }
  }

  /** A vote updates in place, so the reader keeps their spot; the server sends back the results. */
  async function vote(post: AttendeeCommunityPost, optionId: string | null) {
    if (voteInFlight.current.has(post.id) || optionId === post.poll?.myOptionId) return;
    voteInFlight.current.add(post.id);
    setVotePending(new Set(voteInFlight.current));
    setError("");
    try {
      const { poll } = await send({ action: "SET_POLL_VOTE", postId: post.id, optionId });
      if (poll) setPosts((current) => updatePost(current, post.id, (item) => ({ ...item, poll })));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The community action failed.");
    } finally {
      voteInFlight.current.delete(post.id);
      setVotePending(new Set(voteInFlight.current));
    }
  }

  /** A photo post is deleted with its photo, through the photo's own delete, in one step. */
  async function deletePhotoPost(post: AttendeeCommunityPost, photoId: string) {
    if (!(await confirm({
      title: "Delete your photo and post?",
      body: <p>The photo and your post’s text are deleted for good. Replies from others stay, as with any deleted post.</p>,
      confirmLabel: "Delete photo and post",
      destructive: true,
    }))) return;
    const url = `/api/attendee/events/${encodeURIComponent(community.eventId)}/photos/${encodeURIComponent(photoId)}`;
    void action(`delete:${post.id}`, {}, undefined, url, "DELETE");
  }

  /** The photos page's own removal request, so the photo and its post are hidden at once. */
  function askToRemovePhoto(post: AttendeeCommunityPost, photoId: string, request: { reason: string; detail: string }) {
    const url = `/api/attendee/events/${encodeURIComponent(community.eventId)}/photos/${encodeURIComponent(photoId)}/takedown`;
    void action(`takedown:${post.id}`, request, () => {
      changeTakedownDraft(post.id, null);
      try {
        window.sessionStorage.setItem(noticeKey, eventPhotoTakedownSentText);
      } catch {
        // The post leaving the board is the confirmation.
      }
    }, url);
  }

  async function deleteOwn(id: string, kind: "post" | "reply", hasPoll: boolean) {
    if (!(await confirm({
      title: `Delete your ${kind}?`,
      body: <p>{`Your ${kind} is removed from the board.${hasPoll ? " Its poll and votes are removed too." : ""}`}</p>,
      confirmLabel: `Delete ${kind}`,
      destructive: true,
    }))) return;
    void action(`delete:${id}`, { action: "DELETE_POST", postId: id });
  }

  function submitPost(event: React.FormEvent<HTMLFormElement>, parentId?: string) {
    event.preventDefault();
    const body = drafts[draftKey(parentId)] ?? "";
    void action(`create:${draftKey(parentId)}`, {
      action: "CREATE_POST",
      body,
      mentionRefs: mentionRefs(body, picks[draftKey(parentId)] ?? []),
      ...(!parentId && pollOptions ? { poll: { options: pollOptions } } : {}),
      parentId: parentId ?? null,
      ...(parentId ? {} : { topic: composeTopic }),
    }, () => {
      clearDraft(parentId);
      // Under another topic's filter the new post would be out of sight, so the reload shows its topic.
      if (!parentId && topic && topic !== composeTopic) {
        const url = new URL(window.location.href);
        url.searchParams.set("topic", composeTopic.toLowerCase());
        window.history.pushState(null, "", url);
      }
      try {
        window.sessionStorage.setItem(noticeKey, parentId ? "Your reply is posted." : "Your post is up.");
      } catch {
        // See the confirmation note above.
      }
    });
  }

  function submitReport(event: React.FormEvent<HTMLFormElement>, postId: string) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void action(`report:${postId}`, {
      action: "REPORT_POST",
      postId,
      reason: String(form.get("reason") ?? "OTHER"),
      detail: String(form.get("detail") ?? ""),
    });
  }

  function submitEdit(event: React.FormEvent<HTMLFormElement>, postId: string) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void action(`edit:${postId}`, { action: "EDIT_POST", postId, body: String(form.get("body") ?? ""), mentionRefs: form.getAll("mention").map(String) });
  }

  // Server-side topic filter and paging: each load takes a ticket so an older answer never replaces a newer one.
  const feedTicket = useRef(0);
  async function loadFeed(nextTopic: CommunityTopic | null, cursor?: string) {
    const ticket = ++feedTicket.current;
    setLoadingFeed(true);
    setError("");
    setFeedFailed(false);
    try {
      const params = new URLSearchParams();
      if (cursor) params.set("cursor", cursor);
      if (nextTopic) params.set("topic", nextTopic.toLowerCase());
      const response = await fetch(`${endpoint}?${params}`, { cache: "no-store" });
      const result = await response.json() as { message?: string; posts?: AttendeeCommunityPost[]; nextPostCursor?: string | null };
      if (!response.ok) throw new Error(result.message ?? "Unable to load conversations.");
      if (ticket !== feedTicket.current) return;
      const loaded = result.posts ?? [];
      setPosts((current) => cursor ? [...current, ...loaded.filter((post) => !current.some((item) => item.id === post.id))] : loaded);
      setNextPostCursor(result.nextPostCursor ?? null);
    } catch (caught) {
      if (ticket !== feedTicket.current) return;
      setError(caught instanceof Error ? caught.message : "Unable to load conversations.");
      // Another topic's posts and cursor must not stay under this one.
      if (!cursor) {
        setPosts([]);
        setNextPostCursor(null);
        setFeedFailed(true);
      }
    } finally {
      if (ticket === feedTicket.current) setLoadingFeed(false);
    }
  }

  function showTopic(next: CommunityTopic | null) {
    setTopic(next);
    if (next) setComposeTopic(next);
    void loadFeed(next);
  }

  function chooseTopic(next: CommunityTopic | null) {
    if (next === topic) return;
    const url = new URL(window.location.href);
    if (next) url.searchParams.set("topic", next.toLowerCase());
    else url.searchParams.delete("topic");
    window.history.pushState(null, "", url);
    showTopic(next);
  }

  // Back and Forward move between topics.
  const onPopState = useRef<() => void>(() => {});
  useEffect(() => {
    onPopState.current = () => {
      const next = parseCommunityTopic(new URL(window.location.href).searchParams.get("topic"));
      if (next !== topic) showTopic(next);
    };
  });
  useEffect(() => {
    if (preview) return;
    const listen = () => onPopState.current();
    window.addEventListener("popstate", listen);
    return () => window.removeEventListener("popstate", listen);
  }, [preview]);

  // Search as you type (#1431): a short pause after the last keystroke; Enter or Search goes at once.
  const searchTicket = useSearchTicket();
  const searchSoon = useDebouncedCallback(() => void runSearch(searchQuery));

  async function runSearch(text: string) {
    const query = text.trim();
    const ticket = searchTicket.next();
    if (query === "") {
      setError("");
      setSearchResults(null);
      setSearching(false);
      return;
    }
    setSearching(true);
    setError("");
    try {
      const response = await fetch(`${endpoint}?q=${encodeURIComponent(query)}`, { cache: "no-store" });
      const result = await response.json() as { message?: string; results?: CommunitySearchResult[] };
      if (!response.ok) throw new Error(result.message ?? "The community search failed.");
      if (searchTicket.isCurrent(ticket)) setSearchResults(result.results ?? []);
    } catch (caught) {
      if (searchTicket.isCurrent(ticket)) setError(caught instanceof Error ? caught.message : "The community search failed.");
    } finally {
      if (searchTicket.isCurrent(ticket)) setSearching(false);
    }
  }

  function submitSearch(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    searchSoon.cancel();
    void runSearch(searchQuery);
  }

  function clearSearch() {
    searchSoon.cancel();
    searchTicket.invalidate();
    setSearchQuery("");
    setSearchResults(null);
    setSearching(false);
  }

  function clearFilters() {
    clearSearch();
    chooseTopic(null);
  }

  function renderPost(post: AttendeeCommunityPost, parent?: AttendeeCommunityPost) {
    const visible = post.status === "PUBLISHED" && !post.authorDeleted;
    const parentVisible = !parent || (parent.status === "PUBLISHED" && !parent.authorDeleted);
    const kind = parent ? "reply" : "post";
    const photo = post.photo;
    // A photo post that is still waiting or hidden is only its uploader's: no Amen or replies yet.
    const open = !photo || photo.state === "SHARED";
    const photoUrl = (size: "thumb" | "full") => photo
      ? `/api/attendee/events/${encodeURIComponent(community.eventId)}/photos/${encodeURIComponent(photo.id)}/file?size=${size}`
      : "";
    return (
      <article className={parent ? styles.reply : `${styles.card} ${styles.post}`} id={`post-${post.id}`} key={`${post.id}:${feedVersion}`}>
        <header className={styles.postHeader}>
          <Avatar name={post.authorName} photo={post.authorPhoto} small={Boolean(parent)} />
          <div className={styles.postWho}>
            <strong translate="no">{post.authorName}</strong>
            <time dateTime={post.createdAt}>{dateTime(post.createdAt)}</time>
            <CommunityBadges badges={post.authorBadges} />
          </div>
          <div className={styles.tags}>
            {post.pinned && <span className={`${styles.tag} ${styles.tagPinned}`}><Pin size={14} aria-hidden="true" /> Pinned</span>}
            {post.isOwn && <span className={styles.tag}>You</span>}
            {!parent && <span className={`${styles.tag} ${styles.tagTopic}`}>{communityTopicLabels[post.topic]}</span>}
          </div>
        </header>
        {photo && !open && <p className={styles.waiting}>{photo.state === "WAITING" ? "Waiting for approval" : eventPhotoStateLabels[photo.state]}</p>}
        {post.body && <p className={visible ? styles.body : `${styles.body} ${styles.tombstone}`}><MentionText body={post.body} names={post.mentions} /></p>}
        {post.poll && (
          <CommunityPoll
            onVote={preview || readOnly ? undefined : (optionId) => void vote(post, optionId)}
            pending={votePending.has(post.id)}
            poll={post.poll}
            question={post.body}
          />
        )}
        {photo && (preview ? (
          <p className={styles.note}>This post has a photo. It is not shown in the preview.</p>
        ) : (
          <a className={styles.photo} href={photoUrl("full")} rel="noopener noreferrer" target="_blank">
            {/* Private, authorized files: the image optimizer must not copy them. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img alt={post.body || `Event photo shared by ${post.authorName}`} loading="lazy" src={photoUrl("full")} />
          </a>
        ))}
        {post.editedAt && !post.authorDeleted && <p className={styles.note}>{`Edited ${dateTime(post.editedAt)}`}</p>}
        {visible && (preview ? (
          <p className={styles.note}>{`${post.amenCount} Amen`}</p>
        ) : (
          <div className={styles.actions}>
            {readOnly && open && post.amenCount > 0 && <span className={styles.note}>{`${post.amenCount} Amen`}</span>}
            {parentVisible && open && !readOnly && (
              <button
                aria-pressed={post.hasAmen}
                className={`secondary-button ${styles.pill} ${post.hasAmen ? styles.pillOn : ""}`}
                aria-disabled={amenPending.has(post.id)}
                onClick={() => void toggleAmen(post)}
                type="button"
              >
                <Heart size={16} aria-hidden="true" /> Amen <span className={styles.count}>{post.amenCount}</span>
              </button>
            )}
            {!parent && open && !readOnly && community.settings.allowReplies && (
              <details className={styles.disclosure}>
                <summary className={styles.pill}><MessageCircle size={16} aria-hidden="true" /> Reply</summary>
                <form className={styles.form} onSubmit={(event) => submitPost(event, post.id)}>
                  <MentionTextarea
                    aria-label={`Reply to ${post.authorName}`}
                    endpoint={endpoint}
                    maxLength={1500}
                    name="body"
                    onPickedChange={(picked) => savePicks(post.id, picked)}
                    onValueChange={(value) => saveDraft(post.id, value)}
                    picked={picks[draftKey(post.id)] ?? []}
                    required
                    rows={3}
                    value={drafts[draftKey(post.id)] ?? ""}
                  />
                  <p className={styles.note}>Draft saved on this device.</p>
                  <button className={`primary-button ${styles.primary}`} disabled={busy} type="submit">{working === `create:${post.id}` ? "Posting…" : "Post reply"}</button>
                </form>
              </details>
            )}
            {post.isOwn && photo && (
              <button className={`secondary-button ${styles.pill}`} disabled={busy} onClick={() => void deletePhotoPost(post, photo.id)} type="button">
                <Trash2 size={16} aria-hidden="true" /> {working === `delete:${post.id}` ? "Deleting…" : "Delete photo and post"}
              </button>
            )}
            {post.isOwn && !photo && (
              <>
                {!readOnly && post.poll && <span className={styles.note}>A poll cannot be edited.</span>}
                {!readOnly && !post.poll && (
                  <details className={styles.disclosure}>
                    <summary className={styles.pill}><Pencil size={16} aria-hidden="true" /> Edit</summary>
                    <form className={styles.form} onSubmit={(event) => submitEdit(event, post.id)}>
                      <EditFields body={post.body} endpoint={endpoint} label={`Edit your ${kind}`} />
                      <button className={`primary-button ${styles.primary}`} disabled={busy} type="submit">{working === `edit:${post.id}` ? "Saving…" : "Save changes"}</button>
                    </form>
                  </details>
                )}
                <button className={`secondary-button ${styles.pill}`} disabled={busy} onClick={() => void deleteOwn(post.id, kind, Boolean(post.poll))} type="button">
                  <Trash2 size={16} aria-hidden="true" /> {working === `delete:${post.id}` ? "Deleting…" : "Delete"}
                </button>
              </>
            )}
            {!post.isOwn && !post.isReported && (
              <details className={`${styles.disclosure} ${styles.report}`}>
                <summary className={styles.pill}><Flag size={16} aria-hidden="true" /> {parent ? "Report reply" : "Report"}</summary>
                <form className={styles.form} onSubmit={(event) => submitReport(event, post.id)}>
                  <select aria-label="Report reason" defaultValue="CONDUCT" name="reason">
                    <option value="CONDUCT">Conduct concern</option>
                    <option value="HARASSMENT">Harassment</option>
                    <option value="PRIVACY">Privacy concern</option>
                    <option value="SPAM">Spam or unrelated</option>
                    <option value="OTHER">Other</option>
                  </select>
                  <textarea aria-label="Report detail" maxLength={500} name="detail" placeholder="Optional detail for the event team" rows={2} />
                  <button className={`primary-button ${styles.primary}`} disabled={busy} type="submit">{working === `report:${post.id}` ? "Sending…" : "Send private report"}</button>
                </form>
              </details>
            )}
            {!post.isOwn && photo && open && (
              <EventPhotoTakedownRequest
                busy={busy}
                className={styles.disclosure}
                formClassName={styles.form}
                summaryClassName={styles.pill}
                draft={takedownDrafts[post.id]}
                onChange={(draft) => changeTakedownDraft(post.id, draft)}
                onSubmit={(request) => askToRemovePhoto(post, photo.id, request)}
              />
            )}
            {post.isReported && <span className={styles.note}><Flag size={14} aria-hidden="true" /> Report sent privately</span>}
          </div>
        ))}
        {!parent && post.replies.length > 0 && (
          <div className={styles.replies}>{post.replies.map((reply) => renderPost(reply, post))}</div>
        )}
      </article>
    );
  }

  const topicChoices: Array<CommunityTopic | null> = [null, ...communityTopics];
  const topicLabel = (value: CommunityTopic | null) => value ? communityTopicLabels[value] : "All topics";

  return (
    <div className={readable ? styles.layout : `${styles.layout} ${styles.layoutNoTopics}`}>
      {confirmDialog}
      {readable && (
        <nav aria-label="Topics" className={styles.topics}>
          <h2 className={styles.sideHeading}>Topics</h2>
          <ul>
            {topicChoices.map((value) => (
              <li key={value ?? "ALL"}>
                {previewPath ? (
                  <Link
                    aria-current={topic === value ? "true" : undefined}
                    className={topic === value ? `${styles.pill} ${styles.pillOn}` : styles.pill}
                    href={value ? `${previewPath}&topic=${value.toLowerCase()}` : previewPath}
                    scroll={false}
                  >
                    {topicLabel(value)}
                  </Link>
                ) : (
                  <button
                    aria-pressed={topic === value}
                    className={`secondary-button ${styles.pill} ${topic === value ? styles.pillOn : ""}`}
                    onClick={() => chooseTopic(value)}
                    type="button"
                  >
                    {topicLabel(value)}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </nav>
      )}

      <div className={styles.feed}>
        {lead && <div className={styles.lead}>{lead}</div>}
        {error && <p className="inline-notice error" role="alert">{error}</p>}
        {notice && <p className="inline-notice success" role="status">{notice}</p>}

        {readOnly && readable && (
          <section className={`${styles.card} ${styles.state}`}>
            <Lock size={28} aria-hidden="true" />
            <h2>This community is read-only</h2>
            <p>{`It closed on ${closedOn}. ${preview ? "Attendees" : "You"} can read it until ${formatInConferenceTime(community.deletesAt, { dateStyle: "long" })}, when its posts are deleted. No new posts, replies or Amen.${preview ? "" : " You can still report a post or remove your own."}`}</p>
            {community.photosOn && openedAt < photosGoAt && (
              <p>{`${community.settings.retentionDays > EVENT_PHOTO_RETENTION_DAYS ? `Photo posts are removed sooner, ${EVENT_PHOTO_RETENTION_DAYS} days after the event. ` : ""}Photos shared before it closed may still appear once staff approve them.`}</p>
            )}
          </section>
        )}

        {community.expired || (community.closed && !community.participation.conductAccepted) ? (
          <section className={`${styles.card} ${styles.state}`}>
            <Lock size={28} aria-hidden="true" />
            <h2>This community has closed</h2>
            <p>{community.expired
              ? `It closed on ${closedOn}. Thank you for being part of it. Your event page still has the official updates.`
              : `It closed on ${closedOn}. It can be read only by people who had accepted the latest community agreement by then. Your event page still has the official updates.`}</p>
          </section>
        ) : !community.settings.isEnabled ? (
          <section className={`${styles.card} ${styles.state}`}>
            <MessageCircle size={28} aria-hidden="true" />
            <h2>The community is not open yet</h2>
            <p>The event team has not opened attendee discussion. Official updates are on this page and your event page.</p>
          </section>
        ) : !community.participation.conductAccepted ? (
          <section className={`${styles.card} ${styles.state}`}>
            <ShieldCheck size={28} aria-hidden="true" />
            <h2>Community conduct agreement</h2>
            <p className={styles.conduct}>{community.settings.conductText}</p>
            <button className={`primary-button ${styles.primary}`} disabled={busy} onClick={() => void action("accept", { action: "ACCEPT_CONDUCT" })} type="button">
              <CheckCircle2 size={16} aria-hidden="true" /> {working === "accept" ? "Joining…" : "Accept and join"}
            </button>
          </section>
        ) : (
          <>
            {!preview && (
              <form className={styles.search} onSubmit={submitSearch}>
                <label htmlFor="community-search">Search attendee posts</label>
                <div>
                  <input
                    id="community-search"
                    maxLength={80}
                    onChange={(event) => {
                      setSearchQuery(event.target.value);
                      if (event.target.value.trim() === "") {
                        searchSoon.cancel();
                        void runSearch("");
                      } else searchSoon.schedule();
                    }}
                    placeholder="Search questions, rides, or updates"
                    type="search"
                    value={searchQuery}
                  />
                  <button className={`secondary-button ${styles.pill}`} type="submit">{searching ? "Searching…" : "Search"}</button>
                  {(searchResults || topic) && <button className={`secondary-button ${styles.pill}`} onClick={clearFilters} type="button">Clear filters</button>}
                </div>
                <p className={styles.note}>Searches visible posts and replies in every topic of this event.</p>
              </form>
            )}

            {searchResults && (
              <section aria-live="polite" className={styles.results}>
                <h2 className={styles.sideHeading}>{searchResults.length} {searchResults.length === 1 ? "matching post" : "matching posts"}</h2>
                {searchResults.length === 0 ? <p className={styles.empty}>No visible posts match that search. Try fewer words.</p> : searchResults.map((result) => (
                  <article className={`${styles.card} ${styles.post}`} key={result.id}>
                    <header className={styles.postHeader}>
                      <Avatar name={result.authorName} photo={result.authorPhoto} small />
                      <div className={styles.postWho}><strong translate="no">{result.authorName}</strong><time dateTime={result.createdAt}>{dateTime(result.createdAt)}</time><CommunityBadges badges={result.authorBadges} /></div>
                      <div className={styles.tags}>
                        {result.isOwn && <span className={styles.tag}>You</span>}
                        {result.parentId && <span className={styles.tag}>Reply</span>}
                        <span className={`${styles.tag} ${styles.tagTopic}`}>{communityTopicLabels[result.topic]}</span>
                      </div>
                    </header>
                    <p className={styles.body}><MentionText body={result.body} names={result.mentions} /></p>
                  </article>
                ))}
              </section>
            )}

            {!preview && !readOnly && community.settings.allowNewPosts && (
              <form className={`${styles.card} ${styles.form} ${styles.compose}`} onSubmit={submitPost}>
                <label htmlFor="community-post-body">Start a conversation</label>
                <MentionTextarea
                  endpoint={endpoint}
                  id="community-post-body"
                  maxLength={1500}
                  name="body"
                  onPickedChange={(picked) => savePicks(undefined, picked)}
                  onValueChange={(value) => saveDraft(undefined, value)}
                  picked={picks[draftKey()] ?? []}
                  placeholder={pollOptions ? "Ask your question." : "Share a helpful update, question, encouragement, or event moment. Type @ to mention someone."}
                  required
                  rows={3}
                  value={drafts[draftKey()] ?? ""}
                />
                <button aria-expanded={pollOptions !== null} className={`secondary-button ${styles.pill} ${styles.pollToggle}`} onClick={() => savePoll(pollOptions ? null : ["", ""])} type="button">
                  <BarChart3 size={16} aria-hidden="true" /> {pollOptions ? "Remove poll" : "Add a poll"}
                </button>
                {pollOptions && <CommunityPollFields onChange={savePoll} options={pollOptions} />}
                <fieldset className={styles.composeTopics}>
                  <legend>Topic</legend>
                  {communityTopics.map((value) => (
                    <label className={composeTopic === value ? `${styles.pill} ${styles.pillOn}` : styles.pill} key={value}>
                      <input checked={composeTopic === value} name="topic" onChange={() => setComposeTopic(value)} type="radio" value={value} />
                      {communityTopicLabels[value]}
                    </label>
                  ))}
                </fieldset>
                <div className={styles.composeSend}>
                  <p className={styles.note}>Drafts stay on this device until sent.</p>
                  <button className={`primary-button ${styles.primary}`} disabled={busy} type="submit"><Send size={16} aria-hidden="true" /> {working === "create:new-post" ? "Posting…" : "Post"}</button>
                </div>
              </form>
            )}

            {!preview && !readOnly && photos?.canUpload && community.settings.allowNewPosts && (
              <CommunitySharePhoto eventId={photos.eventId} onDirtyChange={changePhotoDirty} onShared={() => void loadFeed(topic)} />
            )}

            {/* A strip of its own, so the paged, pinned-first order of the posts stays as it is. */}
            {!preview && photos && !topic && !searchResults && <CommunityRecentPhotos photos={photos} />}

            <section aria-busy={loadingFeed} aria-label={`${topicLabel(topic)} conversations`} className={styles.posts}>
              {posts.map((post) => renderPost(post))}
              {feedFailed && !loadingFeed && (
                <div className={`${styles.card} ${styles.empty}`}>
                  <p>These conversations did not load.</p>
                  <button className={`secondary-button ${styles.pill}`} onClick={() => void loadFeed(topic)} type="button">Try again</button>
                </div>
              )}
              {posts.length === 0 && !loadingFeed && !feedFailed && (
                <p className={`${styles.card} ${styles.empty}`}>
                  {topic ? `No ${communityTopicLabels[topic]} conversations yet.` : "No conversations yet."}
                  {readOnly ? "" : !preview && community.settings.allowNewPosts ? " Start one above." : " Check back soon."}
                </p>
              )}
            </section>
            {nextPostCursor && (preview ? (
              <p className={styles.note}>The preview shows the newest conversations. Moderation lists them all.</p>
            ) : (
              <button className={`secondary-button ${styles.pill}`} disabled={loadingFeed} onClick={() => void loadFeed(topic, nextPostCursor)} type="button">
                {loadingFeed ? "Loading…" : "Load earlier conversations"}
              </button>
            ))}
          </>
        )}
      </div>

      <aside className={styles.side}>
        {readable && !preview && (
          <section className={`${styles.card} ${styles.sideCard}`}>
            <h2 className={styles.sideHeading}><Bell size={16} aria-hidden="true" /> Notifications</h2>
            {!readOnly && <label className={styles.form}>
              <span className={styles.note}>In-app notifications</span>
              <select
                disabled={busy}
                onChange={(event) => void action("preference", { action: "UPDATE_NOTIFICATIONS", preference: event.target.value })}
                value={community.participation.notificationPreference}
              >
                <option value="NONE">None</option>
                <option value="REPLIES">Replies and mentions</option>
                <option value="ALL">All new activity</option>
              </select>
            </label>}
            {unread.length > 0 ? (
              <>
                <details className={styles.disclosure}>
                  <summary className={styles.pill}>{`${unread.length} new ${unread.length === 1 ? "notification" : "notifications"}`}</summary>
                  <ul className={styles.notifications}>
                    {unread.map((notification) => (
                      <li key={notification.id}>
                        <a href={`#post-${notification.postId}`}>
                          <strong translate="no">{notification.actorName}</strong>
                          {notification.kind === "REPLY" ? " replied" : notification.kind === "MENTION" ? " mentioned you" : " posted"} · {notification.excerpt}
                        </a>
                      </li>
                    ))}
                  </ul>
                </details>
                <button className={`secondary-button ${styles.pill}`} disabled={busy} onClick={() => void action("read", { action: "MARK_NOTIFICATIONS_READ" })} type="button">
                  {working === "read" ? "Saving…" : `Mark ${unread.length} read`}
                </button>
              </>
            ) : <p className={styles.note}>No unread activity.</p>}
          </section>
        )}
        {side}
      </aside>
    </div>
  );
}

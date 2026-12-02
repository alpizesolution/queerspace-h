import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ArrowUp, Info, CheckCircle2, MessageCircle, Plus, SatelliteDish, Trash2, X } from 'lucide-react';
import { MemberAvatar, MemberName } from './ProfileNav.tsx';
import { StardustButton } from './StardustButton.tsx';
import { useStardust } from '../hooks/useStardust.ts';
import { RESTRICTED_MESSAGE } from '../services/suspensionService.ts';
import { ConfirmDialog, Sheet } from './Sheet.tsx';
import { FloatingAddButton } from './FloatingAddButton.tsx';
import { CommunityPost, CommunityReply, UserPreferences } from '../types.ts';
import { formatChatTime, sanitizeMessageText } from '../utils/matching-logic.ts';
import {
  adminDeleteCommunityPost,
  adminDeleteCommunityReply,
  COMMUNITY_REPLY_MAX_LENGTH,
  createCommunityPost,
  deleteCommunityPost,
  fetchIsCommunityAdmin,
  isCommunityAvailable,
  replyToCommunityPost,
  subscribeToCommunity,
  subscribeToCommunityPost,
  subscribeToReplies,
} from '../services/communityService.ts';
import { whileActive } from '../utils/whileActive.ts';
import { LookingForView } from './LookingForView.tsx';
import { ConnectionRequestSheet } from './ConnectionRequestSheet.tsx';
import { setCommunityRequestsPaused } from '../services/connectionRequestsService.ts';
import { communitySubject, type RequestSubject } from '../utils/connectionRequests.ts';
import { ExpandableText } from './ExpandableText.tsx';
import { PostTypeChooser } from './PostTypeChooser.tsx';
import { FeedTypeBadge } from './FeedTypeBadge.tsx';
import { communityToLookingFor, LOOKING_FOR_SUGGESTION, POST_KINDS, suggestsLookingFor, type PostKind } from '../utils/postIntent.ts';
import { COMPOSER_CATEGORIES, CATEGORY_EMOJI, CATEGORY_LABELS, FILTER_CATEGORIES, matchesCategory } from '../utils/communityCategories.ts';
import { ChipScroller } from './ChipScroller.tsx';
import { CosmosGuidelines } from './CosmosGuidelines.tsx';
import { postVisibleTo, type PostLoad } from '../utils/communityPostLink.ts';
import { formatRelativeTime } from '../utils/relativeTime.ts';
import type { NsfwPreference } from '../utils/nsfwPreference.ts';

/** What the confirmation dialog is about to remove. */
type PendingDelete =
  | { kind: 'post'; postId: string; admin: boolean }
  | { kind: 'reply'; postId: string; replyId: string };

interface CommunityFeedViewProps {
  userPrefs: UserPreferences;
  blockedPartnerIds?: string[];
  nsfwPreference?: NsfwPreference;
  onOpenSettings?: () => void;
  onBlockMember?: (memberId: string) => void;
  onViewRequests?: () => void;
  /** Show this one post (opened from a member's profile or a link) instead of the feed. */
  focusPostId?: string | null;
  onCloseFocus?: () => void;
}

/** Live replies for one expanded post, plus the reply box. */
const Replies: React.FC<{
  post: CommunityPost;
  userPrefs: UserPreferences;
  isAdmin: boolean;
  onDeleteReply: (replyId: string) => void;
}> = ({ post, userPrefs, isAdmin, onDeleteReply }) => {
  const [replies, setReplies] = useState<CommunityReply[] | null>(null);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => whileActive(() => subscribeToReplies(post.id, setReplies, () => setReplies([]))), [post.id]);

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    const sanitized = sanitizeMessageText(text.trim());
    if (!text.trim()) return;
    if (sanitized.isBlocked) {
      setError("This goes against our guidelines, so it can't be posted.");
      return;
    }
    setSending(true);
    const result = await replyToCommunityPost(userPrefs, post.id, sanitized.cleanText);
    setSending(false);
    if (result === 'ok') {
      setText('');
      setError(null);
    } else {
      setError(result === 'restricted' ? RESTRICTED_MESSAGE : result === 'too-fast' ? 'Slow down a little, then try again.' : "Couldn't send. Check your connection.");
    }
  };

  return (
    <div className="mt-3 pt-3 border-t border-line space-y-3 anim-fade">
      {replies === null ? (
        <div className="h-10 rounded-xl bg-raised animate-pulse" aria-hidden="true" />
      ) : (
        replies.map((reply) => (
          <div key={reply.id} className="flex gap-2.5 text-[length:calc(14px_*_var(--fs,1))]">
            <MemberAvatar memberId={reply.authorId} avatar={reply.authorAvatar} seed={reply.authorId || reply.author} name={reply.author} className="w-7 h-7 mt-0.5" />
            <div className="min-w-0 flex-1">
              <p className="text-[length:calc(12px_*_var(--fs,1))] text-subtle">
                <MemberName memberId={reply.authorId} name={reply.author} className="font-semibold text-fg" /> {reply.authorPronouns} ·{' '}
                {formatChatTime(reply.timestamp)}
              </p>
              <p className="text-muted leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] mt-0.5">{reply.content}</p>
            </div>
            {isAdmin && (
              <button
                onClick={() => onDeleteReply(reply.id)}
                className="icon-btn w-8 h-8 -mr-1.5 -mt-1 text-subtle"
                aria-label={`Delete reply by ${reply.author} (moderator)`}
                title="Delete reply (moderator)"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
          </div>
        ))
      )}

      <form onSubmit={send} className="flex items-center gap-2">
        <input
          type="text"
          value={text}
          maxLength={COMMUNITY_REPLY_MAX_LENGTH}
          onChange={(e) => {
            setText(e.target.value);
            setError(null);
          }}
          placeholder="Write a reply"
          aria-label={`Reply to ${post.title}`}
          enterKeyHint="send"
          className="flex-1 min-w-0 h-10 px-4 rounded-full bg-ink border border-line text-base sm:text-sm text-fg placeholder:text-subtle focus:outline-none focus:border-berry"
        />
        <button
          type="submit"
          onMouseDown={(e) => e.preventDefault()}
          disabled={!text.trim() || sending}
          className="w-10 h-10 shrink-0 rounded-full bg-berry text-ink flex items-center justify-center disabled:bg-raised disabled:text-subtle cursor-pointer disabled:cursor-not-allowed"
          aria-label="Send reply"
        >
          <ArrowUp className="w-[18px] h-[18px]" strokeWidth={2.5} />
        </button>
      </form>
      {error && (
        <p className="text-[length:calc(12px_*_var(--fs,1))] text-danger" role="alert">
          {error}
        </p>
      )}
    </div>
  );
};

export const CommunityFeedView: React.FC<CommunityFeedViewProps> = ({
  userPrefs,
  blockedPartnerIds = [],
  nsfwPreference = 'hide',
  onOpenSettings,
  onBlockMember,
  onViewRequests,
  focusPostId = null,
  onCloseFocus,
}) => {
  const [section, setSection] = useState<'all' | 'lookingFor' | 'community'>('all');
  // In the All tab, "New post" first asks which kind.
  const [choosingKind, setChoosingKind] = useState(false);
  const [showGuidelines, setShowGuidelines] = useState(false);
  const [posts, setPosts] = useState<CommunityPost[]>([]);
  const [loading, setLoading] = useState(true);
  const [feedError, setFeedError] = useState(false);
  const [uid, setUid] = useState<string | null>(null);

  const [activeCategory, setActiveCategory] = useState<string>('all');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newContent, setNewContent] = useState('');
  const [newCategory, setNewCategory] = useState<CommunityPost['category']>('talk');
  const [newTag, setNewTag] = useState('');
  const [tagsList, setTagsList] = useState<string[]>(['Sapphic']);
  const [posting, setPosting] = useState(false);
  const [postError, setPostError] = useState<string | null>(null);
  // Words carried over when a member switches from this composer to Looking For, and a dismissed suggestion.
  // The header's New post button opens whichever composer belongs to the tab you are on (All asks first); Looking For owns its own composer.
  const [lookingForCompose, setLookingForCompose] = useState(0);
  const [lookingForStart, setLookingForStart] = useState<{ title: string; intro: string } | null>(null);
  const [hintDismissed, setHintDismissed] = useState(false);
  const [expandedReplies, setExpandedReplies] = useState<Record<string, boolean>>({});
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [toast, setToast] = useState<{ text: string; ok: boolean } | null>(null);
  // Connection requests about a regular post, the same flow as on the Looking For board: who is being asked, and which
  // of the member's own posts is having its requests paused or resumed right now.
  const [requestSubject, setRequestSubject] = useState<RequestSubject | null>(null);
  const [pausingId, setPausingId] = useState<string | null>(null);
  const toggleRequestsPaused = async (post: CommunityPost) => {
    if (pausingId) return;
    setPausingId(post.id);
    const result = await setCommunityRequestsPaused(post.id, !post.requestsPaused);
    setPausingId(null);
    // The post itself updates through its live listener; this only says what happened.
    setToast(result.ok
      ? { text: result.paused ? 'Requests paused on this post. Ones already sent can still be answered.' : 'This post is taking requests again.', ok: true }
      : { text: result.message, ok: false });
  };

  const available = isCommunityAvailable();

  // One post opened from elsewhere: the original document, live, shown with the same card as in the feed.
  const [focus, setFocus] = useState<PostLoad<CommunityPost> | null>(null);
  const [focusTry, setFocusTry] = useState(0);
  const focusMode = focusPostId !== null;
  useEffect(() => {
    setFocus(null);
    if (!focusPostId || !available) return;
    setSection('community');
    return subscribeToCommunityPost(focusPostId, setFocus);
  }, [focusPostId, focusTry, available]);
  const focusedPost = focus?.status === 'ready' && postVisibleTo(focus.post, blockedPartnerIds) ? focus.post : null;

  useEffect(() => {
    if (!available) return;
    return whileActive(() =>
      subscribeToCommunity(
        (next, me) => {
          setPosts(next);
          setUid(me);
          setLoading(false);
          setFeedError(false);
        },
        () => {
          setLoading(false);
          setFeedError(true);
        }
      )
    );
  }, [available]);

  useEffect(() => {
    if (!available) return;
    let cancelled = false;
    fetchIsCommunityAdmin().then((admin) => {
      if (!cancelled) setIsAdmin(admin);
    });
    return () => {
      cancelled = true;
    };
  }, [available]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  const confirmDelete = async () => {
    if (!pendingDelete || deleting) return;
    setDeleting(true);
    let ok: boolean;
    if (pendingDelete.kind === 'reply') ok = await adminDeleteCommunityReply(pendingDelete.postId, pendingDelete.replyId);
    else if (pendingDelete.admin) ok = await adminDeleteCommunityPost(pendingDelete.postId);
    else ok = await deleteCommunityPost(pendingDelete.postId);
    setDeleting(false);
    setToast(
      ok
        ? { text: pendingDelete.kind === 'reply' ? 'Reply deleted.' : 'Post deleted.', ok: true }
        : { text: "Couldn't delete that. Nothing was removed, please try again.", ok: false }
    );
    setPendingDelete(null);
  };

  const stardust = useStardust('community', useMemo(() => posts.map((p) => p.id), [posts]));

  const handleStardust = async (post: CommunityPost) => {
    await stardust.toggle(post.id, post.stardustCount);
  };

  useEffect(() => {
    if (!stardust.error) return;
    setToast({ text: stardust.error, ok: false });
    stardust.clearError();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stardust.error]);

  const handleAddTag = (e: React.SyntheticEvent) => {
    e.preventDefault();
    if (!newTag.trim() || tagsList.length >= 4) return;
    if (!tagsList.includes(newTag.trim())) {
      setTagsList([...tagsList, newTag.trim()]);
    }
    setNewTag('');
  };

  const handleRemoveTag = (tagToRemove: string) => {
    setTagsList(tagsList.filter((t) => t !== tagToRemove));
  };

  const handleCreatePost = async (e: React.FormEvent) => {
    e.preventDefault();
    const titleSanitized = sanitizeMessageText(newTitle.trim());
    const contentSanitized = sanitizeMessageText(newContent.trim());

    if (titleSanitized.isBlocked || contentSanitized.isBlocked) {
      setPostError("This goes against our guidelines, so it can't be posted.");
      return;
    }

    setPosting(true);
    const result = await createCommunityPost(userPrefs, {
      title: titleSanitized.cleanText,
      content: contentSanitized.cleanText,
      category: newCategory,
      tags: tagsList,
    });
    setPosting(false);
    if (result !== 'ok') {
      setPostError(
        result === 'restricted'
          ? RESTRICTED_MESSAGE
          : result === 'too-fast'
          ? 'You can post every 30 seconds. Take a breath and try again.'
          : "Couldn't post. Check your connection and try again."
      );
      return;
    }
    setNewTitle('');
    setNewContent('');
    setTagsList(['Sapphic']);
    setPostError(null);
    setShowCreateModal(false);
  };

  const filteredPosts =
    activeCategory === 'all'
      ? posts
      : posts.filter((p) => matchesCategory(p.category, activeCategory));

  const openComposer = () => { setHintDismissed(false); setShowCreateModal(true); };
  // All can open either composer, so switching kinds there stays on All.
  const switchToLookingFor = () => {
    setLookingForStart(communityToLookingFor(newTitle, newContent));
    setShowCreateModal(false);
    setSection((current) => (current === 'all' ? current : 'lookingFor'));
  };
  const startPost = (kind: PostKind) => {
    setChoosingKind(false);
    if (kind === 'community') openComposer();
    else setLookingForCompose((n) => n + 1);
  };
  const showLookingForHint = !hintDismissed && suggestsLookingFor(newTitle, newContent);

  const isLoading = focusMode ? focus === null && available : loading;
  const hasError = focusMode ? focus?.status === 'failed' : feedError;
  const listed = focusMode ? (focusedPost ? [focusedPost] : []) : filteredPosts;

  const renderPost = (post: CommunityPost, labelled = false) => {
    const isRepliesExpanded = expandedReplies[post.id] ?? focusMode;
    const replyCount = post.replyCount ?? 0;
    const mine = Boolean(uid) && post.authorId === uid;
    const subject = mine ? null : communitySubject(post);
    return (
      <article key={post.id} className="scroll-mt-[calc(var(--header-h)+0.5rem)] rounded-3xl border border-line bg-gradient-to-b from-raised/60 to-surface p-4 sm:p-5">
        {labelled && <FeedTypeBadge kind="community" />}
        <header className="flex items-center gap-2.5 mb-3">
          <MemberAvatar memberId={post.authorId} avatar={post.authorAvatar} seed={post.authorId || post.author} name={post.author} className="w-9 h-9" />
          <div className="min-w-0 flex-1">
            <p className="text-[length:calc(13px_*_var(--fs,1))] font-semibold text-fg truncate">
              <MemberName memberId={post.authorId} name={post.author} className="inline-block max-w-[75%] truncate align-bottom" /> <span className="font-normal text-subtle">{post.authorPronouns}</span>
            </p>
            <p className="mt-0.5 flex items-center gap-1.5 text-[length:calc(12px_*_var(--fs,1))] text-subtle">
              <span className="inline-flex items-center h-5 px-2 rounded-full bg-plum/30 text-lavender text-[length:calc(11px_*_var(--fs,1))] font-semibold">
                {CATEGORY_EMOJI[post.category] ?? '🌸'} {CATEGORY_LABELS[post.category] ?? post.category}
              </span>
              <span>· {formatRelativeTime(post.timestamp)}</span>
            </p>
          </div>
          {(isAdmin || (uid && post.authorId === uid)) && (
            <button
              onClick={() => setPendingDelete({ kind: 'post', postId: post.id, admin: isAdmin })}
              className="icon-btn w-9 h-9 -mr-2"
              aria-label={isAdmin && post.authorId !== uid ? 'Delete post (moderator)' : 'Delete your post'}
              title={isAdmin && post.authorId !== uid ? 'Delete post (moderator)' : 'Delete your post'}
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
        </header>

        <h2 className="text-[length:calc(15px_*_var(--fs,1))] sm:text-[length:calc(17px_*_var(--fs,1))] font-semibold text-fg leading-snug">{post.title}</h2>
        <ExpandableText
          key={post.id}
          text={post.content}
          className="mt-1 text-[length:calc(14px_*_var(--fs,1))] sm:text-[length:calc(15px_*_var(--fs,1))] text-muted leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]"
        />

        {post.tags.length > 0 && (
          <div className="flex flex-wrap gap-1.5 mt-3">
            {post.tags.map((tag) => (
              <span key={tag} className="h-6 px-2.5 inline-flex items-center rounded-full bg-lavender/10 text-lavender text-[length:calc(12px_*_var(--fs,1))]">
                #{tag}
              </span>
            ))}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-1 mt-3 -ml-2 text-[length:calc(13px_*_var(--fs,1))] text-muted">
          <StardustButton
            variant="compact"
            count={stardust.countFor(post.id, post.stardustCount)}
            given={Boolean(stardust.given[post.id])}
            pending={Boolean(stardust.pending[post.id])}
            own={Boolean(uid) && post.authorId === uid}
            onToggle={() => void handleStardust(post)}
          />
          <button
            onClick={() => setExpandedReplies({ ...expandedReplies, [post.id]: !isRepliesExpanded })}
            aria-expanded={!!isRepliesExpanded}
            aria-label={`${replyCount} replies`}
            className={`inline-flex items-center gap-1.5 h-9 px-2.5 rounded-full hover:bg-raised hover:text-fg transition-colors cursor-pointer ${
              isRepliesExpanded ? 'text-fg' : ''
            }`}
          >
            <MessageCircle className="w-[18px] h-[18px]" />
            {replyCount}
          </button>
          {/* Connection requests, as on the Looking For board: the author pauses or resumes them, everyone else can ask. */}
          <span className="ml-auto inline-flex items-center">
          {mine ? (
            <button
              type="button"
              onClick={() => void toggleRequestsPaused(post)}
              disabled={pausingId === post.id}
              aria-pressed={post.requestsPaused === true}
              title={post.requestsPaused ? 'Let members send you connection signals from this post again' : 'Stop new connection signals from this post'}
              className="inline-flex items-center gap-1.5 h-9 px-2.5 rounded-full hover:bg-raised hover:text-fg transition-colors cursor-pointer disabled:opacity-50"
            >
              <SatelliteDish className="w-[18px] h-[18px] shrink-0" aria-hidden="true" />
              {post.requestsPaused ? 'Resume requests' : 'Pause requests'}
            </button>
          ) : subject && (post.requestsPaused
            ? <button type="button" disabled className="btn btn-secondary btn-sm" title="This member is not taking new requests right now">Requests paused</button>
            : (
              <button type="button" onClick={() => setRequestSubject(subject)} aria-label="Send connection signal" title="Send a connection signal to this member" className="btn btn-primary btn-sm !gap-1.5 !px-3">
                <SatelliteDish className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span className="sm:hidden" aria-hidden="true">Signal</span>
                <span className="hidden sm:inline" aria-hidden="true">Send Signal</span>
              </button>
            ))}
          </span>
        </div>

        {isRepliesExpanded && (
          <Replies
            post={post}
            userPrefs={userPrefs}
            isAdmin={isAdmin}
            onDeleteReply={(replyId) => setPendingDelete({ kind: 'reply', postId: post.id, replyId })}
          />
        )}
      </article>
    );
  };

  // The All tab mixes these with the Looking For board, which leaves blocked members out; so do these.
  const mixedFeed = section === 'all' && !focusMode
    ? {
        items: posts
          .filter((post) => postVisibleTo(post, blockedPartnerIds))
          .map((post) => ({ id: `community:${post.id}`, timestamp: post.timestamp, card: renderPost(post, true) })),
        loading: available && loading,
        failed: feedError,
        onNewPost: () => setChoosingKind(true),
      }
    : undefined;

  return (
    <div className="w-full max-w-2xl mx-auto px-4 sm:px-6 pt-3 sm:pt-8 pb-[calc(var(--tabbar-h)+env(safe-area-inset-bottom)+6rem)] desk:pb-16">
      <div className="flex items-center justify-between gap-3 mb-2.5 sm:mb-4">
        <div className="-ml-3 -my-2 flex min-w-0 items-center">
          {/* The guidelines, one tap from every tab. A 44px target that takes no more height than the title. */}
          <button
            type="button"
            onClick={() => setShowGuidelines(true)}
            aria-label="Community Guidelines"
            title="Community Guidelines"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-subtle transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-berry/60 cursor-pointer"
          >
            <Info className="h-[18px] w-[18px]" aria-hidden="true" />
          </button>
          <h1 className="text-[length:calc(23px_*_var(--fs,1))] sm:text-[length:calc(28px_*_var(--fs,1))] leading-tight font-semibold tracking-tight text-fg">COSMOS</h1>
        </div>
        <button
          onClick={section === 'all' ? () => setChoosingKind(true) : section === 'lookingFor' ? () => startPost('lookingFor') : openComposer}
          className="btn btn-primary btn-sm hidden sm:inline-flex"
        >
          <Plus className="w-4 h-4" />
          New post
        </button>
      </div>

      {focusMode && onCloseFocus && (
        <button type="button" onClick={onCloseFocus} className="mb-3 inline-flex h-9 items-center gap-1.5 rounded-full pr-3 text-[length:calc(14px_*_var(--fs,1))] font-semibold text-muted hover:text-fg cursor-pointer">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Back
        </button>
      )}

      {!focusMode && <div role="tablist" aria-label="Cosmos sections" className="grid grid-cols-3 gap-1 rounded-full border border-line bg-surface p-0.5 mb-3">
        {([['all', 'All'], ['lookingFor', 'Looking For'], ['community', 'Community']] as const).map(([id, label]) => (
          <button
            key={id}
            role="tab"
            aria-selected={section === id}
            onClick={() => setSection(id)}
            className={`h-9 rounded-full text-[length:calc(14px_*_var(--fs,1))] font-semibold transition-colors cursor-pointer ${section === id ? 'bg-raised text-fg ring-1 ring-berry/50 shadow-sm shadow-black/30' : 'text-muted hover:text-fg'}`}
          >
            {label}
          </button>
        ))}
      </div>}
      {!focusMode && (
        <p className="-mt-1.5 mb-3 px-1 text-center text-[length:calc(12px_*_var(--fs,1))] leading-snug text-subtle">
          {section === 'all'
            ? 'The latest from Looking For and Community, newest first.'
            : section === 'lookingFor'
              ? 'Find friends, dates, activity partners, or someone to connect with.'
              : 'Share, discuss, recommend, and tell the community about events.'}
        </p>
      )}

      {section !== 'community' && !focusMode ? (
        <LookingForView mixed={mixedFeed} composeRequest={lookingForCompose} startDraft={lookingForStart} onStartDraftUsed={() => setLookingForStart(null)} onSwitchToCommunity={(d) => { setNewTitle(d.title); setNewContent(d.content); setHintDismissed(true); setSection((current) => (current === 'all' ? current : 'community')); setShowCreateModal(true); }} userPrefs={userPrefs} blockedPartnerIds={blockedPartnerIds} nsfwPreference={nsfwPreference} onOpenSettings={onOpenSettings} onBlockMember={onBlockMember} onViewRequests={onViewRequests} />
      ) : (
      <>
      {!focusMode && <ChipScroller items={FILTER_CATEGORIES} active={activeCategory} onSelect={setActiveCategory} label="Categories" bleed className="mb-3" />}

      {!available ? (
        <p className="card p-5 text-sm text-muted">Cosmos isn't available right now. Please try again later.</p>
      ) : isLoading ? (
        <div className="space-y-3" aria-hidden="true">
          {[0, 1, 2].map((i) => (
            <div key={i} className="card h-36 animate-pulse" />
          ))}
        </div>
      ) : hasError ? (
        focusMode
          ? <p className="text-center text-sm text-muted py-12">Couldn't load this post. <button type="button" onClick={() => setFocusTry((n) => n + 1)} className="font-semibold text-berry underline underline-offset-4">Try again</button></p>
          : <p className="text-center text-sm text-muted py-12">Couldn't load posts. Please try again soon.</p>
      ) : listed.length === 0 && focusMode ? (
        <div className="text-center py-16 px-6">
          <p className="text-[length:calc(15px_*_var(--fs,1))] font-medium text-fg">This post is no longer available.</p>
        </div>
      ) : listed.length === 0 ? (
        <div className="text-center py-16 px-6">
          <p className="text-[length:calc(15px_*_var(--fs,1))] font-medium text-fg">Nothing here yet</p>
          <p className="text-[length:calc(13px_*_var(--fs,1))] text-muted mt-1 mb-5">Start the conversation.</p>
          <button onClick={openComposer} className="btn btn-secondary btn-sm">
            Write a post
          </button>
        </div>
      ) : (
        <div className="space-y-3">{listed.map((post) => renderPost(post))}</div>
      )}

      {/* Mobile compose button, kept clear of the tab bar */}
      {!focusMode && <FloatingAddButton onClick={openComposer} label="New post" />}
      </>
      )}

      {showGuidelines && <CosmosGuidelines onClose={() => setShowGuidelines(false)} />}

      {choosingKind && (
        <Sheet title="New post" size="sm" onClose={() => setChoosingKind(false)}>
          <div className="grid gap-2">
            {POST_KINDS.map((kind) => (
              <button
                key={kind.id}
                type="button"
                onClick={() => startPost(kind.id)}
                className="rounded-2xl border border-line bg-surface p-3 text-left transition-colors cursor-pointer hover:border-berry/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-berry/60"
              >
                <span className="block text-[length:calc(14px_*_var(--fs,1))] font-semibold text-fg">{kind.label}</span>
                <span className="mt-0.5 block text-[length:calc(12px_*_var(--fs,1))] leading-snug text-subtle">{kind.description}</span>
              </button>
            ))}
          </div>
        </Sheet>
      )}

      {showCreateModal && (
        <Sheet
          title="New post"
          onClose={() => setShowCreateModal(false)}
          footer={
            <button
              type="submit"
              form="qs-new-post"
              disabled={!newTitle.trim() || !newContent.trim() || posting}
              className="btn btn-primary w-full"
            >
              {posting ? 'Posting…' : 'Post'}
            </button>
          }
        >
          <form id="qs-new-post" onSubmit={handleCreatePost} className="space-y-5 text-fg">
            <PostTypeChooser value="community" onChange={switchToLookingFor} />
            <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Category">
              {COMPOSER_CATEGORIES.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  role="radio"
                  aria-checked={newCategory === cat.id}
                  aria-pressed={newCategory === cat.id}
                  onClick={() => setNewCategory(cat.id as CommunityPost['category'])}
                  className="chip"
                >
                  {cat.label}
                </button>
              ))}
            </div>

            {showLookingForHint && (
              <div role="status" className="rounded-2xl border border-lavender/30 bg-plum/20 p-3 text-[length:calc(13px_*_var(--fs,1))] text-fg">
                <p>{LOOKING_FOR_SUGGESTION}</p>
                <div className="mt-2 flex gap-2">
                  <button type="button" onClick={switchToLookingFor} className="btn btn-secondary btn-sm">Switch to Looking For</button>
                  <button type="button" onClick={() => setHintDismissed(true)} className="btn btn-sm text-muted">Keep it in Community</button>
                </div>
              </div>
            )}
            <input
              type="text"
              required
              maxLength={90}
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="Title"
              aria-label="Title"
              className="input"
            />

            <textarea
              required
              rows={5}
              maxLength={1000}
              value={newContent}
              onChange={(e) => setNewContent(e.target.value)}
              placeholder="What's on your mind?"
              aria-label="Post content"
              className="input"
            />

            <div>
              <div className="flex flex-wrap items-center gap-1.5">
                {tagsList.map((tag) => (
                  <span key={tag} className="inline-flex items-center gap-0.5 h-8 pl-3 pr-1 rounded-full bg-raised border border-line text-[length:calc(13px_*_var(--fs,1))] text-lavender">
                    #{tag}
                    <button
                      type="button"
                      onClick={() => handleRemoveTag(tag)}
                      className="w-6 h-6 rounded-full flex items-center justify-center text-subtle hover:text-fg cursor-pointer"
                      aria-label={`Remove tag ${tag}`}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </span>
                ))}
                {tagsList.length < 4 && (
                  <input
                    type="text"
                    value={newTag}
                    onChange={(e) => setNewTag(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ',') handleAddTag(e);
                    }}
                    onBlur={(e) => newTag.trim() && handleAddTag(e)}
                    placeholder="Add tag"
                    aria-label="Add a tag"
                    maxLength={15}
                    className="h-8 w-28 px-2 bg-transparent text-base sm:text-[length:calc(13px_*_var(--fs,1))] text-fg placeholder:text-subtle focus:outline-none"
                  />
                )}
              </div>
              <p className="text-[length:calc(12px_*_var(--fs,1))] text-subtle mt-1.5">Up to 4 tags.</p>
            </div>
            {postError && (
              <p className="text-[length:calc(13px_*_var(--fs,1))] text-danger" role="alert">
                {postError}
              </p>
            )}
          </form>
        </Sheet>
      )}

      {requestSubject && <ConnectionRequestSheet subject={requestSubject} onClose={() => setRequestSubject(null)} onViewRequests={onViewRequests} />}

      {pendingDelete && (
        <ConfirmDialog
          title={pendingDelete.kind === 'reply' ? 'Delete this reply?' : 'Delete this post?'}
          message={
            pendingDelete.kind === 'reply'
              ? 'This reply will be removed for everyone. This action cannot be undone.'
              : pendingDelete.admin
                ? 'This post and all of its replies will be removed for everyone. This action cannot be undone.'
                : 'This post will be removed for everyone. This action cannot be undone.'
          }
          confirmLabel={deleting ? 'Deleting…' : 'Delete permanently'}
          tone="danger"
          busy={deleting}
          onConfirm={confirmDelete}
          onCancel={() => {
            if (!deleting) setPendingDelete(null);
          }}
        />
      )}

      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed z-[60] left-1/2 -translate-x-1/2 top-[calc(env(safe-area-inset-top)+0.75rem)] w-[calc(100%-2rem)] max-w-sm flex items-start gap-2.5 bg-raised/95 backdrop-blur-xl text-fg px-4 py-3 rounded-2xl shadow-2xl shadow-black/50 border border-line text-sm anim-pop"
        >
          <CheckCircle2 className={`w-[18px] h-[18px] shrink-0 mt-px ${toast.ok ? 'text-berry' : 'text-danger'}`} />
          <span>{toast.text}</span>
        </div>
      )}
    </div>
  );
};


import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (file) => fs.readFileSync(file, 'utf8');
const page = read('src/components/ProfilePage.tsx');
const sections = read('src/components/ProfileSections.tsx');
const service = read('src/services/profileViewService.ts');
const nav = read('src/components/ProfileNav.tsx');
const app = read('src/App.tsx');
const profiles = read('api/_profiles.js');
const signals = read('api/signals.js');
const age = read('api/age.js');

test('the page shows what the server returned, and never reads the profile or private records itself', () => {
  assert.match(service, /\/api\/signals\?view=profile&memberId=/);
  for (const file of [page, sections, service]) {
    assert.doesNotMatch(file, /doc\(db, 'users'|collection\(db, 'users'|private\/settings/, 'no private record is read here');
  }
  // The only birthday in sight is the owner's own, already on their device, used for their own page and nowhere else.
  assert.deepEqual([...page.matchAll(/birthDate/g)].length, 2);
  assert.match(page, /if \(data\.self\) \{\s*setAge\(userPrefs\.showAgeOnProfile && userPrefs\.birthDate \? calculateAge\(userPrefs\.birthDate\) : null\);/);
  assert.doesNotMatch(sections + service, /birthDate/);
  assert.match(page, /fetchMemberProfile\(memberId, force\)/);
});

test('owner-only controls exist only on the owner\'s own page', () => {
  const owner = page.slice(page.indexOf('{isSelf && ('), page.indexOf('<h1'));
  for (const text of ['Edit profile', 'Share profile', 'Profile settings']) assert.ok(owner.includes(text), `${text} is inside the owner block`);
  const outside = page.replace(owner, '');
  for (const text of ['Edit profile', 'Share profile', 'Profile settings']) assert.equal(outside.includes(text), false, `${text} appears nowhere else`);
  assert.match(owner, /\{onOpenProfileSettings && <button/, 'the gear is only offered when the app gives the page a settings destination, and only in the owner block');
  // Settings are not spread over the profile: the visibility summary lives in Profile settings now.
  assert.equal(page.includes('What others can see'), false, 'no settings card on the profile page');
  assert.ok(read('src/components/ProfileSettingsPage.tsx').includes('What others can see'));
  assert.match(page, /const showBar = !isSelf && data !== null && action\.kind !== 'none';/);
  assert.match(page, /\{member && !isSelf && \(\s*<div className="relative"/, 'the Report / Block menu is for visitors only');
});

test('contact only ever goes through the existing request flow, about a live Looking For post', () => {
  assert.match(page, /<ConnectionRequestSheet post=\{requestPost\}/);
  assert.match(page, /Send Signal/);
  assert.doesNotMatch(page + sections + service, /request-create|action: 'create'|send-message|signalsPairs|connection_requests/, 'the page cannot create contact itself');
  assert.match(page, /onOpenConversation\(action\.conversationId\)/, 'a conversation only opens once it already exists');
  assert.match(read('src/utils/profileView.ts'), /if \(posts\.length === 0\) return \{ kind: 'unavailable' \}/);
});

test('an age is requested only when the member shows one and the viewer is connected, and the owner sees their own', () => {
  assert.match(page, /data\.member\?\.showsAge && data\.relation\.state === 'connected'/);
  assert.match(page, /userPrefs\.showAgeOnProfile && userPrefs\.birthDate \? calculateAge\(userPrefs\.birthDate\) : null/);
  assert.match(service, /view=profile-age&memberId=/);
});

test('blocked, ineligible and hidden members are handled: no profile, clear words, and no contact action', () => {
  assert.match(page, /You blocked this member/);
  assert.match(page, /This profile isn’t available/);
  // A refusal about the VIEWER's own account says so (no birthday on the server yet, or a paused account), never that the profile was removed.
  assert.match(page, /Finish setting up your account/);
  assert.match(page, /Your account is paused/);
  assert.doesNotMatch(page, /Profiles are for adult members/);
  assert.match(read('src/utils/profileView.ts'), /if \(response\.blocked\) return \{ kind: 'blocked' \}/);
  assert.match(page, /onBlockMember\(memberId\); onClose\(\);/, 'blocking closes the page');
  assert.match(page, /<ReportMemberSheet/);
  assert.match(read('src/components/ReportMemberSheet.tsx'), /reportRequestMember\(memberId/);
});

test('nothing about who looked is tracked or ranked', () => {
  for (const file of [page, sections, service, profiles, nav]) {
    assert.doesNotMatch(file, /viewCount|\bprofileViews\b|lastViewed|viewedBy|\bfollowers\b|followerCount|\bleaderboard\b|\branking\b/);
  }
  assert.doesNotMatch(profiles, /\.(set|update|create|add)\(/, 'looking at a profile writes nothing');
});

test('performance: one read per profile, no live listeners, paged posts, a short cache and de-duplicated loads', () => {
  for (const file of [page, sections, service]) assert.doesNotMatch(file, /onSnapshot/, 'profiles are read once, not subscribed to');
  assert.match(service, /PROFILE_CACHE_MS/);
  assert.match(service, /const inFlight = new Map/);
  assert.match(service, /limit\(PROFILE_PAGE_SIZE \+ 1\)/);
  assert.match(service, /startAfter\(after\)/);
  assert.match(service, /limit\(5\)/, 'a member has at most five Looking For posts');
  assert.match(read('src/utils/profileView.ts'), /PROFILE_PAGE_SIZE = 5/);
  assert.match(sections, /Show more/);
});

test('public posts come from the existing collection and rules, say so when there are none, and use the compact preview', () => {
  assert.match(service, /where\('authorId', '==', memberId\), orderBy\('timestamp', 'desc'\)/);
  assert.match(service, /collection\(db, 'community_posts'\)/);
  assert.match(sections, /<ExpandableText text=\{post\.content\}/);
  assert.doesNotMatch(sections.slice(0, sections.indexOf('export const ProfileLookingFor')), /posts\.length === 0\) return null;/,'an empty profile is no longer hidden: it says "No public posts yet"');
  const indexes = JSON.parse(read('firestore.indexes.json')).indexes.filter((i) => i.collectionGroup === 'community_posts');
  assert.deepEqual(indexes.map((i) => i.fields.map((f) => `${f.fieldPath}:${f.order}`).join(',')), ['authorId:ASCENDING,timestamp:DESCENDING', 'authorId:ASCENDING,stardustCount:ASCENDING']);
});

test('Looking For on a profile reuses the board\'s card pieces, covers mature posts, and leaves paused posts out for visitors', () => {
  assert.match(sections, /<LookingForBody/);
  assert.match(sections, /<SensitiveCover/);
  assert.match(sections, /postPresentation\(post, nsfwPreference, revealed\.has\(post\.id\)\)/);
  assert.match(sections, /revealNeedsDialog\(nsfwPreference\)/);
  assert.match(sections, /if \(nsfwPreference === 'hide'\) return;/);
  assert.match(page, /visibleLookingForPosts\(lookingFor, isSelf\)/);
  const open = sections.slice(sections.indexOf("presentation === 'open' ?"));
  const covered = open.slice(open.indexOf('<SensitiveCover'), open.indexOf('</article>'));
  for (const leak of ['post.title', 'post.intro', 'post.lookingFor', 'post.tags', 'LookingForBody']) assert.equal(covered.includes(leak), false, `${leak} must not appear in the covered branch`);
  assert.match(sections, /const presentation = isSelf \? 'open' : postPresentation/, 'a member always sees their own posts');
});

test('avatars open profiles from Community, Looking For, Requests and the Signals chat, through one component', () => {
  assert.match(nav, /export const MemberAvatar/);
  assert.match(nav, /if \(!nav \|\| !isMemberId\(memberId\)\) return art;/, 'no id or no app: a plain avatar, never a broken button');
  assert.match(nav, /aria-label=\{name \? `View \$\{name\}’s profile` : 'View profile'\}/);
  const community = read('src/components/CommunityFeedView.tsx');
  assert.equal((community.match(/<MemberAvatar/g) || []).length, 2, 'post and reply avatars');
  assert.match(read('src/components/LookingForView.tsx'), /<MemberAvatar memberId=\{post\.authorId\}/);
  assert.match(read('src/components/ConnectionRequestsPanel.tsx'), /<MemberAvatar memberId=\{request\.memberId\}/);
  assert.match(read('src/components/SignalsConversation.tsx'), /<MemberAvatar memberId=\{partnerId\}/);
  assert.match(read('src/components/SignalsView.tsx'), /partnerId=\{selectedPair\.participants\?\.find\(\(id\) => id !== auth\?\.currentUser\?\.uid\)\}/);
});

test('the app opens the page, keeps back navigation working, and handles shared links safely', () => {
  assert.match(app, /<ProfileNavProvider value=\{profileNav\}>/);
  assert.match(app, /window\.history\.pushState\(\{ qsProfile: memberId \}, ''\)/);
  assert.match(app, /window\.addEventListener\('popstate', onPop\)/);
  assert.match(app, /if \(window\.history\.state\?\.qsProfile\) window\.history\.back\(\);/);
  assert.match(app, /profileIdFromSearch\(window\.location\.search\)/);
  assert.match(app, /window\.history\.replaceState\(null, '', window\.location\.pathname\)/, 'the id is removed from the address after opening');
  assert.match(app, /profileMemberId && !ageGateOpen && !ageRestricted/, 'the page waits for the age gate');
  assert.match(app, /onOpenRequests=\{\(\) => \{ closeProfile\(\); setSignalsStartSection\('requests'\)/);
  assert.match(app, /onBlockMember=\{handleBlockMember\}/);
});

test('mobile layout: full screen, a back action, a sticky bottom action, safe areas and no sideways scroll', () => {
  assert.match(page, /fixed inset-0 z-\[45\]/);
  assert.match(page, /aria-label="Back"/);
  assert.match(page, /pt-\[calc\(env\(safe-area-inset-top\)\+0\.5rem\)\]/);
  assert.match(page, /pb-\[max\(0\.75rem,env\(safe-area-inset-bottom\)\)\]/);
  assert.match(page, /max-w-xl/);
  assert.match(page, /\[overflow-wrap:anywhere\]/);
  assert.match(page, /overscroll-contain/);
});

test('the server decides what a viewer may see: adults only, blocks both ways, suspension, and only shared fields', () => {
  assert.match(profiles, /isAdultMember\(viewerSettings\.data\(\)\)/);
  assert.match(profiles, /blockedByMe\.includes\(memberId\)/);
  assert.match(profiles, /blockedMe\.includes\(uid\)/);
  assert.match(profiles, /suspension\.exists/);
  assert.match(profiles, /profile\.showLocationOnProfile !== false/);
  assert.match(profiles, /function optedIn/);
  assert.doesNotMatch(profiles.slice(profiles.indexOf('export function shapeProfile'), profiles.indexOf('/** How the viewer and the member')), /birthDate|exactLocation|blockedPartnerIds/);
  assert.match(signals, /view === 'profile'/);
  assert.match(signals, /profileView\(db, uid, memberId\)/);
  assert.match(age, /query\.view === 'profile-age'/);
  assert.match(age, /pair\.empty \|\| profile\.data\(\)\?\.showAgeOnProfile !== true/);
});

test('a profile opened from a shared link waits for sign-in to be restored before reading anything', () => {
  assert.match(service, /return auth\?\.currentUser \?\? \(await ensureAnonymousAuth\(\)\);/);
  assert.equal((service.match(/await signedIn\(\)/g) || []).length, 3, 'the profile request, the posts and the Looking For posts all wait');
  assert.match(page, /const isSelf = data\?\.self \?\? \(selfId !== null && memberId === selfId\);/, 'the server decides whose page this is');
});

test('the connection action is chosen from all of a member\'s posts, so "requests paused" is told apart from "no post"', () => {
  assert.match(page, /profileAction\(data, lookingFor\)/);
  assert.doesNotMatch(page, /profileAction\(data, posts\)/, 'the filtered list would hide that posts exist but are paused');
});

test('an unsupported or failing profile API gives the page a named error state, never a blank screen', () => {
  assert.match(service, /parseProfileResponse\(await response\.json\(\)\.catch\(\(\) => null\)\)/, 'the answer is validated before it is trusted');
  assert.match(service, /response\.status === 400\) return \{ ok: false, reason: 'unsupported' \}/);
  assert.match(service, /response\.status === 429\) return \{ ok: false, reason: 'rate_limited' \}/);
  assert.match(service, /if \(!data\) return \{ ok: false, reason: 'unsupported' \}/);
  assert.match(page, /RETRYABLE_REASONS/);
  assert.match(page, /Profiles aren’t ready yet/);
  assert.match(page, /Something unexpected came back/, 'even an unreachable branch renders a message and a way out');
});

test('unknown GET views are refused, and profile lookups are limited per viewer on the server', () => {
  assert.match(signals, /\['messages', 'pairs', 'requests', 'profile', 'gifs', 'vibe', 'background-image', 'support-image']\.includes\(view\)\) return send\(res, 400, \{ error: 'invalid_view' \}\)/);
  assert.match(profiles, /import \{ rateLimit \} from '\.\/_lib\.js'/);
  assert.match(profiles, /PROFILE_LOOKUPS_PER_MINUTE = 60/);
  assert.match(profiles, /if \(memberId !== uid\) await counting\.run\(uid, \(\) => rateLimit\(db, uid, 'profile-view', PROFILE_LOOKUPS_PER_MINUTE, 60_000\)\)/, 'own profile is not counted, and one viewer\'s counter updates take turns');
  assert.match(profiles, /const counting = createKeyedQueue\(\);/);
  assert.ok(profiles.indexOf("'profile-view'") < profiles.indexOf('private/settings'), 'the limit is checked before any profile data is read');
});

test('the Posts section has three separate states, and the retry message is only for a failed request', () => {
  assert.match(sections, /postsView\(\{ loading, failed: error, count: posts\.length \}\)/);
  assert.match(sections, /No public posts yet/);
  assert.match(sections, /Their shared posts will appear here\./);
  assert.match(sections, /role="status" aria-label="Loading posts"/, 'a loading skeleton');
  const empty = sections.slice(sections.indexOf("view === 'empty'"), sections.indexOf("view === 'error'"));
  assert.doesNotMatch(empty, /Try again|Couldn’t load posts/, 'the empty state has no error and no retry');
  const failed = sections.slice(sections.indexOf("view === 'error'"), sections.indexOf('  return (\n    <Section title="Posts">\n      <ul'));
  assert.match(failed, /Couldn’t load posts\. <button[^>]*onClick=\{\(\) => void load\(cursor\)\}/, 'the retry is wired to the loader');
  assert.match(sections, /if \(!outcome\.ok\) \{\s*setError\(true\);/);
  assert.doesNotMatch(sections, /if \(!page\)/, 'an empty page is no longer mistaken for a failure');
});

test('the posts request reports success and failure separately, with the same query, filters and paging as before', () => {
  assert.match(service, /settlePostsLoad\(\(\) => within\(\(async \(\) =>/, 'the same outcome handling, now with a time limit');
  assert.match(service, /throw new Error\('database_unavailable'\)/);
  assert.match(service, /where\('authorId', '==', memberId\), orderBy\('timestamp', 'desc'\)/);
  assert.match(service, /limit\(PROFILE_PAGE_SIZE \+ 1\)/);
  assert.match(service, /startAfter\(after\)/);
  assert.match(service, /if \(!outcome\.ok\) console\.warn/, 'only a real failure is logged');
});

// ----------------------------------------------------------------------------- opening a post from a profile
const feedView = read('src/components/CommunityFeedView.tsx');
const communityService = read('src/services/communityService.ts');

test('each public post card on a profile opens the original post, with its own tap targets left alone', () => {
  assert.match(sections, /onClick=\{\(event\) => \{ if \(canOpen\(post\.id\) && !isInnerControl\(event\.target\)\) openPost\?\.\(post\.id\); \}\}/, 'the whole card, by the post\'s own document id');
  assert.match(sections, /role=\{canOpen\(post\.id\) \? 'link' : undefined\}/);
  assert.match(sections, /tabIndex=\{canOpen\(post\.id\) \? 0 : undefined\}/, 'keyboard reachable');
  assert.match(sections, /event\.key === 'Enter' \|\| event\.key === ' '/);
  assert.match(sections, /target\.closest\('button, a, input, textarea, select'\)/, 'a "more" button inside keeps its own tap');
  assert.match(sections, /hover:border-line-strong hover:bg-raised\/70 active:bg-raised\/90/, 'a subtle hover and pressed state');
  assert.match(sections, /cursor-pointer transition-colors/);
  assert.match(sections, /const openPost = useOpenPost\(\);/);
  assert.match(sections, /isPostId\(id\)/, 'only a plausible id is opened');
  // Looking For cards keep their own request flow and are not made into links.
  const lookingFor = sections.slice(sections.indexOf('export const ProfileLookingFor'));
  assert.doesNotMatch(lookingFor, /openPost/);
});

test('the original post is opened live from community_posts by id, never copied, with the same card and handlers as the feed', () => {
  const sub = communityService.slice(communityService.indexOf('export function subscribeToCommunityPost'), communityService.indexOf('/** Live replies for one post'));
  assert.match(sub, /doc\(firestore, 'community_posts', postId\)/, 'the original document');
  assert.match(sub, /onSnapshot\(/, 'live, so Stardust and replies show');
  assert.doesNotMatch(sub, /setDoc|addDoc|updateDoc|writeBatch|deleteDoc|\.set\(/, 'reading only: nothing is created, restored or changed');
  assert.match(sub, /snap\.exists\(\) \? \{ status: 'ready'.* : \{ status: 'unavailable' \}/, 'a deleted post is unavailable, not rebuilt');
  assert.match(sub, /onState\(postLoadFromError\(err\)\)/);
  assert.match(feedView, /subscribeToCommunityPost\(focusPostId, setFocus\)/);
  assert.match(feedView, /const listed = focusMode \? \(focusedPost \? \[focusedPost\] : \[\]\) : filteredPosts;/, 'the same list and card, with one post in it');
  assert.match(feedView, /\{listed\.map\(\(post\) => renderPost\(post\)\)\}/);
  assert.match(feedView, /handleStardust\(post\)/, 'Stardust goes to the original post');
  assert.match(feedView, /const isRepliesExpanded = expandedReplies\[post\.id\] \?\? focusMode;/, 'replies are open on a single post');
  assert.match(feedView, /postVisibleTo\(focus\.post, blockedPartnerIds\)/, 'a blocked author\'s post is not shown');
});

test('a post that is gone shows "This post is no longer available." and a real failure offers Try again', () => {
  assert.match(feedView, /listed\.length === 0 && focusMode \? \(\s*<div[^>]*>\s*<p[^>]*>This post is no longer available\.<\/p>/);
  assert.match(feedView, /Couldn't load this post\. <button[^>]*onClick=\{\(\) => setFocusTry\(\(n\) => n \+ 1\)\}[^>]*>Try again<\/button>/);
  assert.match(feedView, /\{focusMode && onCloseFocus && \(\s*<button[^>]*onClick=\{onCloseFocus\}/, 'a Back button');
  assert.match(feedView, /\{!focusMode && <ChipScroller/);
  assert.match(feedView, /\{!focusMode && <FloatingAddButton/);
});

test('the app opens a post with history, so Back returns to the profile, and a shared link opens it too', () => {
  assert.match(app, /window\.history\.pushState\(\{ qsPost: postId \}, ''\);/);
  assert.match(app, /const openPost = useCallback\(\(postId: string\) => \{\s*if \(!isPostId\(postId\)\) return;/);
  assert.match(app, /pushState\(\{ qsProfile: memberId \}, ''\)/, 'the profile entry remembers which profile it is');
  assert.match(app, /replaceState\(\{ qsProfile: memberId \}, ''\)/, 'moving between profiles keeps that right');
  assert.match(app, /setProfileMemberId\(typeof state\?\.qsProfile === 'string' && isMemberId\(state\.qsProfile\) \? state\.qsProfile : null\);/, 'Back from a post reopens the same profile');
  assert.match(app, /if \(typeof window\.history\.state\?\.qsPost === 'string'\) window\.history\.back\(\);/);
  assert.match(app, /const postId = postIdFromSearch\(window\.location\.search\);/);
  assert.match(app, /focusPostId=\{focusPostId\} onCloseFocus=\{closePost\}/);
  assert.match(app, /const profileNav = useMemo\(\(\) => \(\{ openProfile, openPost \}\)/);
  // Cosmos posts no longer have a Share button; a post link (from a profile, or one shared earlier) still opens that post.
  assert.doesNotMatch(feedView, /postLink\(|navigator\.share/);
});

test('no rules, API or schema changed to open a post', () => {
  assert.match(read('firestore.rules'), /match \/community_posts\/\{postId\} \{\s*allow read: if isAuthenticated\(\);/);
});

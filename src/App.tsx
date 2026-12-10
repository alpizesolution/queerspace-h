import React, { useState, useEffect, useRef, useCallback, useMemo, lazy, Suspense } from 'react';
import { Header } from './components/Header.tsx';
import { Hero } from './components/Hero.tsx';
import { SafetySection } from './components/SafetySection.tsx';
import { Footer } from './components/Footer.tsx';
import { MatchSetupModal } from './components/MatchSetupModal.tsx';
import { SearchingState } from './components/SearchingState.tsx';
import { ChatView } from './components/ChatView.tsx';
import { PublicRoomView } from './components/PublicRoomView.tsx';
import { CommunityFeedView } from './components/CommunityFeedView.tsx';
import { UnsaidView } from './components/UnsaidView.tsx';
import { SignalsView, fetchNewestPendingSenderName, fetchPartnerName } from './components/SignalsView.tsx';
import { InfoModals } from './components/InfoModals.tsx';
import { DonationModal } from './components/DonationModal.tsx';
import { SupportChat } from './components/SupportChat.tsx';
import { FloatingCatsBackground } from './components/FloatingCatsBackground.tsx';
import { InstallPrompt } from './components/InstallPrompt.tsx';
import { PartnerProfile, UserPreferences } from './types.ts';
import { generateSapphicPseudonym } from './utils/matching-logic.ts';
import { reservePseudonym } from './services/pseudonymService.ts';
import { createNameGate } from './services/pseudonymGate.ts';
import { getStorageItem, setStorageItem, STORAGE_KEYS } from './utils/storage.ts';
import { auth, db, ensureAnonymousAuth, isFirebaseConfigured, logScreenView, signOutMember } from './lib/firebase.ts';
import { blocksOnThisDevice, deviceBelongsTo, flushPendingBlocks, reconcileBlocks, reconcileFromServer, recordBlock } from './services/blockSync.ts';
import { CreateAccountSheet } from './components/AccountSecurity.tsx';
import { ProfilePage } from './components/ProfilePage.tsx';
import { ProfileSettingsPage } from './components/ProfileSettingsPage.tsx';
import { ProfileNavProvider } from './components/ProfileNav.tsx';
import { isMemberId, profileIdFromSearch } from './utils/profileView.ts';
import { isPostId, postIdFromSearch } from './utils/communityPostLink.ts';
import { recordDailyActivity } from './services/activityService.ts';
import { executeHonestStorageWrite } from './utils/sync-feedback.ts';
import { saveAnonymousProfile, loadAnonymousProfile, cloudProfileSignature, saveBirthDateOnly } from './services/profilePersistence.ts';
import { requestDurableStorage, settlePendingUsername, memberAccountStatus } from './services/memberAccount.ts';
import type { ProfileBackground } from './utils/profileBackground.ts';
import { clearProfileCache } from './services/profileViewService.ts';
import { clearBackgroundImageCache, pruneBackgroundImages } from './services/profileBackgroundService.ts';
import { applyFilters, applyProfile, FilterFields, matchPrefsForMode, ProfileFields } from './utils/preferences.ts';
import { ProfileEditorSheet } from './components/ProfileEditorSheet.tsx';
import { ProfileSetupGate, type ProfileLoadState } from './components/ProfileSetupGate.tsx';
import { subscribeToUnreadSupportReplies } from './services/supportService.ts';
import { getMySuspension, RESTRICTED_MESSAGE } from './services/suspensionService.ts';
import { SuspendedNotice } from './components/SuspendedNotice.tsx';
import { CheckCircle2, RadioTower } from 'lucide-react';
import { AgeEligibilityGate } from './components/AgeEligibilityGate.tsx';
import { AccountChoiceScreen } from './components/AuthScreens.tsx';
import { ACCOUNT_CHOICE_PENDING, ONBOARDING_KEY } from './services/entryStage.ts';
import { calculateAge, isAdultBirthDate } from './utils/ageEligibility.ts';
import { submitAgeEligibilityReview, watchAgeReviewClearance } from './services/ageReviewService.ts';
import { submitUnderageAttempt } from './services/birthdayCorrectionService.ts';

import { AppearanceSettingsModal } from './components/AppearanceSettingsModal.tsx';
import { BottomNavigation, NavTarget } from './components/BottomNavigation.tsx';
import { FONT_SIZE_CHOSEN_KEY, FONT_SIZE_KEY, FontSize, isPhoneDevice, resolveFontSize } from './utils/fontSize.ts';
import { loadNsfwPreference, saveNsfwPreference, type NsfwPreference } from './utils/nsfwPreference.ts';
import { useSignalsInbox } from './hooks/useSignalsInbox.ts';
import { useEchoReplyNotices } from './hooks/useEchoReplyNotices.ts';
import { useEchoNotifications } from './hooks/useEchoNotifications.ts';
import { totalUnread } from './services/signalsInbox.ts';
import { useUnreadUpdates } from './hooks/useUnreadUpdates.ts';
import { WhatsNewSheet } from './components/WhatsNewSheet.tsx';
import { AboutDeveloperPage } from './components/AboutDeveloperPage.tsx';

type AppView = 'home' | 'searching' | 'chat' | 'public' | 'unsaid' | 'community' | 'signals' | 'about' | 'atlas';
const ABOUT_PATH = /^\/about\/?$/;
const ATLAS_PATH = /^\/atlas\/?$/;
// ATLAS brings its own map library, so it is loaded only when a member opens it.
const AtlasPage = lazy(() => import('./components/AtlasPage.tsx'));

const ACCOUNT_UNREAD_MESSAGE = 'We haven’t been able to load your account yet. Check your connection and refresh before making changes.';

export default function App() {
  const [currentView, setCurrentView] = useState<AppView>(() =>
    /^\/signals\/?$/.test(window.location.pathname) ? 'signals' : ABOUT_PATH.test(window.location.pathname) ? 'about' : ATLAS_PATH.test(window.location.pathname) ? 'atlas' : 'home'
  );
  // Where Back on the Our Story page returns to.
  const aboutReturnRef = useRef<AppView>('home');
  const [setupModalOpen, setSetupModalOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [whatsNewOpen, setWhatsNewOpen] = useState(false);
  const { hasUnread: hasUnreadUpdates, refresh: refreshUnreadUpdates } = useUnreadUpdates();
  const [theme, setTheme] = useState<'dark' | 'light'>(() =>
    getStorageItem('queerspace_theme') === 'light' ? 'light' : 'dark'
  );
  const [fontSize, setFontSize] = useState<FontSize>(() =>
    resolveFontSize(getStorageItem(FONT_SIZE_KEY), getStorageItem(FONT_SIZE_CHOSEN_KEY) === '1', isPhoneDevice())
  );
  const [donationModalOpen, setDonationModalOpen] = useState(false);
  const [supportOpen, setSupportOpen] = useState(false);
  const [supportUnread, setSupportUnread] = useState(0);
  const supportUnreadRef = useRef(0);
  const supportOpenRef = useRef(false);
  const [suspended, setSuspended] = useState(false);
  const [setupInitialMode, setSetupInitialMode] = useState<'quick' | 'custom'>('quick');
  const [activePartner, setActivePartner] = useState<PartnerProfile | null>(null);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [blockedPartnerIds, setBlockedPartnerIds] = useState<string[]>(() => blocksOnThisDevice(auth?.currentUser?.uid ?? null));
  /** The account this visit's blocks belong to, and whether its cloud list has been reconciled with this device's. */
  const blockUidRef = useRef<string | null>(null);
  const blocksReconciledRef = useRef(false);
  const deviceProfileRef = useRef<UserPreferences | null>(null);
  const [createAccountOpen, setCreateAccountOpen] = useState(false);

  const [profileEditOpen, setProfileEditOpen] = useState(false);
  const [profileSettingsOpen, setProfileSettingsOpen] = useState(false);
  // Another member's (or the member's own) profile page, opened by tapping an avatar or a shared link.
  const [profileMemberId, setProfileMemberId] = useState<string | null>(null);
  const profileOpenRef = useRef(false);
  profileOpenRef.current = profileMemberId !== null;
  // Profile settings sit on top of the member's own profile page, so they go when that page does.
  useEffect(() => { if (profileMemberId === null) setProfileSettingsOpen(false); }, [profileMemberId]);
  // One Cosmos post shown on its own, opened from a member's profile or a shared link.
  const [focusPostId, setFocusPostId] = useState<string | null>(null);
  const openProfile = useCallback((memberId: string) => {
    if (!isMemberId(memberId)) return;
    // One history entry while a profile is open, so the phone's back gesture closes it instead of leaving the app. The entry
    // remembers which profile it is for, so coming back from a post lands on the same one.
    if (!profileOpenRef.current) window.history.pushState({ qsProfile: memberId }, '');
    else window.history.replaceState({ qsProfile: memberId }, '');
    setProfileMemberId(memberId);
  }, []);
  const closeProfile = useCallback(() => {
    if (window.history.state?.qsProfile) window.history.back();
    else setProfileMemberId(null);
  }, []);
  // Opens the original post in Cosmos. The profile's own history entry stays underneath, so Back returns to the profile.
  const openPost = useCallback((postId: string) => {
    if (!isPostId(postId)) return;
    window.history.pushState({ qsPost: postId }, '');
    setProfileMemberId(null);
    setFocusPostId(postId);
    setCurrentView('community');
    window.scrollTo({ top: 0 });
  }, []);
  const closePost = useCallback(() => {
    if (typeof window.history.state?.qsPost === 'string') window.history.back();
    else setFocusPostId(null);
  }, []);
  useEffect(() => {
    const onPop = (event: PopStateEvent) => {
      const state = event.state as { qsProfile?: unknown; qsPost?: unknown; qsSettings?: unknown } | null;
      // Profile settings have their own history entry, so Back closes just the settings and lands on the profile.
      setProfileSettingsOpen(state?.qsSettings === true);
      // The Our Story page has its own history entry (/about), so Back leaves it and Forward returns to it.
      const onAbout = (state as { qsAbout?: unknown } | null)?.qsAbout === true;
      setCurrentView((view) => (onAbout ? 'about' : view === 'about' ? aboutReturnRef.current : view));
      if (typeof state?.qsPost === 'string') {
        setProfileMemberId(null);
        setFocusPostId(state.qsPost);
        setCurrentView('community');
        return;
      }
      setFocusPostId(null);
      setProfileMemberId(typeof state?.qsProfile === 'string' && isMemberId(state.qsProfile) ? state.qsProfile : null);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  // A shared link (/?profile=id or /?post=id) opens that profile or post once, then the address goes back to normal.
  useEffect(() => {
    const id = profileIdFromSearch(window.location.search);
    const postId = postIdFromSearch(window.location.search);
    if (!id && !postId) return;
    window.history.replaceState(null, '', window.location.pathname);
    if (postId) {
      setFocusPostId(postId);
      setCurrentView('community');
    } else {
      setProfileMemberId(id);
    }
  }, []);
  const profileNav = useMemo(() => ({ openProfile, openPost }), [openProfile, openPost]);
  // What the cloud last held, so saves that change nothing there skip Firestore entirely.
  const cloudSignatureRef = useRef<string | null>(null);
  /** True once the cloud holds this member's birthday (restored from it, or saved). It is never rewritten afterwards. */
  const cloudHasBirthDateRef = useRef(false);
  /** The account (uid) whose cloud profile has been read this visit, found or confirmed absent. Until then nothing may be written to it. */
  const readUidRef = useRef<string | null>(null);
  const accountRead = () => !isFirebaseConfigured || Boolean(auth?.currentUser && readUidRef.current === auth.currentUser.uid);
  const [activeInfoModal, setActiveInfoModal] = useState<
    'about' | 'faq' | 'guidelines' | 'privacy' | 'terms' | 'contact' | null
  >(null);

  const [isSoundMuted, setIsSoundMuted] = useState<boolean>(() => {
    return getStorageItem(STORAGE_KEYS.SOUND_MUTED.current, STORAGE_KEYS.SOUND_MUTED.legacies) === 'true';
  });

  const [nsfwPreference, setNsfwPreference] = useState<NsfwPreference>(loadNsfwPreference);
  const chooseNsfwPreference = (value: NsfwPreference) => {
    setNsfwPreference(value);
    saveNsfwPreference(value);
  };

  const [toastMessage, setToastMessage] = useState<string | null>(null);
  // Live Signals: a one-time banner for each new incoming request while the app is open.
  const [signalAlert, setSignalAlert] = useState(false);
  const [signalSender, setSignalSender] = useState<string | null>(null);
  // A request this member sent was accepted: one banner per acceptance, and the connection to open from it.
  const [acceptedAlert, setAcceptedAlert] = useState<{ pairId: string; name: string | null } | null>(null);
  const [signalsOpenPairId, setSignalsOpenPairId] = useState<string | null>(null);
  // The Signals conversation that is open (kept when the member visits another section) and whether it is on screen.
  const [signalsResumePairId, setSignalsResumePairId] = useState<string | null>(null);
  const [signalsChatVisible, setSignalsChatVisible] = useState(false);
  // A new connection request: one generic banner (no name, no message), and where Signals should open.
  const [requestAlert, setRequestAlert] = useState(false);
  const [signalsStartSection, setSignalsStartSection] = useState<'inbox' | 'requests'>('inbox');
  const currentViewRef = useRef(currentView);
  currentViewRef.current = currentView;
  // Keep /signals in the address bar while the Signals inbox is open, and drop it when leaving.
  useEffect(() => {
    const onSignalsPath = /^\/signals\/?$/.test(window.location.pathname);
    if (currentView === 'signals' && !onSignalsPath) window.history.replaceState(null, '', '/signals');
    else if (currentView !== 'signals' && onSignalsPath) window.history.replaceState(null, '', '/');
    // Leaving Our Story by any other route (a tab, the logo) drops /about from the address bar too.
    else if (currentView !== 'about' && ABOUT_PATH.test(window.location.pathname)) window.history.replaceState(null, '', '/');
    // ATLAS keeps /atlas in the address bar while it is open, and drops it when leaving.
    if (currentView === 'atlas' && !ATLAS_PATH.test(window.location.pathname)) window.history.replaceState(null, '', '/atlas');
    else if (currentView !== 'atlas' && ATLAS_PATH.test(window.location.pathname)) window.history.replaceState(null, '', '/');
  }, [currentView]);
  const signalsInbox = useSignalsInbox(
    () => {
      if (currentViewRef.current === 'signals') return;
      setSignalSender(null);
      setSignalAlert(true);
      // The API resolves the sender's public pseudonym; until then the banner stays generic.
      void fetchNewestPendingSenderName().then(setSignalSender);
    },
    (pairId) => {
      // On the Signals screen the notification card is already in view.
      if (currentViewRef.current === 'signals') return;
      setAcceptedAlert({ pairId, name: null });
      void fetchPartnerName(pairId).then((name) => setAcceptedAlert((current) => (current?.pairId === pairId ? { pairId, name } : current)));
    },
    () => {
      if (currentViewRef.current === 'signals') return;
      setRequestAlert(true);
    }
  );
  useEffect(() => {
    if (!requestAlert) return;
    const timer = window.setTimeout(() => setRequestAlert(false), 9000);
    return () => window.clearTimeout(timer);
  }, [requestAlert]);
  useEffect(() => {
    if (!acceptedAlert) return;
    const timer = window.setTimeout(() => setAcceptedAlert(null), 9000);
    return () => window.clearTimeout(timer);
  }, [acceptedAlert]);
  useEffect(() => {
    if (!signalAlert) return;
    const timer = window.setTimeout(() => setSignalAlert(false), 9000);
    return () => window.clearTimeout(timer);
  }, [signalAlert]);

  const [userPrefs, setUserPrefs] = useState<UserPreferences>(() => {
    const saved = getStorageItem(STORAGE_KEYS.USER_PREFS.current, STORAGE_KEYS.USER_PREFS.legacies);
    if (saved) {
      try {
        return JSON.parse(saved);
      } catch {
        // fallback
      }
    }
    const initial = generateSapphicPseudonym();
    return {
      displayName: initial.name,
      pronouns: initial.pronouns,
      intention: 'open',
      topics: [],
      region: 'Anywhere / Worldwide',
    };
  });

  // Whether this device's account has been read from the cloud yet. Only matters to a member with no saved profile (see profileSetupRequired).
  const [profileLoad, setProfileLoad] = useState<ProfileLoadState>(() => (isFirebaseConfigured ? 'loading' : 'ready'));
  const [ageGateOpen, setAgeGateOpen] = useState(() => !isAdultBirthDate(userPrefs.birthDate));
  const [ageRestricted, setAgeRestricted] = useState(() => getStorageItem('queerspace_age_restricted') === 'true');
  const [ageReviewSubmitted, setAgeReviewSubmitted] = useState(() => getStorageItem('queerspace_age_review_requested') === 'true');
  // Get Started leaves a mark so the account choice (create an account, or stay a guest) appears once, right after the profile. Existing members never have it.
  const [accountChoiceOpen, setAccountChoiceOpen] = useState(() => getStorageItem(ONBOARDING_KEY) === ACCOUNT_CHOICE_PENDING);
  const finishAccountChoice = () => { setStorageItem(ONBOARDING_KEY, ''); setAccountChoiceOpen(false); };

  // A locked member waits for the team: when an admin allows another try, the birthday form comes back (once).
  useEffect(() => {
    if (!ageRestricted) return;
    return watchAgeReviewClearance(() => {
      setAgeRestricted(false);
      setAgeReviewSubmitted(false);
      setStorageItem('queerspace_age_restricted', 'false');
      setStorageItem('queerspace_age_review_requested', 'false');
      setAgeGateOpen(true);
    });
  }, [ageRestricted]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.setAttribute(
      'content', theme === 'light' ? '#fbf9fc' : '#120b17'
    );
    setStorageItem('queerspace_theme', theme);
  }, [theme]);

  // Reading size applies at once through a root attribute (see --fs in index.css).
  useEffect(() => {
    document.documentElement.dataset.fontsize = fontSize;
  }, [fontSize]);

  // Only a size the person picks is remembered; until then it follows the device (Tiny on phones, Small elsewhere).
  const chooseFontSize = (size: FontSize) => {
    setFontSize(size);
    setStorageItem(FONT_SIZE_KEY, size);
    setStorageItem(FONT_SIZE_CHOSEN_KEY, '1');
  };

  // Initialize anonymous auth session on startup and restore cloud profile if available
  useEffect(() => {
    if (isFirebaseConfigured) {
      // Ask the browser not to evict this site's data (which holds the sign-in) when storage is tight or the app is left unused.
      void requestDurableStorage();
      ensureAnonymousAuth()
        .then((user) => {
          // No session means the account could not be checked, which is not the same as having no profile.
          if (!user) setProfileLoad('failed');
          if (user) {
            // An account created just before the app was closed (or the connection dropped) is confirmed with the server now. Does nothing otherwise.
            void settlePendingUsername(auth);
            blockUidRef.current = user.uid;
            // What this device held before the cloud copy replaces it: the evidence of whose an old, ownerless block list is.
            try { deviceProfileRef.current = JSON.parse(getStorageItem(STORAGE_KEYS.USER_PREFS.current, STORAGE_KEYS.USER_PREFS.legacies) || 'null'); } catch { deviceProfileRef.current = null; }
            loadAnonymousProfile().then((res) => {
              setProfileLoad(res.cloudError ? 'failed' : 'ready');
              if (!res.cloudError) readUidRef.current = user.uid;
              if (!res.cloudError) {
                const proven = deviceBelongsTo(deviceProfileRef.current, { displayName: res.cloudDisplayName, birthDate: res.cloudHasBirthDate ? res.prefs.birthDate : undefined });
                blocksReconciledRef.current = true;
                setBlockedPartnerIds(reconcileBlocks(user.uid, res.blockedPartnerIds ?? [], proven));
              }
              void syncBlocks();
              // An adult birthday that only lives on this device goes to the cloud now, on its own. The server decides who may
              // open profiles from that one field, so it must not wait for a profile save that may never succeed.
              if (!res.cloudError && !res.cloudHasBirthDate && isAdultBirthDate(res.prefs.birthDate) && getStorageItem('queerspace_age_restricted') !== 'true') {
                void saveBirthDateOnly(res.prefs.birthDate).then((saved) => { if (saved) cloudHasBirthDateRef.current = true; });
              }
              if (!res.fromCloudSuccess) return;
              setUserPrefs(res.prefs);
              nameGate.markHeld(res.cloudDisplayName ?? null);
              setAgeGateOpen(!isAdultBirthDate(res.prefs.birthDate));
              setAgeRestricted(false);
              // With no public profile in the cloud yet, nothing counts as already saved, so the next save writes it.
              cloudSignatureRef.current = res.cloudHasProfile === false ? null : cloudProfileSignature(res.prefs);
              // The cloud copy of a birthday is never overwritten.
              if (res.cloudHasBirthDate) cloudHasBirthDateRef.current = true;
            });
            getMySuspension().then((s) => setSuspended(Boolean(s)));
          }
        })
        .catch((err) => {
          console.warn('Firebase anonymous auth setup notice:', err);
          setProfileLoad('failed');
        });
    }
  }, []);

  /** Sends this account's unsent blocks, first reconciling if the start could not. Does nothing for any other signed-in account. */
  const syncBlocks = async (): Promise<boolean> => {
    const uid = blockUidRef.current;
    if (!db || !uid || auth?.currentUser?.uid !== uid) return false;
    if (!blocksReconciledRef.current) {
      const shown = await reconcileFromServer(db, uid, deviceProfileRef.current);
      if (shown) { blocksReconciledRef.current = true; setBlockedPartnerIds((current) => [...new Set([...current, ...shown])]); }
    }
    return flushPendingBlocks(db, uid);
  };

  // A block made offline, or one that failed to save, is sent when the connection or the app comes back.
  useEffect(() => {
    const retry = () => { if (document.visibilityState !== 'hidden') void syncBlocks(); };
    window.addEventListener('online', retry);
    document.addEventListener('visibilitychange', retry);
    return () => { window.removeEventListener('online', retry); document.removeEventListener('visibilitychange', retry); };
    // syncBlocks only reads refs and stable setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Hides the member now, files the block under this account, and tries to save it. Resolves false if it is not in the cloud yet. */
  const blockMember = (memberId: string): Promise<boolean> => {
    recordBlock(blockUidRef.current ?? auth?.currentUser?.uid ?? null, memberId);
    setBlockedPartnerIds((current) => (current.includes(memberId) ? current : [...current, memberId]));
    // Offline, the write waits for the connection, so the message does not wait for it.
    return Promise.race([syncBlocks(), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 4000))]);
  };

  const handleToggleSound = () => {
    setIsSoundMuted((prev) => {
      const next = !prev;
      setStorageItem(STORAGE_KEYS.SOUND_MUTED.current, String(next));
      return next;
    });
  };

  const showToast = (message: string) => {
    setToastMessage(message);
    setTimeout(() => {
      setToastMessage(null);
    }, 4000);
  };

  // Replies to the member's own Echoes (Need Advice, Random Thoughts and Uplift): a badge on the Echoes tab, a "new" tag on the post, and a toast.
  // Replies are anonymous, so the notice never says who. On the Echoes screen itself the post already shows it.
  // The Echo Notifications list (replies and milestones); its unread count is the Echoes tab's badge.
  const echoNotifs = useEchoNotifications(isFirebaseConfigured && !ageGateOpen && !ageRestricted);
  const echoNotices = useEchoReplyNotices(isFirebaseConfigured && !ageGateOpen && !ageRestricted, (notice) => {
    if (notice.kind === 'new' && currentViewRef.current === 'unsaid') return;
    if (!echoNotifs.prefs.replies) return;
    showToast(
      notice.kind === 'summary'
        ? `You have ${notice.count} new ${notice.count === 1 ? 'reply' : 'replies'} on your echoes.`
        : 'Someone replied to your echo.'
    );
  });

  // Live count of unread team replies on this member's own support thread, the same on every device they use.
  useEffect(() => {
    if (!isFirebaseConfigured) return;
    return subscribeToUnreadSupportReplies((count) => {
      const before = supportUnreadRef.current;
      supportUnreadRef.current = count;
      setSupportUnread(count);
      if (count > before && !supportOpenRef.current) {
        showToast('The QUEERSPACE Team replied. Open "Chat with us" in the menu or footer.');
      }
    });
  }, []);

  const openSupport = () => {
    setActiveInfoModal(null);
    supportOpenRef.current = true;
    setSupportOpen(true);
  };

  // The server decides who holds a name. Nothing carrying a name it has not confirmed is written to the cloud.
  const nameGate = useRef(createNameGate((name, options) => reservePseudonym(name, options))).current;

  /** Saves on this device, and to the cloud only when something the cloud stores has changed and the name is confirmed. */
  const persistPrefs = async (prefs: UserPreferences, options: { withBirthDate?: boolean } = {}) => {
    let toSave = prefs;
    let nameProblem: string | null = null;
    // An unread account is never written to (nor is a name reserved for it): this device's copy could replace what is really there.
    if (!accountRead()) {
      const local = await saveAnonymousProfile(toSave, false);
      return { feedback: { ...local, savedToCloud: false, userMessage: ACCOUNT_UNREAD_MESSAGE }, cloudChanged: true };
    }
    if (isFirebaseConfigured) {
      const check = await nameGate.ensure(prefs.displayName, prefs.profileComplete !== true);
      if (check.ok) {
        if (check.name !== prefs.displayName) { toSave = { ...prefs, displayName: check.name }; setUserPrefs(toSave); }
      } else {
        nameProblem = check.message;
      }
    }
    const signature = cloudProfileSignature(toSave);
    // The birthday is immutable once the cloud has it, so it is sent only until the cloud is known to hold it.
    const withBirthDate = Boolean(options.withBirthDate || (!cloudHasBirthDateRef.current && isAdultBirthDate(toSave.birthDate)));
    const cloudChanged = withBirthDate || signature !== cloudSignatureRef.current;
    const feedback = await saveAnonymousProfile(toSave, cloudChanged && !nameProblem, { withBirthDate });
    // The birthday does not wait for the rest: a refused name or a failed profile write must not leave the server without it.
    if (withBirthDate && !feedback.savedToCloud && await saveBirthDateOnly(toSave.birthDate)) cloudHasBirthDateRef.current = true;
    if (nameProblem && cloudChanged) {
      return { feedback: { ...feedback, savedToCloud: false, userMessage: nameProblem }, cloudChanged };
    }
    if (feedback.savedToCloud) {
      cloudSignatureRef.current = signature;
      if (withBirthDate) cloudHasBirthDateRef.current = true;
    }
    return { feedback, cloudChanged };
  };

  // Profile and filters are saved separately: each only replaces its own fields.
  const handleSaveProfile = async (profile: ProfileFields) => {
    if (!accountRead()) { showToast(ACCOUNT_UNREAD_MESSAGE); return; }
    // A new or changed name must be confirmed by the server before anything is saved, on this device or in the cloud.
    // Unchanged names are not re-checked. An untouched name the app made up is swapped for a free one if it was taken.
    if (isFirebaseConfigured) {
      const untouchedSuggestion = userPrefs.profileComplete !== true && profile.displayName === userPrefs.displayName;
      const check = await nameGate.ensure(profile.displayName, untouchedSuggestion);
      if (!check.ok) { showToast(check.message); return; }
      if (check.replaced) showToast(`${profile.displayName} was taken, so you're ${check.name}.`);
      profile = { ...profile, displayName: check.name };
    }
    const next = { ...applyProfile(userPrefs, profile), profileComplete: true };
    setUserPrefs(next);
    setProfileEditOpen(false);
    const ownId = auth?.currentUser?.uid;
    if (ownId) openProfile(ownId);
    const { feedback, cloudChanged } = await persistPrefs(next);
    // The profile page asks the server again (a changed background must show now), and uploaded pictures that are no longer used are deleted.
    clearProfileCache();
    clearBackgroundImageCache();
    if (feedback.savedToCloud) void pruneBackgroundImages();
    showToast(feedback.savedToCloud || !cloudChanged ? 'Profile updated.' : feedback.userMessage);
  };

  /**
   * The required first profile. Unlike a normal edit it does not count as saved until the cloud has it (when there is a cloud to
   * save to): a failure leaves the member on the setup screen with a message, and a name the server has not confirmed is never used.
   * Returns a message on failure, nothing on success.
   */
  const handleSetupProfile = async (profile: ProfileFields): Promise<string | void> => {
    if (!accountRead()) return ACCOUNT_UNREAD_MESSAGE;
    if (isFirebaseConfigured) {
      const untouchedSuggestion = profile.displayName === userPrefs.displayName;
      const check = await nameGate.ensure(profile.displayName, untouchedSuggestion);
      if (!check.ok) return check.message;
      if (check.replaced) showToast(`${profile.displayName} was taken, so you're ${check.name}.`);
      profile = { ...profile, displayName: check.name };
    }
    const next = { ...applyProfile(userPrefs, profile), profileComplete: true };
    const { feedback, cloudChanged } = await persistPrefs(next);
    if (isFirebaseConfigured && auth?.currentUser && cloudChanged && !feedback.savedToCloud) {
      // Saved nowhere that counts: undo the device copy too, so a refresh lands back here instead of in the app.
      const undone = { ...next, profileComplete: false };
      setStorageItem(STORAGE_KEYS.USER_PREFS.current, JSON.stringify(undone));
      setUserPrefs(undone);
      return feedback.userMessage || 'We couldn’t save your profile. Check your connection and try again.';
    }
    setUserPrefs(next);
    clearProfileCache();
    setCurrentView('home');
    window.scrollTo({ top: 0 });
    showToast('Welcome to QUEERSPACE 💜');
  };

  /** Saves only the profile background (from Profile settings, Appearance), through the same profile save as everything else. */
  const handleSaveBackground = async (background: ProfileBackground | null) => {
    if (!accountRead()) { showToast(ACCOUNT_UNREAD_MESSAGE); return; }
    const next = { ...userPrefs, background };
    setUserPrefs(next);
    const { feedback, cloudChanged } = await persistPrefs(next);
    clearProfileCache();
    clearBackgroundImageCache();
    if (feedback.savedToCloud) void pruneBackgroundImages();
    showToast(feedback.savedToCloud || !cloudChanged ? 'Background saved.' : feedback.userMessage);
  };

  /**
   * The profile button (header and menu) goes straight to the member's own full profile page, the same page other members see, with
   * Edit profile and the settings gear in its header. A profile that has not been saved yet has nothing to show, so that case
   * starts in the editor.
   */
  const openOwnProfile = () => {
    const ownId = auth?.currentUser?.uid;
    if (!ownId) { showToast('Your profile isn’t ready yet. Please try again in a moment.'); return; }
    if (userPrefs.profileComplete !== true) { setProfileEditOpen(true); showToast('Save your anonymous profile to see it here.'); return; }
    openProfile(ownId);
  };

  /** Profile settings get their own history entry, so Back closes them and returns to the profile (not out of the app). */
  const openProfileSettings = () => {
    if (profileMemberId) {
      // A profile opened from a shared link has no history entry of its own yet; give it one so Back from settings lands on it.
      if (!window.history.state?.qsProfile) window.history.replaceState({ qsProfile: profileMemberId }, '');
      window.history.pushState({ qsProfile: profileMemberId, qsSettings: true }, '');
    }
    setProfileSettingsOpen(true);
  };
  const closeProfileSettings = () => {
    if (window.history.state?.qsSettings) window.history.back();
    else setProfileSettingsOpen(false);
  };
  /** Leaves both settings and the profile page (to open an editor), undoing both history entries. */
  const leaveProfileFromSettings = () => {
    setProfileSettingsOpen(false);
    if (window.history.state?.qsSettings) window.history.go(-2);
    else closeProfile();
  };

  const handleOpenSetup = (mode: 'quick' | 'custom' = 'quick') => {
    if (!isAdultBirthDate(userPrefs.birthDate)) { setAgeGateOpen(true); return; }
    if (userPrefs.profileComplete !== true) { setProfileEditOpen(true); showToast('Save your anonymous profile before matching.'); return; }
    if (suspended) {
      showToast(RESTRICTED_MESSAGE);
      return;
    }
    setSetupInitialMode(mode);
    setSetupModalOpen(true);
  };

  useEffect(() => {
    logScreenView(currentView);
  }, [currentView]);

  // Counts the member as active once a day (see activityService); a tab left open overnight counts again on return.
  useEffect(() => {
    if (!isFirebaseConfigured || userPrefs.profileComplete !== true || ageRestricted) return;
    void recordDailyActivity();
    const onVisible = () => document.visibilityState === 'visible' && void recordDailyActivity();
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [userPrefs.profileComplete, ageRestricted]);

  const handleNavigate = (view: NavTarget) => {
    if (view === 'signals') { setSignalAlert(false); setAcceptedAlert(null); setRequestAlert(false); }
    if (view === 'setup') handleOpenSetup('quick');
    else setCurrentView(view);
    window.scrollTo({ top: 0 });
  };

  const openAtlas = () => {
    setCurrentView('atlas');
    window.scrollTo({ top: 0 });
  };

  /** Our Story lives at /about with its own history entry, so the phone's back gesture returns to the app. */
  const openAbout = () => {
    if (currentView === 'about') return;
    aboutReturnRef.current = currentView === 'searching' || currentView === 'chat' ? 'home' : currentView;
    window.history.pushState({ qsAbout: true }, '', '/about');
    setCurrentView('about');
    window.scrollTo({ top: 0 });
  };
  // Not history.back(): once the Buy Me a Coffee panel has been opened, its frame adds history entries of its own, and
  // going back would step through those instead of leaving the page. The address bar is put right by the effect above.
  const closeAbout = () => {
    setCurrentView(aboutReturnRef.current);
    window.scrollTo({ top: 0 });
  };

  const handleStartMatching = async (mode: 'quick' | 'custom', filters: FilterFields) => {
    if (!isAdultBirthDate(userPrefs.birthDate) || userPrefs.profileComplete !== true) {
      setSetupModalOpen(false);
      if (!isAdultBirthDate(userPrefs.birthDate)) setAgeGateOpen(true); else setProfileEditOpen(true);
      return;
    }
    // Quick only changes how this search runs; the saved Custom filters are kept as chosen.
    const next = applyFilters(userPrefs, filters);
    setUserPrefs(next);
    setSetupInitialMode(mode);
    setSetupModalOpen(false);

    const { feedback, cloudChanged } = await persistPrefs(next);

    // Only speak up when something went wrong; a normal save stays quiet.
    if (cloudChanged && feedback.userMessage && !feedback.savedToCloud) {
      showToast(feedback.userMessage);
    }

    setCurrentView('searching');
  };



  const handleNextMatch = () => {
    // The chat screen has already ended the current conversation; go back to the live queue.
    setActivePartner(null);
    setActiveConvId(null);
    setCurrentView('searching');
  };

  const handleLeaveChat = () => {
    setActivePartner(null);
    setCurrentView('home');
    showToast('Conversation closed safely. Transcripts cleared.');
  };

  /** Blocks a member from Looking For: hidden from this member's board, and the server refuses their Signals. */
  const handleBlockMember = (memberId: string) => {
    if (!memberId || blockedPartnerIds.includes(memberId)) return;
    void blockMember(memberId).then((saved) => {
      showToast(saved ? 'Blocked. You won’t see their posts and they can’t Signal you.' : 'Blocked on this device. We’ll sync it when you’re back online.');
    });
  };

  const handleBlockAndReport = (
    reason: string,
    statusOutcome?: { reportSent?: boolean; convEnded?: boolean; isCloud?: boolean }
  ) => {
    if (activePartner) {
      void blockMember(activePartner.id);

      // Record structured report log
      try {
        const existingReports = JSON.parse(
          getStorageItem(STORAGE_KEYS.REPORTS.current, STORAGE_KEYS.REPORTS.legacy) || '[]'
        );
        const reportEntry = {
          id: `rep-${Date.now()}`,
          partnerId: activePartner.id,
          partnerName: activePartner.displayName,
          reportedBy: userPrefs.displayName,
          reason,
          timestamp: Date.now(),
        };
        setStorageItem(STORAGE_KEYS.REPORTS.current, JSON.stringify([...existingReports, reportEntry]));
      } catch {
        // Fallback
      }

      if (statusOutcome?.isCloud) {
        if (statusOutcome.reportSent && statusOutcome.convEnded) {
          showToast(`Report submitted to safety team and user blocked.`);
        } else if (statusOutcome.reportSent && !statusOutcome.convEnded) {
          showToast(`Report submitted, but cloud conversation termination failed. User blocked locally.`);
        } else {
          showToast(`Cloud report submission failed. User blocked locally.`);
        }
      } else {
        showToast(`Reported and blocked. You won't be matched again.`);
      }
    }
    setActivePartner(null);
    setCurrentView('home');
  };

  // Every eligible member must have a saved profile before anything else is shown. The app is not rendered behind this: it is
  // a guard on the whole tree, so a direct link (/signals, /atlas), a refresh or a stored view cannot get around it.
  const profileSetupRequired = !ageGateOpen && !ageRestricted && userPrefs.profileComplete !== true;

  const showChrome = currentView !== 'chat';
  // The Signals tab count: waiting invitations, accepted notes and connection requests (as before), plus unread incoming messages.
  // The conversation that is open on screen is left out, so it never flashes a count while it is being read.
  const openSignalsPair = currentView === 'signals' && signalsChatVisible ? signalsResumePairId : null;
  const signalsBadge = signalsInbox.pendingIds.length + signalsInbox.acceptedUnread.length + signalsInbox.requestIds.length + totalUnread(signalsInbox.unread, openSignalsPair);

  // Nothing on this device says who this member is, and the account has not been read yet (or the read failed): wait or retry.
  // Never the birthday or profile forms, which would write a new profile over one that may exist.
  const accountUnknown = isFirebaseConfigured && profileLoad !== 'ready' && !ageRestricted
    && !(userPrefs.profileComplete === true && isAdultBirthDate(userPrefs.birthDate));
  if (accountUnknown) {
    const kind = memberAccountStatus(auth?.currentUser).kind;
    return (
      <div className="min-h-[100dvh] bg-ink text-fg relative">
        <FloatingCatsBackground />
        <ProfileSetupGate prefs={userPrefs} load={profileLoad} onSave={handleSetupProfile}
          onSignOut={kind === 'guest' || kind === 'none' ? undefined : () => void signOutMember()} />
      </div>
    );
  }

  if (profileSetupRequired) {
    return (
      <div className="min-h-[100dvh] bg-ink text-fg relative">
        <FloatingCatsBackground />
        {toastMessage && (
          <div role="status" aria-live="polite" className="fixed z-[70] left-1/2 -translate-x-1/2 top-[calc(env(safe-area-inset-top)+0.75rem)] w-[calc(100%-2rem)] max-w-sm flex items-start gap-2.5 bg-raised/95 backdrop-blur-xl text-fg px-4 py-3 rounded-2xl shadow-2xl shadow-black/50 border border-line text-sm anim-pop">
            <CheckCircle2 className="w-[18px] h-[18px] text-berry shrink-0 mt-px" />
            <span>{toastMessage}</span>
          </div>
        )}
        <ProfileSetupGate prefs={userPrefs} load={profileLoad} onSave={handleSetupProfile} />
      </div>
    );
  }

  // After the profile, a new member chooses once: create an account, or continue as a guest. A guest is never asked again here; Settings holds the upgrade.
  if (accountChoiceOpen && !ageGateOpen && !ageRestricted && userPrefs.profileComplete === true) {
    if (memberAccountStatus(auth?.currentUser).kind !== 'guest') {
      // Nothing to choose (already a member, or no cloud session): clear the mark instead of showing a screen that cannot work.
      queueMicrotask(finishAccountChoice);
    } else {
      return <AccountChoiceScreen pseudonym={userPrefs.displayName} onDone={finishAccountChoice} />;
    }
  }

  return (
    <ProfileNavProvider value={profileNav}>
    <div
      // In a Signals conversation on a phone the app header is hidden (index.css reads this); the conversation has its own.
      data-signals-chat={currentView === 'signals' && signalsChatVisible ? 'open' : undefined}
      className={`min-h-[100dvh] flex flex-col bg-ink text-fg relative ${
        showChrome && currentView !== 'public' ? 'pb-[var(--tabbar-h)]' : ''
      }`}
    >
      <FloatingCatsBackground />

      {/* Our Story has nothing age-limited on it, so a first-time visitor can read it before the birthday step.
          A device already marked under 18 stays behind the gate everywhere. */}
      {((ageGateOpen && currentView !== 'about') || (ageRestricted && !supportOpen)) && (
        <AgeEligibilityGate initialBirthDate={userPrefs.birthDate} restricted={ageRestricted} reviewSubmitted={ageReviewSubmitted}
          onSubmit={async (birthDate) => {
            const age = calculateAge(birthDate);
            if (age === null || age < 18) {
              const submitted = await submitAgeEligibilityReview();
              // The date goes to a server-only record for the admin to review; it is never saved as the member's birthday.
              if (age !== null) void submitUnderageAttempt(birthDate);
              setAgeReviewSubmitted(submitted || ageReviewSubmitted);
              if (submitted) setStorageItem('queerspace_age_review_requested', 'true');
              setAgeRestricted(true); setAgeGateOpen(true); setStorageItem('queerspace_age_restricted', 'true'); return;
            }
            const next = { ...userPrefs, birthDate, profileComplete: userPrefs.profileComplete === true };
            setUserPrefs(next); setAgeRestricted(false); setAgeReviewSubmitted(false); setStorageItem('queerspace_age_restricted', 'false');
            const { feedback } = await persistPrefs(next, { withBirthDate: true });
            if (!feedback.savedToCloud && isFirebaseConfigured) showToast('Birthday saved on this device. Cloud sync needs attention.');
            setAgeGateOpen(false);
          }}
          onContactSupport={() => { setAgeGateOpen(false); openSupport(); }} />
      )}

      {signalAlert && currentView !== 'signals' && (
        <div
          role="status"
          aria-live="polite"
          className="fixed z-[60] left-1/2 -translate-x-1/2 top-[calc(env(safe-area-inset-top)+0.75rem)] w-[calc(100%-2rem)] max-w-sm flex items-center gap-2.5 bg-raised/95 backdrop-blur-xl text-fg pl-4 pr-2 py-2.5 rounded-2xl shadow-2xl shadow-black/50 border border-lavender/30 text-sm anim-pop"
        >
          <RadioTower className="w-[18px] h-[18px] text-lavender shrink-0" />
          <span className="min-w-0 flex-1 truncate">{signalSender ? <><strong className="font-semibold">{signalSender}</strong> wants to connect.</> : 'Someone would like to connect.'}</span>
          <button type="button" onClick={() => handleNavigate('signals')} className="rounded-full bg-berry px-3.5 py-1.5 text-xs font-semibold text-ink hover:brightness-110">View</button>
          <button type="button" onClick={() => setSignalAlert(false)} aria-label="Dismiss" className="rounded-full px-2 py-1 text-muted hover:text-fg">✕</button>
        </div>
      )}

      {requestAlert && currentView !== 'signals' && (
        <div
          role="status"
          aria-live="polite"
          className="fixed z-[60] left-1/2 -translate-x-1/2 top-[calc(env(safe-area-inset-top)+0.75rem)] w-[calc(100%-2rem)] max-w-sm flex items-center gap-2.5 bg-raised/95 backdrop-blur-xl text-fg pl-4 pr-2 py-2.5 rounded-2xl shadow-2xl shadow-black/50 border border-lavender/30 text-sm anim-pop"
        >
          <RadioTower className="w-[18px] h-[18px] text-lavender shrink-0" />
          <span className="min-w-0 flex-1 truncate">You have a new connection request.</span>
          <button type="button" onClick={() => { setSignalsStartSection('requests'); handleNavigate('signals'); }} className="rounded-full bg-berry px-3.5 py-1.5 text-xs font-semibold text-ink hover:brightness-110">View</button>
          <button type="button" onClick={() => setRequestAlert(false)} aria-label="Dismiss" className="rounded-full px-2 py-1 text-muted hover:text-fg">✕</button>
        </div>
      )}

      {acceptedAlert && currentView !== 'signals' && (
        <div
          role="status"
          aria-live="polite"
          className="fixed z-[60] left-1/2 -translate-x-1/2 top-[calc(env(safe-area-inset-top)+0.75rem)] w-[calc(100%-2rem)] max-w-sm flex items-start gap-2.5 bg-raised/95 backdrop-blur-xl text-fg pl-4 pr-2 py-2.5 rounded-2xl shadow-2xl shadow-black/50 border border-berry/40 text-sm anim-pop"
        >
          <CheckCircle2 className="w-[18px] h-[18px] text-berry shrink-0 mt-0.5" />
          <div className="min-w-0 flex-1">
            <p className="font-semibold">Connection request accepted!</p>
            <p className="mt-0.5 text-xs leading-snug text-muted">{acceptedAlert.name ?? 'Someone'} accepted your connection request. You can now start chatting on QUEERSPACE.</p>
          </div>
          <button type="button" onClick={() => { setSignalsOpenPairId(acceptedAlert.pairId); handleNavigate('signals'); }} className="shrink-0 rounded-full bg-berry px-3.5 py-1.5 text-xs font-semibold text-ink hover:brightness-110">Chat</button>
          <button type="button" onClick={() => setAcceptedAlert(null)} aria-label="Dismiss" className="shrink-0 rounded-full px-2 py-1 text-muted hover:text-fg">✕</button>
        </div>
      )}

      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className="fixed z-[60] left-1/2 -translate-x-1/2 top-[calc(env(safe-area-inset-top)+0.75rem)] w-[calc(100%-2rem)] max-w-sm flex items-start gap-2.5 bg-raised/95 backdrop-blur-xl text-fg px-4 py-3 rounded-2xl shadow-2xl shadow-black/50 border border-line text-sm anim-pop"
        >
          <CheckCircle2 className="w-[18px] h-[18px] text-berry shrink-0 mt-px" />
          <span>{toastMessage}</span>
        </div>
      )}

      {showChrome && (
        <Header
          onNavigate={handleNavigate}
          currentView={currentView}
          isSoundMuted={isSoundMuted}
          onToggleSound={handleToggleSound}
          onOpenProfile={openOwnProfile}
          onCreateAccount={() => setCreateAccountOpen(true)}
          onOpenSettings={() => setSettingsOpen(true)}
          onOpenWhatsNew={() => setWhatsNewOpen(true)}
          onOpenInfo={(modal) => setActiveInfoModal(modal)}
          onOpenSupport={openSupport}
          onOpenAbout={openAbout}
          hasSupportReply={supportUnread > 0}
          supportUnreadCount={supportUnread}
          hasUnreadUpdates={hasUnreadUpdates}
          profile={userPrefs}
          badges={{ signals: signalsBadge, unsaid: echoNotifs.unread }}
        />
      )}

      <main className="relative flex-1 flex flex-col">
        {suspended && <SuspendedNotice onContact={openSupport} />}
        {currentView === 'home' && (
          <>
            <Hero
              onStartChat={() => handleOpenSetup('quick')}
              onCustomMatch={() => handleOpenSetup('custom')}
              onOpenPublicRoom={() => handleNavigate('public')}
              onOpenCommunity={() => handleNavigate('community')}
              onOpenUnsaid={() => handleNavigate('unsaid')}
              onOpenAtlas={openAtlas}
            />
            <SafetySection onOpenGuidelinesModal={() => setActiveInfoModal('guidelines')} />
            <InstallPrompt />
          </>
        )}

        {currentView === 'searching' && (
          <SearchingState
            mode={setupInitialMode}
            prefs={matchPrefsForMode(userPrefs, setupInitialMode)}
            blockedPartnerIds={blockedPartnerIds}
            onCancel={() => setCurrentView('home')}
            onMatched={({ partner, convId }) => {
              setActivePartner(partner);
              setActiveConvId(convId);
              setCurrentView('chat');
            }}
          />
        )}

        {currentView === 'chat' && activePartner && (
          <ChatView
            partner={activePartner}
            conversationId={activeConvId ?? undefined}
            userPrefs={userPrefs}
            isSoundMuted={isSoundMuted}
            onToggleSound={handleToggleSound}
            onNextMatch={handleNextMatch}
            onLeaveChat={handleLeaveChat}
            onBlockAndReport={handleBlockAndReport}
            onOpenSetup={() => handleOpenSetup('custom')}
            onOpenDonationModal={() => setDonationModalOpen(true)}
          />
        )}

        {currentView === 'public' && (
          <PublicRoomView
            userPrefs={userPrefs}
            isSoundMuted={isSoundMuted}
            onOpenDonationModal={() => setDonationModalOpen(true)}
          />
        )}

        {currentView === 'unsaid' && <UnsaidView replyNotices={echoNotices} notifications={echoNotifs} />}

        {currentView === 'community' && <CommunityFeedView userPrefs={userPrefs} blockedPartnerIds={blockedPartnerIds} nsfwPreference={nsfwPreference} onOpenSettings={() => setSettingsOpen(true)} onBlockMember={handleBlockMember} onViewRequests={() => { setSignalsStartSection('requests'); handleNavigate('signals'); }} focusPostId={focusPostId} onCloseFocus={closePost} />}

        {currentView === 'signals' && <SignalsView inbox={signalsInbox} isSoundMuted={isSoundMuted} initialPairId={signalsResumePairId} onConversationState={({ openPairId, visible }) => { setSignalsResumePairId(openPairId); setSignalsChatVisible(visible); }} requestedPairId={signalsOpenPairId} onRequestedPairHandled={() => setSignalsOpenPairId(null)} initialSection={signalsStartSection} onInitialSectionHandled={() => setSignalsStartSection('inbox')} onBlockMember={handleBlockMember} nsfwPreference={nsfwPreference} onOpenSettings={() => setSettingsOpen(true)} />}

        {currentView === 'about' && <AboutDeveloperPage onBack={closeAbout} />}

        {currentView === 'atlas' && (
          <Suspense fallback={<div role="status" className="flex flex-1 items-center justify-center text-sm text-muted">Opening ATLAS…</div>}>
            <AtlasPage memberName={userPrefs.displayName} />
          </Suspense>
        )}
      </main>

      {showChrome && currentView !== 'public' && (
        <Footer
          onOpenModal={(modal) => setActiveInfoModal(modal)}
          onOpenSupport={openSupport}
          onOpenAbout={openAbout}
          onOpenWhatsNew={() => setWhatsNewOpen(true)}
          hasUnreadUpdates={hasUnreadUpdates}
          hasSupportReply={supportUnread > 0}
          supportUnreadCount={supportUnread}
          className="hidden desk:block"
        />
      )}

      {showChrome && <BottomNavigation currentView={currentView} onNavigate={handleNavigate} badges={{ signals: signalsBadge, unsaid: echoNotifs.unread }} />}

      {setupModalOpen && (
        <MatchSetupModal
          initialMode={setupInitialMode}
          currentPrefs={userPrefs}
          onClose={() => setSetupModalOpen(false)}
          onStartMatching={handleStartMatching}
          onEditProfile={() => {
            setSetupModalOpen(false);
            setProfileEditOpen(true);
          }}
        />
      )}

      {profileEditOpen && !ageGateOpen && !ageRestricted && (
        <ProfileEditorSheet currentPrefs={userPrefs} onClose={() => setProfileEditOpen(false)} onSave={handleSaveProfile} />
      )}

      {createAccountOpen && !ageGateOpen && !ageRestricted && (
        <CreateAccountSheet pseudonym={userPrefs.displayName} onClose={() => setCreateAccountOpen(false)}
          onCreated={() => { setCreateAccountOpen(false); showToast('Your account is ready. Sign in with your username and password on any device.'); }} />
      )}

      <DonationModal isOpen={donationModalOpen} onClose={() => setDonationModalOpen(false)} />

      {settingsOpen && (
        <AppearanceSettingsModal
          theme={theme}
          onChangeTheme={setTheme}
          fontSize={fontSize}
          onChangeFontSize={chooseFontSize}
          nsfwPreference={nsfwPreference}
          onChangeNsfwPreference={chooseNsfwPreference}
          hasUnreadUpdates={hasUnreadUpdates}
          onOpenWhatsNew={() => { setSettingsOpen(false); setWhatsNewOpen(true); }}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {whatsNewOpen && <WhatsNewSheet onClose={() => setWhatsNewOpen(false)} onChanged={refreshUnreadUpdates} />}

      <InfoModals activeModal={activeInfoModal} onClose={() => setActiveInfoModal(null)} onOpenSupport={openSupport} />

      {supportOpen && (
        <SupportChat
          userPrefs={userPrefs}
          onClose={() => { supportOpenRef.current = false; setSupportOpen(false); }}
          onOpenSuggestions={() => {
            supportOpenRef.current = false;
            setSupportOpen(false);
            setActiveInfoModal('contact');
          }}
        />
      )}

      {profileMemberId && !ageGateOpen && !ageRestricted && (
        <ProfilePage
          key={profileMemberId}
          memberId={profileMemberId}
          selfId={auth?.currentUser?.uid ?? null}
          userPrefs={userPrefs}
          nsfwPreference={nsfwPreference}
          onClose={closeProfile}
          onOpenConversation={(conversationId) => { closeProfile(); setSignalsOpenPairId(conversationId); handleNavigate('signals'); }}
          onOpenRequests={() => { closeProfile(); setSignalsStartSection('requests'); handleNavigate('signals'); }}
          onEditProfile={() => { closeProfile(); setProfileEditOpen(true); }}
          onOpenProfileSettings={openProfileSettings}
          onBlockMember={handleBlockMember}
          onOpenSettings={() => setSettingsOpen(true)}
        />
      )}

      {profileSettingsOpen && profileMemberId && !ageGateOpen && !ageRestricted && (
        <ProfileSettingsPage
          userPrefs={userPrefs}
          onClose={closeProfileSettings}
          onEditProfile={() => { leaveProfileFromSettings(); setProfileEditOpen(true); }}
          onEditPreferences={() => { leaveProfileFromSettings(); setSetupInitialMode('custom'); setSetupModalOpen(true); }}
          onSaveBackground={handleSaveBackground}
          onOpenAppAppearance={() => setSettingsOpen(true)}
          onOpenSupport={openSupport}
        />
      )}
    </div>
    </ProfileNavProvider>
  );
}

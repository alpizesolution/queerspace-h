import React from 'react';
import { Check } from 'lucide-react';
import { Sheet } from './Sheet.tsx';
import { SuggestionForm } from './SuggestionForm.tsx';

type InfoModal = 'about' | 'faq' | 'guidelines' | 'privacy' | 'terms' | 'contact';

interface InfoModalsProps {
  activeModal: InfoModal | null;
  onClose: () => void;
  onOpenSupport: () => void;
}

const CONTACT_EMAIL = 'info.queerspaceph@gmail.com';

const TITLES: Record<InfoModal, string> = {
  about: 'About QUEERSPACE PH',
  faq: 'FAQ',
  guidelines: 'Community Guidelines',
  privacy: 'Privacy & Anonymity',
  terms: 'Terms of Service',
  contact: 'Suggestions & Contact',
};

const Strong: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <strong className="font-semibold text-fg">{children}</strong>
);

const FAQS: { q: string; a: React.ReactNode }[] = [
  {
    q: 'How do I change my name or avatar?',
    a: (
      <>
        Tap the <Strong>menu</Strong> at the top right, tap your name (<Strong>My profile</Strong>), then{' '}
        <Strong>Edit profile</Strong>. Type a new name or tap the dice for a random pseudonym, tap the avatar
        to shuffle it, then <Strong>Save profile</Strong>. Your new name shows on what you post from then on;
        older posts keep the name they were posted with.
      </>
    ),
  },
  {
    q: 'How does 1-on-1 chat work?',
    a: (
      <>
        Tap <Strong>Find Your Star</Strong> and we'll pair you with someone who's online right now. Swipe a
        message right to reply, or tap it to react. Tap <Strong>Next star</Strong> to skip. Chats end when
        either of you leaves. To keep in touch, <Strong>send a Signal</Strong> while you're chatting; they
        choose whether to accept.
      </>
    ),
  },
  {
    q: 'What is Galaxy?',
    a: (
      <>
        <Strong>Galaxy</Strong> is the public room, where everyone there can see what you write, so be kind.
        Send messages or GIFs, swipe a message right to reply, or tap it to react. Your name and avatar appear
        with your messages.
      </>
    ),
  },
  {
    q: 'What are Signals and where is my inbox?',
    a: (
      <>
        Signals are your private connections. Tap the <Strong>Inbox</Strong> icon at the top to see requests
        and conversations. Besides text, you can send photos, GIFs, stickers, Comfort Cards, tests and Two
        Truths and a Lie.
      </>
    ),
  },
  {
    q: 'How do photos in Signals work?',
    a: (
      <>
        Tap the photo button, choose a JPEG, PNG or WebP picture, and pick <Strong>3, 5 or 8 seconds</Strong>.
        The other person can open it once, for that long. Unopened photos expire after 24 hours. We can't
        fully prevent screenshots or someone photographing their screen, so only send what you're comfortable
        with.
      </>
    ),
  },
  {
    q: 'How do I post in Cosmos?',
    a: (
      <>
        Open <Strong>Cosmos</Strong>, tap <Strong>New post</Strong>, and choose <Strong>Community</Strong> or{' '}
        <Strong>Looking For</Strong>. Add a title, your message, a category and up to 4 tags, then{' '}
        <Strong>Post</Strong>. You can post once every 30 seconds (once a minute in Looking For) and delete
        your own posts. On a Looking For post, others can send you a connection Signal.
      </>
    ),
  },
  {
    q: 'What is Echoes? Can people see who wrote it?',
    a: (
      <>
        Echoes is for things you can't say out loud. Tap <Strong>Write an Echo</Strong>, pick a category such
        as Confession, Vent or Need Advice, then <Strong>Let it out</Strong>. No name or avatar is shown,
        including on replies. Some categories allow replies; others allow reactions only. You can post once a
        minute. Links, @handles and phone numbers are blocked. Echoes stay until you delete them or moderation
        removes them.
      </>
    ),
  },
  {
    q: 'What is Atlas?',
    a: (
      <>
        <Strong>Atlas</Strong> is a shared map of memories. Tap <Strong>New memory</Strong>, choose a spot,
        add a few words, a date and an optional photo, and post with your profile or anonymously. Memories are
        public, and the location is rounded to about 1 km.
      </>
    ),
  },
  {
    q: 'Do I need an account?',
    a: (
      <>
        No. You can use QUEERSPACE as a guest, with no login. A guest profile stays with this browser and may not be available on another
        device. To reach your profile from another device, create an account in <Strong>Settings</Strong>: a permanent username and a password.
        Your username is only for signing in; other members see your pseudonym. If you forget your password, there is currently no way to
        reset it. <Strong>Signing out</Strong> as a guest removes your profile from this device, and it can't be brought back.
      </>
    ),
  },
  {
    q: 'Someone made me uncomfortable. What do I do?',
    a: (
      <>
        In a 1-on-1 chat, tap the <Strong>shield</Strong> to report and block; they can't match with you
        again. On a member's profile, use <Strong>⋯</Strong> to report or block. You can also report posts and
        Echoes. You can reach our team through <Strong>Chat with us</Strong> in the menu.
      </>
    ),
  },
  {
    q: 'Can I send a picture to the support team?',
    a: (
      <>
        Yes. In <Strong>Chat with us</Strong>, tap the attach button. These pictures have no timer and stay in
        the support conversation.
      </>
    ),
  },
  {
    q: 'Can I install it like an app?',
    a: (
      <>
        Yes. On iPhone, open it in Safari, tap Share, then <Strong>Add to Home Screen</Strong>. On Android,
        tap <Strong>Install</Strong> when it's offered, or use the browser menu.
      </>
    ),
  },
];

export const InfoModals: React.FC<InfoModalsProps> = ({ activeModal, onClose, onOpenSupport }) => {
  if (!activeModal) return null;

  return (
    <Sheet
      title={TITLES[activeModal]}
      onClose={onClose}
      size="lg"
      footer={
        <div className="flex justify-end">
          <button onClick={onClose} className="btn btn-secondary w-full sm:w-auto">
            Done
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        {activeModal === 'about' && (
          <>
            <p>
              <Strong>QUEERSPACE PH</Strong> is a sapphic space for women to find meaningful, unexpected
              connections. Your space. Your people. Your possibilities.
            </p>
            <p>
              Unlike generic anonymous chat sites, it's built around mutual comfort, curiosity and
              emotional safety.
            </p>
            <ul className="space-y-2">
              {[
                'Conversation-first, no account barriers.',
                'No invasive tracking or algorithmic pressure.',
                'Leave, skip, block or report at any moment.',
              ].map((t) => (
                <li key={t} className="flex gap-2.5">
                  <Check className="w-4 h-4 text-berry shrink-0 mt-0.5" />
                  <span>{t}</span>
                </li>
              ))}
            </ul>
          </>
        )}

        {activeModal === 'faq' && (
          <div className="space-y-2">
            {FAQS.map(({ q, a }, i) => (
              <details key={q} open={i === 0} className="group card bg-raised/40 px-4 py-3 [&_summary::-webkit-details-marker]:hidden">
                <summary className="flex items-center justify-between gap-3 cursor-pointer list-none text-[length:calc(14px_*_var(--fs,1))] font-semibold text-fg">
                  {q}
                  <span aria-hidden="true" className="text-berry text-lg leading-none transition-transform group-open:rotate-45">
                    +
                  </span>
                </summary>
                <p className="mt-2 text-[length:calc(13.5px_*_var(--fs,1))] leading-relaxed">{a}</p>
              </details>
            ))}
            <p className="pt-2 text-[length:calc(13px_*_var(--fs,1))]">
              Still stuck?{' '}
              <button onClick={onOpenSupport} className="text-berry font-medium hover:text-berry-hover cursor-pointer">
                Chat with us
              </button>{' '}
              and we'll help.
            </p>
          </div>
        )}

        {activeModal === 'guidelines' && (
          <>
            <p>To keep this a warm and safe space, everyone agrees to:</p>
            <ul className="space-y-3">
              {[
                ['Respect the sapphic space.', 'For women and eligible sapphic people only. Men and bad-faith impostors are barred.'],
                ['Zero tolerance for harassment.', 'Hate speech, transphobia, racism or sexual harassment lead to permanent bans.'],
                ['Consent and boundaries.', 'No unsolicited explicit messages or pushing for private contacts.'],
                ['18+ only.', 'All users must be at least 18 years old.'],
              ].map(([title, text]) => (
                <li key={title} className="flex gap-2.5">
                  <Check className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  <span>
                    <Strong>{title}</Strong> {text}
                  </span>
                </li>
              ))}
            </ul>
            <p className="text-[length:calc(13px_*_var(--fs,1))]">
              In a chat, tap the shield icon to report and block. It ends the conversation immediately.
            </p>
          </>
        )}

        {activeModal === 'privacy' && (
          <ul className="space-y-3">
            <li>
              <Strong>No registration.</Strong> We don't ask for phone numbers, real names or emails. You
              get an anonymous ID automatically.
            </li>
            <li>
              <Strong>Session storage.</Strong> Your anonymous session lives in this browser. Clearing site
              data or switching devices starts a new one.
            </li>
            <li>
              <Strong>Ephemeral chats.</Strong> 1-on-1 conversations end when either person leaves or
              blocks.
            </li>
            <li>
              <Strong>Anonymous analytics.</Strong> We count visits and which sections are used, through Google
              Analytics. It never sees your chats or posts.
            </li>
            <li>
              <Strong>Stay safe.</Strong> Never share financial details, your home address or passwords
              with strangers.
            </li>
          </ul>
        )}

        {activeModal === 'terms' && (
          <>
            <p>
              By using QUEERSPACE, you affirm that you are at least 18 and identify as a woman or
              non-binary person in the sapphic / women-loving-women community.
            </p>
            <p>
              You agree not to use the service for scraping, spam, impersonation, commercial solicitation
              or anything unlawful. We may restrict access for anyone who endangers the community.
            </p>
          </>
        )}

        {activeModal === 'contact' && (
          <>
            <p>Got an idea, spotted a bug, or something feels unsafe? Tell us.</p>
            <SuggestionForm />
            <p className="pt-2">
              Need a reply?{' '}
              <button onClick={onOpenSupport} className="text-berry font-medium hover:text-berry-hover cursor-pointer">
                Chat with the team
              </button>
              , or email us for anything longer.
            </p>
            <dl className="card divide-y divide-line text-[length:calc(13px_*_var(--fs,1))]">
              <div className="flex justify-between gap-4 px-4 py-3">
                <dt>Email</dt>
                <dd className="text-right min-w-0">
                  <a
                    href={`mailto:${CONTACT_EMAIL}`}
                    className="text-berry hover:text-berry-hover font-medium break-all"
                  >
                    {CONTACT_EMAIL}
                  </a>
                </dd>
              </div>
              <div className="flex justify-between gap-4 px-4 py-3">
                <dt>Response time</dt>
                <dd className="text-fg font-medium text-right">Usually within 24 hours</dd>
              </div>
            </dl>
          </>
        )}
      </div>
    </Sheet>
  );
};

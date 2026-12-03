import React from 'react';

/** Where each faint star sits (percent of the stage), how big, and when it twinkles. Fixed, so the sky is the same on every visit. */
const STARS: ReadonlyArray<{ x: number; y: number; size: number; delay: number; length: number }> = [
  { x: 8, y: 14, size: 2, delay: 0, length: 4.2 },
  { x: 17, y: 72, size: 1, delay: 1.1, length: 5.1 },
  { x: 23, y: 33, size: 1.5, delay: 2.4, length: 3.8 },
  { x: 31, y: 86, size: 2, delay: 0.6, length: 4.8 },
  { x: 38, y: 11, size: 1, delay: 3.1, length: 5.4 },
  { x: 46, y: 62, size: 1, delay: 1.8, length: 4.4 },
  { x: 54, y: 90, size: 1.5, delay: 2.9, length: 3.9 },
  { x: 61, y: 18, size: 2, delay: 0.3, length: 5 },
  { x: 69, y: 76, size: 1, delay: 2.2, length: 4.1 },
  { x: 76, y: 41, size: 1.5, delay: 1.4, length: 5.3 },
  { x: 83, y: 9, size: 1, delay: 3.4, length: 4.6 },
  { x: 88, y: 64, size: 2, delay: 0.9, length: 3.7 },
  { x: 93, y: 28, size: 1, delay: 2.6, length: 5.2 },
  { x: 12, y: 50, size: 1, delay: 3.8, length: 4.3 },
  { x: 72, y: 93, size: 1, delay: 1.7, length: 4.9 },
];

/**
 * The calm stand-in for the map while it is switched off (utils/atlasAvailability.ts). It is meant to feel like part of the app, not an
 * error: no codes, no technical wording, and nothing about why. It fills the same box the map would, so the page around it does not move.
 */
export const AtlasOffline: React.FC = () => (
  <div data-testid="atlas-offline" role="status" className="atlas-offline absolute inset-0 flex items-center justify-center overflow-hidden px-6 text-center">
    <div className="atlas-offline-glow" aria-hidden="true" />
    <div className="pointer-events-none absolute inset-0" aria-hidden="true">
      {STARS.map((star, i) => (
        <span
          key={i}
          className="atlas-offline-star"
          style={{ left: `${star.x}%`, top: `${star.y}%`, width: star.size, height: star.size, animationDelay: `${star.delay}s`, animationDuration: `${star.length}s` }}
        />
      ))}
    </div>
    <div className="relative max-w-md">
      <p aria-hidden="true" className="atlas-offline-emblem mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full border border-line-strong bg-raised/70 text-[length:calc(26px_*_var(--fs,1))] shadow-[0_0_32px_rgb(224_123_184_/_0.22)]">
        🌌
      </p>
      <h2 className="font-serif text-[length:calc(22px_*_var(--fs,1))] font-semibold leading-snug text-fg sm:text-[length:calc(26px_*_var(--fs,1))]">
        This corner of the universe is temporarily offline
      </h2>
      <p className="mt-3 text-[length:calc(15px_*_var(--fs,1))] leading-relaxed text-muted">
        Our cosmic map is undergoing a little stardust maintenance. <span aria-hidden="true">✨</span>
      </p>
      <p className="mt-2 text-[length:calc(15px_*_var(--fs,1))] leading-relaxed text-muted">Your memories are safe among the stars — this space will be back soon.</p>
      <p className="mt-5 font-serif text-[length:calc(16px_*_var(--fs,1))] italic text-lavender">
        See you among the stars. <span aria-hidden="true">💜</span>
      </p>
    </div>
  </div>
);

export default AtlasOffline;

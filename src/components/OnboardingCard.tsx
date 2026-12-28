// First-run landing card (and the explainer the persistent "?" reopens). A newcomer
// sees what Yapoleon's Court IS and how a turn works, plus a sample verdict card,
// before the first greeting/demand. Shown once (a localStorage flag), reopenable any
// time from the round screen's "?" affordance.

import { useEffect, useState } from 'react';

interface OnboardingCardProps {
  onDismiss: () => void;
  /** "first-run" (Enter copy) vs "reopened" from the "?" (Back copy). */
  mode?: 'first-run' | 'reopened';
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

// The three things a newcomer needs: the premise, the action, the win condition.
const STEPS = [
  'Each day, Yapoleon — a haughty AI emperor — makes one demand of his court.',
  'Write a single witty reply. His taste is the only judge: the sharper your line, the more he thaws.',
  'You get 3 tries to raise his favor to 100. Win it, and his verdict is yours to screenshot and share.',
];

const DEMAND =
  '“Admiration poured by the bucket is worth what a bucket is worth. Make him believe it was EARNED.”';
const REPLY =
  '“One thimble of praise, Majesty, and a reason: your last edict saved my shop a day’s work.”';
const VERDICT =
  '“At last, a subject who measures before he pours. The thimble will do.”';

export default function OnboardingCard({ onDismiss, mode = 'first-run' }: OnboardingCardProps) {
  const [shown, setShown] = useState(false);
  const [reduceMotion, setReduceMotion] = useState(false);

  useEffect(() => {
    const reduce = prefersReducedMotion();
    setReduceMotion(reduce);
    if (reduce) {
      setShown(true);
      return;
    }
    const id = window.setTimeout(() => setShown(true), 20);
    return () => window.clearTimeout(id);
  }, []);

  const heading = mode === 'reopened' ? 'How to win his favor' : 'Charm an AI emperor in three lines.';

  return (
    <section
      role="dialog"
      aria-modal="true"
      aria-label="How to play Yapoleon's Court"
      className={`court-landing${shown ? ' is-shown' : ''}`}
      style={{ transition: reduceMotion ? 'none' : undefined }}
    >
      <header className="court-landing__topbar">
        <div className="court-landing__brand">
          <img
            className="court-landing__mark"
            src="/icon-512.png"
            alt=""
            width={48}
            height={48}
            draggable={false}
          />
          <div>
            <p className="court-landing__name">Yapoleon&rsquo;s Court</p>
            <p className="court-landing__kicker">The daily game of wit</p>
          </div>
        </div>
        <p className="court-landing__maker">
          A <a href="https://midnightdev.dev">MidnightDev</a> game
        </p>
      </header>

      <div className="court-landing__grid">
        <div className="court-landing__hero">
          <p className="court-landing__eyebrow">Today&rsquo;s demand is waiting</p>
          <h1 className="court-landing__title">{heading}</h1>
          <p className="court-landing__lede">
            Every day Yapoleon makes one demand of his court. Write one witty reply. His
            taste is the only judge.
          </p>

          <ol className="court-landing__steps">
            {STEPS.map((step, i) => (
              <li key={i}>
                <span className="court-landing__step-num" aria-hidden="true">
                  {i + 1}
                </span>
                <span>{step}</span>
              </li>
            ))}
          </ol>

          <div className="court-landing__actions">
            <button type="button" onClick={onDismiss} className="court-landing__cta">
              {mode === 'reopened' ? 'Back to the court' : 'Enter the court'}{' '}
              <span aria-hidden="true">→</span>
            </button>
            <p className="court-landing__micro">Free to play · no signup · about a minute</p>
          </div>
        </div>

        <aside className="verdict-card" aria-label="Example verdict card">
          <div className="verdict-card__top">
            <p className="verdict-card__label">Example verdict</p>
            <p className="verdict-card__seal">Yapoleon&rsquo;s Court</p>
          </div>

          <p className="verdict-card__caption">The Emperor&rsquo;s demand</p>
          <p className="verdict-card__demand">{DEMAND}</p>

          <p className="verdict-card__caption">Your reply</p>
          <p className="verdict-card__reply">{REPLY}</p>

          <div className="verdict-card__meter">
            <div className="verdict-card__meter-head">
              <span>Favor</span>
              <span>
                <strong>62</strong>
                <span className="verdict-card__of"> / 100</span>
                <span className="verdict-card__delta">+41 this turn</span>
              </span>
            </div>
            <div
              className="verdict-card__track"
              role="progressbar"
              aria-label="Example favor"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={62}
            >
              <div className="verdict-card__fill" style={{ width: '62%' }} />
            </div>
          </div>

          <div className="verdict-card__reaction">
            <p className="verdict-card__caption">The verdict</p>
            <p className="verdict-card__verdict">{VERDICT}</p>
          </div>
        </aside>
      </div>
    </section>
  );
}

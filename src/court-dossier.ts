// Client greeting layer (MEM-01/03). Fetches the pre-round greeting and defensively
// parses it into a GreetingPayload. The defining rule: this NEVER throws into the round —
// a non-200, a network error, or a malformed shape RESOLVES to `null` (no greeting beat),
// so the round always opens exactly as it does today (Pitfall 6).
//
// The greeting is built from round results only. It never quotes the player: the server
// does not keep what they typed (public/privacy.html).

import { API_BASE } from './config';
import { getToken } from './court-identity';
import { trackEvent } from './gemini-client';

// ── Greeting payload (per round open). ──
export interface GreetingPayload {
  variant: 'returning' | 'coldstart' | 'winback';
  eyebrow?: string;        // rank/streak texture tag, e.g. "3-DAY STREAK" — navy Label, never gold
  line: string;            // the in-voice greeting (Display) — ALWAYS present
}

// Defensive parse: returns a clean GreetingPayload or null.
function parseGreeting(data: unknown): GreetingPayload | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  const variant = d.variant;
  if (variant !== 'returning' && variant !== 'coldstart' && variant !== 'winback') return null;
  const line = typeof d.line === 'string' ? d.line.trim() : '';
  if (!line) return null;
  const eyebrow = typeof d.eyebrow === 'string' && d.eyebrow.trim() ? d.eyebrow : undefined;

  return { variant, line, eyebrow };
}

/**
 * Fetch the pre-round greeting. Attaches the bearer token, POSTs /api/court-greeting,
 * and parses defensively. RESOLVES to null (never throws) on a non-200, a network error,
 * or a bad shape — the caller treats null as "no greeting beat" and opens the round.
 */
export async function fetchGreeting(): Promise<GreetingPayload | null> {
  try {
    const token = getToken();
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;

    const res = await fetch(`${API_BASE}/api/court-greeting`, { method: 'POST', headers });
    if (!res.ok) return null; // any non-200 ⇒ silent skip (the greeting is additive)

    const data = await res.json().catch(() => null);
    const greeting = parseGreeting(data);
    if (!greeting) return null;

    // Activation telemetry: greeting shown.
    trackEvent('court_greeting_shown', { variant: greeting.variant });

    return greeting;
  } catch {
    return null; // network/parse failure ⇒ silent skip, never throw into the round
  }
}

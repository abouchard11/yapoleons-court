// The greeting before a round. Bearer token → court_players by token → the player's last
// finished round in court_rounds → a fixed line: one for a stranger, one for a returning
// player. The label above it shows a streak, or marks more than a week away.
//
// It works from round results only. The words a player typed are never saved
// (public/privacy.html), so there is no earlier line to quote and no model call to make.
//
// Pure prelude: the greeting NEVER reads or writes favor / the rubric / the axis-weights /
// the demand / the starting favor (the HARD INVARIANT, D-01). It fires ONCE per round
// open, and a hard failure returns non-200 so the client skips the beat entirely.
//
// Composes api/court-can-play.js (the bearer→player_id read + the live win-streak
// derivation).

import { createClient } from '@supabase/supabase-js';
import { originAllowed, setCorsHeaders } from './_cors.js';

const WINBACK_MS = 7 * 24 * 60 * 60 * 1000;   // ~7 days quiet → the "former face" variant
const COLD_START_LINE = 'A stranger at court. You have no name here yet — earn one.';
const STANDING_ONLY_LINE = 'You again. We shall see if today improves my opinion.';

let _sb = null;
function getSupabaseClient() {
  if (_sb) return _sb;
  _sb = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
  return _sb;
}

function extractBearerToken(req) {
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Bearer ')) return null;
  return auth.slice(7).trim() || null;
}

// Live win-streak (texture only, never a score). Mirrors court-can-play.js: consecutive
// WON days counted DOWN from the most-recent WON day, scoped strictly to player.id (V4).
async function deriveWinStreak(sb, playerId) {
  const { data: wonDays } = await sb
    .from('court_rounds')
    .select('day, outcome')
    .eq('player_id', playerId)
    .eq('outcome', 'won')
    .order('day', { ascending: false });
  let streak = 0;
  if (wonDays && wonDays.length) {
    let expected = wonDays[0].day;
    for (const r of wonDays) {
      if (r.day === expected) { streak++; expected--; } else break;
    }
  }
  return streak;
}

// The eyebrow texture — navy in the UI, NEVER gold, never a 0-100 bar (it reuses the
// EndState "N-day streak" idiom, which is clearly not the favor number).
function buildEyebrow(streak, variant) {
  if (streak > 0) return `${streak}-DAY STREAK`;
  if (variant === 'winback') return 'A FORMER FACE';
  return 'IN HIS COURT';
}

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    setCorsHeaders(req, res);
    res.status(204).end();
    return;
  }
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }
  if (!originAllowed(req)) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }
  setCorsHeaders(req, res);

  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    res.status(500).json({ error: 'Server is missing Supabase credentials' });
    return;
  }

  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Missing or malformed Authorization header' });
    return;
  }

  try {
    const sb = getSupabaseClient();

    // Resolve player STRICTLY from the bearer token — never a client-supplied id (anti-IDOR).
    const { data: player, error: playerErr } = await sb
      .from('court_players')
      .select('id')
      .eq('token', token)
      .maybeSingle();
    if (playerErr || !player) {
      res.status(401).json({ error: 'Invalid token' });
      return;
    }

    // The player's last finished round (scoped to player.id from the token). None ⇒ a
    // stranger: an abandoned round does not count as having been at court.
    const { data: lastRound, error: roundErr } = await sb
      .from('court_rounds')
      .select('updated_at')
      .eq('player_id', player.id)
      .neq('outcome', 'in_progress')
      .order('day', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (roundErr) throw new Error(roundErr.message); // a failed lookup is not a stranger
    if (!lastRound) {
      res.status(200).json({ variant: 'coldstart', line: COLD_START_LINE });
      return;
    }

    const streak = await deriveWinStreak(sb, player.id);
    const stale = Date.now() - Date.parse(lastRound.updated_at) > WINBACK_MS;
    const variant = stale ? 'winback' : 'returning';
    res.status(200).json({ variant, line: STANDING_ONLY_LINE, eyebrow: buildEyebrow(streak, variant) });
  } catch (err) {
    // Hard failure → non-200; the client treats any non-200 as "skip the greeting beat"
    // (the round opens exactly as it does today). Never an error UI for the greeting.
    res.status(500).json({ error: 'Internal error', detail: err.message });
  }
}

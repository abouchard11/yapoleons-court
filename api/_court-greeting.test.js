// ============================================================================
// court-greeting: a returning player is recognized from their round results alone.
//
// The greeting used to quote one of the player's earlier replies back at them, which
// meant keeping those replies. public/privacy.html says we do not, so the greeting now
// reads only the round results (finished or not, won or lost, and when).
//
// The fake database below still holds a saved reply from the old version. The handler
// must never ask for it, repeat it, or send it to the model.
//
// (The leading underscore keeps this file from being deployed as an endpoint.)
// ============================================================================

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const DAY_MS = 24 * 60 * 60 * 1000;
const OLD_REPLY = 'Marble cannot smirk, Sire.';

const state = {
  playerRow: null,
  rounds: [],   // this player's court_rounds rows
  roundsError: null, // set to make the court_rounds lookup fail
  tables: [],   // every table the handler asks for
};

function builder(table) {
  state.tables.push(table);
  const filters = [];
  let max = Infinity;
  const rows = () => {
    if (table === 'court_players') return state.playerRow ? [state.playerRow] : [];
    if (table === 'court_rounds') {
      return state.rounds.filter((r) => filters.every((f) => f(r))).sort((a, b) => b.day - a.day).slice(0, max);
    }
    if (table === 'court_dossier') {
      return [{
        player_id: 'player-1', shape_notes: ['marble', 'smirk'], last_seen_at: new Date().toISOString(),
        highlights: [{ quote: OLD_REPLY, turn_id: 'turn-1', context: 'the line that won him over', day: 1 }],
      }];
    }
    if (table === 'court_turns') return [{ id: 'turn-1', player_id: 'player-1', reply: OLD_REPLY }];
    return [];
  };
  const api = {
    select() { return api; },
    eq(col, val) { filters.push((r) => r[col] === val); return api; },
    neq(col, val) { filters.push((r) => r[col] !== val); return api; },
    order() { return api; },
    limit(n) { max = n; return api; },
    maybeSingle() {
      if (table === 'court_rounds' && state.roundsError) return Promise.resolve({ data: null, error: state.roundsError });
      return Promise.resolve({ data: rows()[0] ?? null, error: null });
    },
    then(onOk, onErr) { return Promise.resolve({ data: rows(), error: null }).then(onOk, onErr); },
  };
  return api;
}

vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: (table) => builder(table) }) }));

const { default: handler } = await import('./court-greeting.js');

const round = (day, outcome, daysAgo) => ({
  player_id: 'player-1', day, outcome, updated_at: new Date(Date.now() - daysAgo * DAY_MS).toISOString(),
});

async function greet() {
  const res = {
    statusCode: null, body: null,
    setHeader() {},
    status(c) { this.statusCode = c; return this; },
    json(p) { this.body = p; return this; },
    end() { return this; },
  };
  await handler({
    method: 'POST',
    headers: { origin: 'https://court.yapoleon.com', authorization: 'Bearer test-player-token' },
  }, res);
  return res;
}

describe('court-greeting: recognized by results, never by saved words', () => {
  const priorEnv = {};

  beforeEach(() => {
    for (const k of ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'GEMINI_API_KEY']) priorEnv[k] = process.env[k];
    process.env.SUPABASE_URL = 'https://test.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role';
    process.env.GEMINI_API_KEY = 'test-key'; // present, so a model call would be possible
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ candidates: [{ content: { parts: [{ text: '{"line":"A line from the model."}' }] } }] }),
    })));
    state.playerRow = { id: 'player-1' };
    state.rounds = [];
    state.roundsError = null;
    state.tables = [];
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    for (const [k, v] of Object.entries(priorEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('greets a player with no finished round as a stranger', async () => {
    state.rounds = [round(41, 'in_progress', 1)];
    const res = await greet();
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      variant: 'coldstart',
      line: 'A stranger at court. You have no name here yet — earn one.',
    });
  });

  it('greets a returning player by their standing, without quoting them', async () => {
    state.rounds = [round(41, 'won', 1), round(40, 'won', 2), round(38, 'won', 4)];
    const res = await greet();
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      variant: 'returning',
      line: 'You again. We shall see if today improves my opinion.',
      eyebrow: '2-DAY STREAK',
    });
  });

  it('marks a player who has been away more than a week', async () => {
    state.rounds = [round(33, 'lost', 8)];
    const res = await greet();
    expect(res.body).toMatchObject({ variant: 'winback', eyebrow: 'A FORMER FACE' });
  });

  it('never reads a saved reply and never calls the model', async () => {
    state.rounds = [round(41, 'won', 1)];
    const res = await greet();
    expect(JSON.stringify(res.body)).not.toContain(OLD_REPLY);
    expect([...new Set(state.tables)].sort()).toEqual(['court_players', 'court_rounds']);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('skips the greeting when the lookup fails, instead of calling a regular a stranger', async () => {
    state.rounds = [round(41, 'won', 1)];
    state.roundsError = { message: 'connection lost' };
    expect((await greet()).statusCode).toBe(500); // the client opens the round without a greeting
  });

  it('refuses an unknown token', async () => {
    state.playerRow = null;
    expect((await greet()).statusCode).toBe(401);
  });
});

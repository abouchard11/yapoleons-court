// ============================================================================
// The public pages and the server code must say the same thing about replies.
//
// public/privacy.html and public/terms.html tell players that the text of their replies
// is not stored in our database. The repository is public, so anyone can compare those
// pages with the code. These tests hold the two together: to start saving replies, the
// pages have to change first.
//
// The recorder and the greeting have their own behavior tests (court-record-round.test.js,
// _court-greeting.test.js). This file covers the wording, the judge, and any new endpoint.
//
// (The leading underscore keeps this file from being deployed as an endpoint.)
// ============================================================================

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const db = { tables: [], rows: [] }; // every table asked for, every row inserted
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from(table) {
      db.tables.push(table);
      return { insert(row) { db.rows.push(row); return Promise.resolve({ error: null }); } };
    },
  }),
}));
vi.mock('@vercel/functions', () => ({ waitUntil: () => {} }));

const { default: judge } = await import('./court-judge.js');

const API_DIR = fileURLToPath(new URL('.', import.meta.url));
const page = (name) => readFileSync(new URL(`../public/${name}`, import.meta.url), 'utf8');

describe('what the pages promise about replies', () => {
  it('privacy.html says replies are not stored in our database', () => {
    const privacy = page('privacy.html');
    expect(privacy).toContain('We do <strong>not</strong> store the text of your replies');
    expect(privacy).toContain('we do not save your reply text in our database after the round is scored');
  });

  it('privacy.html says the latest round, replies included, stays on the player\'s device', () => {
    // src/round.ts saveRound keeps it there so an unfinished round can be resumed.
    expect(page('privacy.html')).toContain('Your latest round, including the replies you typed');
  });

  it('terms.html makes the same promise', () => {
    expect(page('terms.html')).toContain('we do not store the text of your Submissions in our database after the round is scored');
  });
});

describe('what the server code does with replies', () => {
  const priorEnv = {};

  beforeEach(() => {
    for (const k of ['GEMINI_API_KEY', 'DEGRADE_MODE', 'COURT_TURN_SECRET', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']) {
      priorEnv[k] = process.env[k];
    }
    process.env.GEMINI_API_KEY = 'test-key';
    process.env.COURT_TURN_SECRET = 'test-turn-secret';
    process.env.SUPABASE_URL = 'https://test.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role';
    delete process.env.DEGRADE_MODE;
    db.tables = [];
    db.rows = [];
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    for (const [k, v] of Object.entries(priorEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('no endpoint reads or writes the two tables that used to hold replies', () => {
    const offenders = readdirSync(API_DIR)
      .filter((f) => f.endsWith('.js') && !f.endsWith('.test.js'))
      .filter((f) => /from\(\s*['"`]court_(turns|dossier)['"`]\s*\)/.test(readFileSync(API_DIR + f, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('the judge scores a reply and logs the call without the words', async () => {
    const reply = 'Marble cannot smirk, Sire.';
    const priorReply = 'Spare the statue and buy a mirror.';
    const reaction = 'He says marble cannot smirk, and marble agrees.';
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve({
        candidates: [{ content: { parts: [{ text: JSON.stringify({
          axisScores: { wit: 0.9, specificity: 0.6, audacity: 0.5, economy: 0.8, flattery: 0.1 },
          dominantAxis: 'wit',
          reaction,
        }) }] } }],
      }),
    })));

    const res = {
      statusCode: null, body: null,
      setHeader() {},
      status(c) { this.statusCode = c; return this; },
      json(p) { this.body = p; return this; },
      end() { return this; },
    };
    await judge({
      method: 'POST',
      headers: { origin: 'https://court.yapoleon.com', authorization: 'Bearer test-player-token' },
      body: { scene: 'Justify the statue I have not yet commissioned.', reply, priorReplies: [priorReply] },
    }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.reaction).toBe(reaction); // the real scoring path ran

    // The technical event log is the only thing the judge writes, and the only table it opens.
    await vi.waitFor(() => expect(db.rows).toHaveLength(1));
    expect(db.tables).toEqual(['court_observability_events']);
    const logged = JSON.stringify(db.rows);
    for (const words of [reply, priorReply, reaction]) expect(logged).not.toContain(words);
  });
});

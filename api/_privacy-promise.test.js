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

const API_DIR = fileURLToPath(new URL('.', import.meta.url));
const source = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const page = (name) => source(`public/${name}`);

describe('what the pages promise about replies', () => {
  it('privacy.html says replies are not stored in our database', () => {
    const privacy = page('privacy.html');
    expect(privacy).toContain('We do <strong>not</strong> store the text of your replies');
    expect(privacy).toContain('we do not save your reply text in our database after the round is scored');
  });

  it('privacy.html says the latest round, replies included, stays on the player\'s device', () => {
    // src/round.ts saveRound keeps it there so an unfinished round can be resumed.
    expect(page('privacy.html')).toContain('Your latest round is kept there too, including the replies you typed');
  });

  it('terms.html makes the same promise', () => {
    expect(page('terms.html')).toContain('we do not store the text of your Submissions in our database after the round is scored');
  });
});

describe('what the code does with replies', () => {
  // The words to look for. Each shows up in a reply, an earlier reply or the reaction to them.
  const REPLY = 'Quillfeather cannot smirk, Sire.';
  const PRIOR_REPLY = 'Buy a looking-glass instead.';
  const REACTION = 'He says Quillfeather cannot smirk, and the looking-glass agrees.';
  const PLAYER_WORDS = /quillfeather|smirk|looking.?glass/i;

  const ENV = {
    GEMINI_API_KEY: 'test-key',
    COURT_TURN_SECRET: 'test-turn-secret',
    SUPABASE_URL: 'https://test.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'test-service-role',
    ALERT_WEBHOOK_URL: 'https://alerts.test/hook',
  };
  const priorEnv = {};
  let judge;
  let google;  // what the model endpoint answers in this test
  let alerts;  // the owner alerts that went out

  beforeEach(async () => {
    for (const k of [...Object.keys(ENV), 'DEGRADE_MODE']) priorEnv[k] = process.env[k];
    Object.assign(process.env, ENV);
    delete process.env.DEGRADE_MODE;
    db.tables = [];
    db.rows = [];
    alerts = [];
    google = answers({ axisScores: { wit: 0.9, specificity: 0.6, audacity: 0.5, economy: 0.8, flattery: 0.1 }, dominantAxis: 'wit', reaction: REACTION });
    vi.stubGlobal('fetch', vi.fn((url) => {
      if (String(url).startsWith(ENV.ALERT_WEBHOOK_URL)) { alerts.push(decodeURIComponent(String(url))); return Promise.resolve({ ok: true }); }
      return Promise.resolve(google);
    }));
    vi.resetModules(); // the alert address and its cooldown live in the module
    ({ default: judge } = await import('./court-judge.js'));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    for (const [k, v] of Object.entries(priorEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  function answers(output) {
    const text = typeof output === 'string' ? output : JSON.stringify(output);
    return { ok: true, status: 200, json: () => Promise.resolve({ candidates: [{ content: { parts: [{ text }] } }] }) };
  }
  function refuses(status, code) {
    const message = `Invalid value at 'contents[0].parts[0].text', "${REPLY}"`;
    return { ok: false, status, json: () => Promise.resolve({ error: { code: status, status: code, message } }) };
  }

  async function judgeReply(reply = REPLY) {
    const res = {
      statusCode: null, body: null,
      setHeader() {},
      status(c) { this.statusCode = c; return this; },
      json(p) { this.body = p; return this; },
      end() { return this; },
    };
    const before = db.rows.length;
    await judge({
      method: 'POST',
      headers: { origin: 'https://court.yapoleon.com', authorization: 'Bearer test-player-token' },
      body: { scene: 'Justify the statue I have not yet commissioned.', reply, priorReplies: [PRIOR_REPLY] },
    }, res);
    await vi.waitFor(() => expect(db.rows).toHaveLength(before + 1));
    return res;
  }

  it('no endpoint reads or writes the two tables that used to hold replies', () => {
    const offenders = readdirSync(API_DIR)
      .filter((f) => f.endsWith('.js') && !f.endsWith('.test.js'))
      .filter((f) => /from\(\s*['"`]court_(turns|dossier)['"`]\s*\)/.test(readFileSync(API_DIR + f, 'utf8')));
    expect(offenders).toEqual([]);
  });

  // Every way a judged turn can end. The technical event log is the only thing the judge
  // writes, and none of the player's words may be in it.
  const endings = [
    ['is scored', () => {}, REPLY, 200, null],
    ['gets an answer that is not JSON', () => { google = answers(`He said: ${REPLY}`); }, REPLY, 502, 'judge_parse_error'],
    ['gets an answer without scores', () => { google = answers({ reaction: REACTION }); }, REPLY, 502, 'judge_schema_error'],
    ['is refused by Google with an error that repeats it', () => { google = refuses(400, 'INVALID_ARGUMENT'); }, REPLY, 502, 'upstream_judge_error'],
    ['hits the quota', () => { google = refuses(429, 'RESOURCE_EXHAUSTED'); }, REPLY, 429, 'judge_quota_exceeded'],
    ['crosses a red line', () => {}, 'i will kill you, Quillfeather', 200, 'moderation_flagged'],
    ['gets the cached answer', () => { process.env.DEGRADE_MODE = '1'; }, REPLY, 200, 'degraded'],
  ];
  it.each(endings)('logs none of the words when a reply %s', async (_name, arrange, reply, status, code) => {
    arrange();
    const res = await judgeReply(reply);
    expect([res.statusCode, db.rows[0].error_code]).toEqual([status, code]); // this ending really happened
    expect(db.tables).toEqual(['court_observability_events']);
    expect(JSON.stringify(db.rows)).not.toMatch(PLAYER_WORDS);
    if (status !== 200) expect(JSON.stringify(res.body)).not.toMatch(PLAYER_WORDS);
  });

  it('keeps the words out of the owner alert, and still says what went wrong', async () => {
    google = refuses(400, 'INVALID_ARGUMENT');
    await judgeReply();
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toContain('INVALID_ARGUMENT');
    expect(alerts[0]).not.toMatch(PLAYER_WORDS);
  });

  it('leaves the same log entry for two different replies, apart from the time', async () => {
    await judgeReply('Quillfeather cannot smirk, Sire.');
    await judgeReply('A rather longer answer about bridges, drums and the price of bronze.');
    const [first, second] = db.rows.map(({ created_at, latency_ms, ...rest }) => rest);
    expect(second).toEqual(first);
  });

  it('keeps analytics to usage events: no session recording and no page text', () => {
    // Yapoleon's reaction can quote the reply, so the text on the page counts too.
    const setup = source('src/main.tsx');
    expect(setup).toContain('disable_session_recording: true');
    expect(setup).toContain('mask_all_text: true');
  });
});

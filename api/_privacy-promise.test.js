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

  it('privacy.html lists what our database keeps for a player and for a round', () => {
    // court_players (court-anon.js, court-can-play.js) and court_rounds (court-record-round.js).
    const privacy = page('privacy.html');
    expect(privacy).toContain('a play token and a player ID');
    expect(privacy).toContain('with the time of your last visit');
    expect(privacy).toContain('your favor score, and the outcome (in progress, won or lost)');
  });

  it('privacy.html says what stays on the player\'s device, and until when', () => {
    // src/round.ts saveRound. Only a scored turn is saved, so a refused reply replaces nothing.
    const privacy = page('privacy.html');
    expect(privacy).toContain('the replies you typed and Yapoleon\'s reactions, so you can pick up where you left off');
    expect(privacy).toContain('until the first scored turn of a later round replaces it');
  });

  it('privacy.html says a round\'s earlier replies are sent to our server again', () => {
    // src/RoundScreen.tsx: priorReplies to the judge, transcriptPayload to the recorder.
    expect(page('privacy.html')).toContain('sends our server the replies you already gave in that round');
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

  async function judgeReply(reply = REPLY, priorReplies = [PRIOR_REPLY]) {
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
      body: { scene: 'Justify the statue I have not yet commissioned.', reply, priorReplies },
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
    await judgeReply('Quillfeather cannot smirk, Sire.', ['Buy a looking-glass instead.']);
    await judgeReply('A longer answer about bridges, drums and the price of bronze.', ['Rome had better taste.', 'So did I.']);
    const [first, second] = db.rows.map(({ created_at, latency_ms, ...rest }) => rest);
    expect(second).toEqual(first);
  });

  it('puts only the fields listed here in the events the game sends to analytics', () => {
    // As written in the code. Before adding one, check it against the Analytics section of
    // public/privacy.html. A number or a category is the most it may say about a reply.
    // trackEvent itself adds app_platform to each event; the clicks and page views that
    // PostHog records by itself are covered by the next test.
    const src = fileURLToPath(new URL('../src/', import.meta.url));
    const code = readdirSync(src, { recursive: true })
      .filter((f) => /\.tsx?$/.test(f) && !f.includes('.test.'))
      .map((f) => readFileSync(src + f, 'utf8')).join('\n');
    const events = [...code.matchAll(/trackEvent\('(\w+)', \{([^{}]*)\}\)/g)]
      .map(([, name, fields]) => `${name}: ${fields.replace(/\s+/g, ' ').replace(/, $/, '').trim()}`);
    expect(events).toHaveLength(code.match(/trackEvent\(/g).length); // none written another way
    expect([...new Set(events)].sort()).toEqual([
      'card_generated: player_id: getPlayerId(), outcome: data.outcome, turns_used: data.turnsUsed',
      'court_greeting_shown: variant: greeting.variant',
      'court_judge_error: status: lastError.status ?? -1, code: lastError.code ?? \'network_error\'',
      'court_judge_error: status: res.status, code: code ?? \'none\'',
      'court_judge_ok: dominant_axis: result.dominantAxis, delta: result.favorDelta',
      'court_moderation_flagged: category: typeof category === \'string\' ? category : \'red_line\'',
      'round_completed: player_id: getPlayerId(), outcome: next.status, turns_used: next.turns.length, final_favor: next.favor',
      'round_started: player_id: getPlayerId(), day, tier: \'fairfight\'',
      'share_attempted: player_id: getPlayerId(), outcome: data.outcome, method: \'download\'',
      'share_attempted: player_id: getPlayerId(), outcome: data.outcome, method: \'os_share\'',
      'turn_submitted: player_id: getPlayerId(), turn_index: round.turns.length, reply_length: text.length',
    ]);
  });

  it('keeps session recording and page text out of analytics', () => {
    // Yapoleon's reaction can quote the reply, so the text on the page counts too.
    const setup = source('src/main.tsx');
    expect(setup).toContain('disable_session_recording: true');
    expect(setup).toContain('mask_all_text: true');
  });
});

// Answers to the questions sites ask while applying ("How many years of experience do you have in
// Flutter?", "Notice period?", "Expected CTC?"). The browser answers from the profile, the CV and
// these answers only; a required question none of them answers stops that one application and is
// kept here as a question for the user. The user answers it once in the Jobs tab, every later
// application uses it, and the jobs that waited on it are applied to again.
import crypto from 'node:crypto';
import { readJson, writeJson, FixError } from './store.mjs';

const MAX_ITEMS = 300;
const str = (v, max = 300) => (v == null ? '' : String(v).replace(/\s+/g, ' ').trim().slice(0, max));

/** One spelling per question: "How many years of experience do you have in Flutter?" and
 *  "how many years of experience do you have in flutter" are the same question. */
export function normQuestion(q) {
  return str(q, 400).toLowerCase().replace(/[*:?!.()[\]"'“”‘’]/g, ' ').replace(/\s+/g, ' ').trim();
}

const load = () => {
  const d = readJson('answers', 'all', null);
  return d && Array.isArray(d.items) ? d : { items: [], seeded: false };
};
const save = (d) => writeJson('answers', 'all', { ...d, items: d.items.slice(-MAX_ITEMS) });
const newId = (q) => `q${crypto.createHash('sha1').update(normQuestion(q)).digest('hex').slice(0, 10)}`;

/** Questions many sites ask, offered once so the first round does not stop on each of them. */
export function commonQuestions(profile) {
  const skills = (profile?.skills || []).slice(0, 6);
  return [
    { q: 'What is your notice period?', options: ['Immediate joiner', '15 days', '30 days', '60 days', '90 days'] },
    { q: 'What is your current CTC (yearly)?' },
    { q: 'What is your expected CTC (yearly)?' },
    { q: 'Are you willing to relocate?', options: ['Yes', 'No'] },
    ...skills.map((s) => ({ q: `How many years of experience do you have in ${s}?` })),
  ];
}

/**
 * The questions and saved answers. pending: only those waiting for the user. seed (with a profile):
 * add the common questions once, so the user can answer them before the first round.
 */
export function questionsList(p = {}, profile = null) {
  const d = load();
  if ((p.seed === true || p.seed === 'true') && profile && !d.seeded) {
    const now = new Date().toISOString();
    for (const c of commonQuestions(profile)) {
      const id = newId(c.q);
      if (!d.items.some((x) => x.id === id)) d.items.push({ id, q: str(c.q), a: '', options: c.options || [], jobs: [], sites: [], common: true, askedAt: now });
    }
    d.seeded = true;
    save(d);
  }
  const items = d.items.map((x) => ({ ...x, pending: !x.a }));
  return p.pending === true || p.pending === 'true' ? items.filter((x) => x.pending) : items;
}

/** App only: the questions an application stopped on (from the browser's QUESTION lines). */
export function questionsAdd(p, now = Date.now()) {
  const qs = [].concat(p.questions || []).map((x) => (typeof x === 'string' ? { q: x } : x)).filter((x) => x && str(x.q));
  if (!qs.length) throw new FixError('questions is empty', 'pass "questions": [{ "q": "the question as the site asked it", "options": ["choices", "if any"] }]');
  const d = load();
  const job = str(p.job, 80);
  const site = str(p.site, 40);
  const added = [], known = [];
  for (const x of qs.slice(0, 20)) {
    const id = newId(x.q);
    let it = d.items.find((y) => y.id === id);
    if (!it) {
      it = { id, q: str(x.q), a: '', options: [].concat(x.options || []).map((o) => str(o, 120)).filter(Boolean).slice(0, 12), jobs: [], sites: [], askedAt: new Date(now).toISOString() };
      d.items.push(it);
      added.push(it);
    } else known.push(it);
    if (job && !it.a && !it.jobs.includes(job)) it.jobs.push(job);
    if (site && !it.sites.includes(site)) it.sites.push(site);
    if (!it.options?.length && x.options?.length) it.options = [].concat(x.options).map((o) => str(o, 120)).filter(Boolean).slice(0, 12);
  }
  save(d);
  return { added, known, pending: d.items.filter((x) => !x.a).length };
}

/**
 * The user's answer (the Jobs tab, or the chat when the user said it). Returns the jobs that were
 * waiting only on questions now answered: those can be applied to again.
 */
export function questionAnswer(p, jobsApi, now = Date.now()) {
  const answer = str(p.answer, 500);
  if (!answer) throw new FixError('answer is empty', 'pass the user\'s answer, e.g. "30 days" (to forget an answer, use jobs_question_remove)');
  const d = load();
  let it = p.id ? d.items.find((x) => x.id === String(p.id)) : null;
  if (!it && p.question) {
    const id = newId(p.question);
    it = d.items.find((x) => x.id === id);
    if (!it) { it = { id, q: str(p.question), a: '', options: [], jobs: [], sites: [], askedAt: new Date(now).toISOString() }; d.items.push(it); }
  }
  if (!it) throw new FixError(`no question "${p.id || ''}"`, 'use an id from jobs_questions, or pass "question" with the question text');
  it.a = answer;
  it.answeredAt = new Date(now).toISOString();
  const waiting = it.jobs;
  it.jobs = [];
  save(d);
  const stillOpen = new Set(d.items.filter((x) => !x.a).flatMap((x) => x.jobs));
  const ready = waiting.filter((j) => !stillOpen.has(j));
  const retried = ready.length && jobsApi ? jobsApi.retry(ready, now) : [];
  return { item: it, retried };
}

/** Forget an answer, or a question the user does not want to answer. */
export function questionRemove(p) {
  const d = load();
  const i = d.items.findIndex((x) => x.id === String(p.id || ''));
  if (i < 0) throw new FixError(`no question "${p.id || ''}"`, 'use an id from jobs_questions');
  const [it] = d.items.splice(i, 1);
  save(d);
  return it;
}

/** The answers for the browser's task (latest first, so a changed answer wins). */
export function savedAnswers(limit = 80) {
  return load().items.filter((x) => x.a).sort((a, b) => String(b.answeredAt).localeCompare(String(a.answeredAt))).slice(0, limit).map((x) => ({ q: x.q, a: x.a }));
}

/**
 * The questions in the browser's answer: lines "QUESTION: <text> | OPTIONS: a / b / c" (OPTIONS
 * optional). Placeholders copied from the task ("<the question>") are not questions.
 */
export function parseQuestions(output) {
  const out = [];
  for (const raw of String(output || '').split('\n')) {
    const m = /^[\s*`>-]*QUESTION\s*:\s*(.+)$/i.exec(raw.trim());
    if (!m) continue;
    const [q, opts] = m[1].replace(/\*+$/, '').split(/\s*\|\s*OPTIONS\s*:\s*/i);
    const text = str(q, 400);
    if (!text || /^<[^>]*>$/.test(text)) continue;
    const options = opts ? opts.split(/\s+\/\s+|\s*;\s*/).map((o) => str(o, 120)).filter(Boolean) : [];
    if (!out.some((x) => normQuestion(x.q) === normQuestion(text))) out.push({ q: text, options });
  }
  return out.slice(0, 20);
}

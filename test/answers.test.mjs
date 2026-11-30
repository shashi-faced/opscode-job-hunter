import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.OPSCODE_JOBS_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'jobs-ans-'));
const R = await import('../src/records.mjs');
const A = await import('../src/answers.mjs');
const { runTool } = await import('../src/tools.mjs');
const { applyTask } = await import('../src/guide.mjs');

const PROFILE = { name: 'Asha', headline: 'Full-stack developer', skills: ['Angular', '.NET', 'C#'], years: 6, roles: ['fullstack developer'], locations: ['gurugram'], remote: true };
R.profileSet(PROFILE);
R.jobsAdd({ site: 'naukri', jobs: [
  { title: 'Fullstack Developer', company: 'Espire', url: 'https://www.naukri.com/job-listings-fullstack-developer-espire-1', description: 'Angular, .NET, Flutter' },
  { title: 'Angular Developer', company: 'Acme', url: 'https://www.naukri.com/job-listings-angular-acme-2', description: 'Angular' },
] });
R.jobsScore({});
const [espire, acme] = R.jobsList({}).sort((a, b) => a.title.localeCompare(b.title)).reverse();
const letter = 'Dear hiring team, I am a full-stack developer with six years of Angular and .NET work, building web applications and REST APIs for clients. I have shipped dashboards, payment flows and internal tools, and I enjoy working closely with product teams. I would like to apply for this role and bring the same care to your team. I look forward to hearing from you. Regards, Asha';

test('the browser\'s QUESTION lines are read; placeholders copied from the task are not questions', () => {
  const out = [
    'Opened the job, clicked Apply. The chat panel asks:',
    'QUESTION: How many years of experience do you have in flutter? ',
    '- QUESTION: Are you willing to relocate to Gurugram? | OPTIONS: Yes / No',
    'QUESTION: <the question exactly as the site asks it> | OPTIONS: <choice 1> / <choice 2>',
    'QUESTION: how many years of experience do you have in Flutter',
    'RESULT: NEEDS_YOU the site asks about Flutter',
  ].join('\n');
  const qs = A.parseQuestions(out);
  assert.deepEqual(qs.map((q) => q.q), ['How many years of experience do you have in flutter?', 'Are you willing to relocate to Gurugram?']);
  assert.deepEqual(qs[1].options, ['Yes', 'No']);
});

test('a stopped application keeps its questions; answering them all sends the job back to be applied again', async () => {
  for (const j of [espire, acme]) {
    const d = await runTool('jobs_draft', { job: j.id, text: letter });
    assert.equal(d.ok, true, d.text);
    await runTool('jobs_draft_state', { job: j.id, state: 'needs_you', note: 'questions' });
  }
  const out = 'QUESTION: How many years of experience do you have in Flutter?\nQUESTION: What is your notice period? | OPTIONS: 15 days / 30 days / 60 days\nRESULT: NEEDS_YOU two questions';
  const add = await runTool('jobs_questions_add', { job: espire.id, site: 'naukri', text: out });
  assert.equal(add.data.questions, 2);
  // The second job asked the notice period too: one question, two jobs waiting on it.
  await runTool('jobs_questions_add', { job: acme.id, site: 'naukri', text: 'QUESTION: What is your notice period?\nRESULT: NEEDS_YOU' });
  const open = (await runTool('jobs_questions', { pending: true })).data;
  assert.equal(open.length, 2);
  const notice = open.find((x) => /notice/i.test(x.q));
  assert.deepEqual(notice.jobs.sort(), [espire.id, acme.id].sort());
  assert.deepEqual(notice.options, ['15 days', '30 days', '60 days']);

  // Answering the notice period frees Acme (it asked nothing else), not Espire (Flutter still open).
  const r1 = await runTool('jobs_answer_set', { id: notice.id, answer: '30 days' });
  assert.deepEqual(r1.data.retried, [acme.id]);
  assert.equal(R.getJob(acme.id).draft.state, 'waiting');
  assert.equal(R.getJob(espire.id).draft.state, 'needs_you');
  const flutter = open.find((x) => /flutter/i.test(x.q));
  const r2 = await runTool('jobs_answer_set', { id: flutter.id, answer: '2 years' });
  assert.deepEqual(r2.data.retried, [espire.id]);

  // Auto mode picks both up again (they have drafts, but they wait to be retried).
  const c = (await runTool('jobs_auto_candidates', { min_score: 1, sites: ['naukri'] })).data.map((j) => j.id);
  assert.ok(c.includes(espire.id) && c.includes(acme.id), 'retried jobs are candidates');
  // Once applied again (sent or stopped), they are not retried a second time on their own.
  await runTool('jobs_draft_state', { job: acme.id, state: 'needs_you', note: 'stopped again' });
  assert.ok(!(await runTool('jobs_auto_candidates', { min_score: 1, sites: ['naukri'] })).data.some((j) => j.id === acme.id));
});

test('the apply task carries the saved answers, the CV and the loop for question chats', async () => {
  const cv = path.join(process.env.OPSCODE_JOBS_HOME, 'cv.txt');
  fs.writeFileSync(cv, 'Asha\nSoftware Engineer, Nova (Jan 2022 - now): Flutter mobile apps, Angular\nDeveloper, OldCo (2019 - 2021): .NET, C#');
  R.profileSet({ cv_path: cv });
  await runTool('jobs_login_mark', { site: 'naukri', signed_in: true });
  const t = await runTool('jobs_apply_task', { job: espire.id, auto: { min_score: 60, sites: ['naukri'], daily_cap: 20 } });
  assert.equal(t.ok, true, t.text);
  assert.match(t.text, /^USER CONFIRMED/);
  assert.match(t.text, /Work in a loop: look at the page/);
  assert.match(t.text, /A chat or questions panel \(Naukri/);
  assert.match(t.text, /What is your notice period\? → 30 days/);
  assert.match(t.text, /How many years of experience do you have in Flutter\? → 2 years/);
  assert.match(t.text, /Flutter mobile apps/, 'the CV is in the task');
  assert.match(t.text, /QUESTION: <the question exactly as the site asks it>/);
  assert.match(t.text, /Never guess, never invent/);
  assert.match(t.text, /RESULT: COMPANY_SITE/);
});

test('a freelance proposal task never sends, even from a question panel', () => {
  const t = applyTask({ title: 'App', site: 'freelancer', kind: 'freelance', url: 'https://x', draft: { submit: false, kind: 'proposal', text: 'P' } }, PROFILE, null, 'leave', {});
  assert.doesNotMatch(t, /USER CONFIRMED/);
  assert.match(t, /unless it would send the application: then stop there/);
  assert.match(t, /The user has no saved answers yet/);
});

test('common questions are offered once; answers can be changed and forgotten', async () => {
  const l = (await runTool('jobs_questions', { seed: true })).data;
  assert.ok(l.some((x) => x.common && /expected CTC/.test(x.q)));
  assert.ok(l.some((x) => x.common && /in Angular\?/.test(x.q)));
  const n = l.length;
  assert.equal((await runTool('jobs_questions', { seed: true })).data.length, n, 'seeded once');
  // The notice period was answered already: seeding does not add it twice or clear it.
  assert.equal(l.filter((x) => /notice period/i.test(x.q)).length, 1);
  assert.equal(l.find((x) => /notice period/i.test(x.q)).a, '30 days');
  // The user tells the agent in the chat: saved by question text.
  const r = await runTool('jobs_answer_set', { question: 'What is your expected CTC (yearly)?', answer: '18 LPA' });
  assert.equal(r.ok, true);
  assert.equal(A.savedAnswers()[0].a, '18 LPA');
  assert.equal((await runTool('jobs_answer_set', { id: 'nope', answer: 'x' })).ok, false);
  assert.equal((await runTool('jobs_answer_set', { question: 'x' })).ok, false, 'an empty answer is refused');
  const gone = await runTool('jobs_question_remove', { id: r.data.item.id });
  assert.equal(gone.ok, true);
  assert.ok(!A.savedAnswers().some((x) => x.a === '18 LPA'));
});

test('the agent has jobs_questions and jobs_answer_set; adding and removing questions is the app\'s', async () => {
  const { TOOL_DEFS, APP_TOOLS } = await import('../src/tools.mjs');
  const names = TOOL_DEFS.map((t) => t.name);
  assert.ok(names.includes('jobs_questions') && names.includes('jobs_answer_set'));
  for (const t of ['jobs_questions_add', 'jobs_question_remove']) { assert.ok(!names.includes(t)); assert.ok(APP_TOOLS.includes(t)); }
  const m = JSON.parse(fs.readFileSync(new URL('../agent/manifest.json', import.meta.url), 'utf8'));
  assert.ok(m.allowedTools.includes('jobs_questions') && m.allowedTools.includes('jobs_answer_set'));
  assert.match(m.systemPrompt, /jobs_answer_set/);
});

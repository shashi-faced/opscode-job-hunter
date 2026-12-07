// 0.9.0: Recommended-jobs searches, the search log, and webmail accounts read in the browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.OPSCODE_JOBS_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'jobs-090-'));
const { runTool, TOOL_DEFS, APP_TOOLS } = await import('../src/tools.mjs');
const R = await import('../src/records.mjs');
const L = await import('../src/logins.mjs');
L.loginMark({ site: 'naukri', signed_in: true });
R.profileSet({ name: 'Asha', skills: ['React', 'Angular'], years: 4, roles: ['frontend developer'] });

test('a Naukri recommended search is saved once, with its own read-only task', async () => {
  const a = await runTool('jobs_search_add', { site: 'naukri', kind: 'recommended' });
  assert.equal(a.ok, true, a.text);
  assert.equal(a.data.id, 'naukri-recommended');
  assert.equal(a.data.url, 'https://www.naukri.com/mnjuser/recommendedjobs');
  assert.equal(a.data.kind, 'job');
  const again = await runTool('jobs_search_add', { site: 'naukri', recommended: true });
  assert.match(again.text, /^Updated/);
  const l = await runTool('jobs_search_list', {});
  const s = l.data.find((x) => x.id === 'naukri-recommended');
  assert.match(s.browser_task, /recommends for the user/);
  assert.match(s.browser_task, /READ ONLY/);
  assert.doesNotMatch(s.browser_task, /type them into the site's own search box/);
  const bad = await runTool('jobs_search_add', { site: 'freelancer', kind: 'recommended' });
  assert.equal(bad.ok, false);
});

test('a search records how many jobs the browser read, not only the new ones', async () => {
  const job = { title: 'React Developer', company: 'Acme', url: 'https://www.naukri.com/job-listings-react-acme-1', description: 'React' };
  await runTool('jobs_add', { site: 'naukri', search: 'naukri-recommended', jobs: [job] });
  await runTool('jobs_add', { site: 'naukri', search: 'naukri-recommended', jobs: [job] });
  const st = await runTool('jobs_status', {});
  const s = st.data.searches.find((x) => x.id === 'naukri-recommended');
  assert.equal(s.lastFound, 0);
  assert.equal(s.lastRead, 1, 'read 1, nothing new: the page was read');
});

test('the search log keeps the last 5 runs with the browser answer cut short; only the app writes it', async () => {
  assert.ok(APP_TOOLS.includes('jobs_search_log_add'));
  assert.ok(!TOOL_DEFS.some((t) => t.name === 'jobs_search_log_add'), 'the agent cannot write the log');
  assert.ok(TOOL_DEFS.some((t) => t.name === 'jobs_search_log'), 'the agent can read it');
  for (let i = 0; i < 7; i++) {
    const r = await runTool('jobs_search_log_add', { search: 'naukri-recommended', ok: false, reason: `blank page ${i}`, model: 'm1', read: 0, answer: 'x'.repeat(5000) });
    assert.equal(r.ok, true, r.text);
  }
  const log = await runTool('jobs_search_log', { search: 'naukri-recommended' });
  assert.equal(log.data[0].runs.length, 5);
  assert.equal(log.data[0].runs[0].reason, 'blank page 6');
  assert.equal(log.data[0].runs[0].answer.length, 2000);
  assert.match(log.text, /FAILED/);
  const st = await runTool('jobs_status', {});
  assert.equal(st.data.searches.find((x) => x.id === 'naukri-recommended').lastError.reason, 'blank page 6');
  const nope = await runTool('jobs_search_log_add', { search: 'nope', ok: true });
  assert.equal(nope.ok, false);
  // The log folder is not the searches folder: logs never show up as searches.
  assert.ok((await runTool('jobs_search_list', {})).data.every((x) => x.site));
});

test('mail accounts: added, marked signed in by the user, read with a read-only task, removed', async () => {
  const a = await runTool('jobs_mail_source_add', { provider: 'outlook', label: 'personal' });
  assert.equal(a.ok, true, a.text);
  assert.equal(a.data.signed_in, false);
  const id = a.data.id;
  const m = await runTool('jobs_mail_source_mark', { id, signed_in: true });
  assert.equal(m.data.signed_in, true);
  const t = await runTool('jobs_webmail_task', { id });
  assert.match(t.text, /outlook\.live\.com/);
  assert.match(t.text, /READ ONLY/);
  assert.match(t.text, /naukri/);
  assert.ok(APP_TOOLS.includes('jobs_webmail_task'));
  assert.equal((await runTool('jobs_mail_source_add', { provider: 'custom' })).ok, false, 'custom needs a url');
  assert.equal((await runTool('jobs_mail_source_add', { provider: 'custom', url: 'http://x.test' })).ok, false, 'https only');
  assert.equal((await runTool('jobs_mail_source_add', { provider: 'aol' })).ok, false);
  const l = await runTool('jobs_mail_sources', {});
  assert.equal(l.data.length, 1);
  assert.equal((await runTool('jobs_mail_source_remove', { id })).ok, true);
  assert.equal((await runTool('jobs_mail_sources', {})).data.length, 0);
});

test('webmail threads keep only job mail, and a reply is sent with Reply in the browser', async () => {
  const r = await runTool('jobs_messages_add', { site: 'webmail', source: 'outlook-personal', threads: [
    { url: 'https://outlook.live.com/mail/0/id/1', from: 'Ravi', email: 'ravi@nova.in', company: 'Nova', job_title: 'Interview for Frontend Developer', messages: [{ from: 'Ravi', text: 'Can we schedule an interview on Friday?', at: '9:00' }] },
    { url: 'https://outlook.live.com/mail/0/id/2', from: 'Shop', job_title: 'Big sale', messages: [{ from: 'Shop', text: '50% off shoes this weekend', at: '8:00' }] },
  ] });
  assert.equal(r.ok, true, r.text);
  assert.equal(r.data.fresh.length, 1);
  assert.equal(r.data.fresh[0].signal, 'interview');
  const id = r.data.fresh[0].id;
  assert.equal((await runTool('jobs_reply_draft', { thread: id, text: 'Thank you Ravi, I accept the Friday interview.' })).ok, false, 'it commits for the user');
  assert.equal((await runTool('jobs_reply_draft', { thread: id, text: 'Thank you Ravi. I am interested; I will reply with times that suit me shortly.' })).ok, true);
  const task = await runTool('jobs_reply_task', { thread: id });
  assert.equal(task.data.email, null, 'not sent through Gmail');
  assert.match(task.text, /Click Reply \(not Reply all/);
});

test('one runner at a time: the desktop waits while the server holds the lock; a stale lock is free', async () => {
  const t0 = 1_000_000_000_000;
  const d1 = await runTool('jobs_schedule_lock', { owner: 'desktop', now: t0 });
  assert.equal(d1.data.held, true);
  const s1 = await runTool('jobs_schedule_lock', { owner: 'server', prefer: true, now: t0 + 1000 });
  assert.equal(s1.data.held, true, 'the server takes it over');
  const d2 = await runTool('jobs_schedule_lock', { owner: 'desktop', now: t0 + 2000 });
  assert.equal(d2.data.held, false);
  assert.equal(d2.data.owner, 'server');
  const peek = await runTool('jobs_schedule_lock', { peek: true, now: t0 + 3000 });
  assert.equal(peek.data.owner, 'server');
  const d3 = await runTool('jobs_schedule_lock', { owner: 'desktop', now: t0 + 11 * 60_000 });
  assert.equal(d3.data.held, true, 'the server stopped renewing it');
  await runTool('jobs_schedule_lock', { owner: 'desktop', release: true });
  assert.equal((await runTool('jobs_schedule_lock', { peek: true, now: t0 + 11 * 60_000 + 1 })).data.owner, null);
  assert.ok(APP_TOOLS.includes('jobs_schedule_lock') && !TOOL_DEFS.some((x) => x.name === 'jobs_schedule_lock'));
});

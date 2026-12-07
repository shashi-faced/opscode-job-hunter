// Tools the Opscode app calls: `opscode-jobs tool <name> --b64 <params>` → { ok, text, data }.
import { FixError, readJson, writeJson } from './store.mjs';
import {
  STATUSES, SITES, cvRead, profileGet, profileSet, searchAdd, searchList, searchRemove,
  jobsAdd, jobsScore, jobsList, jobsMark, jobsDigest, jobsStatus, getJob,
  jobsDraft, jobsDrafts, jobsDraftState, DRAFT_STATES, profileGet as profileOf, jobsApi, autoCandidates, pipeline, wonJobs,
  RECOMMENDED_URLS, searchLogAdd, searchLogGet,
} from './records.mjs';
import { guide, browserTask, applyTask, inboxTask, replyTask, webmailTask } from './guide.mjs';
import { INBOX_URLS, messagesAdd, inbox, getThread, replyDraft, replyState, REPLY_STATES, MAIL_PROVIDERS, mailSources, mailSourceAdd, mailSourceRemove, mailSourceMark } from './messages.mjs';
import { LIMITS } from './draft.mjs';
import { questionsList, questionsAdd, questionAnswer, questionRemove, savedAnswers, parseQuestions } from './answers.mjs';
import { LOGIN_URLS, SITE_NAMES, loginStatus, loginMark, signedIn, searchNeedsSignIn } from './logins.mjs';

const S = { type: 'string' };
const A = { type: 'array', items: S };
const siteEnum = { type: 'string', enum: Object.keys(SITES) };
const jobParam = { job: { description: 'job id (from jobs_list / jobs_digest), or a list of ids' } };

export const TOOL_DEFS = [
  { name: 'jobs_guide', description: 'How a search run works, step by step, and the job format the browser returns. Call once per chat before the first search.', parameters: { type: 'object', properties: {}, required: [] } },
  { name: 'jobs_cv_read', description: 'Read the text of the user\'s CV (.pdf, .docx, .txt, .md) to build the profile.', parameters: { type: 'object', properties: { path: { type: 'string', description: 'CV file path, e.g. ~/Documents/cv.pdf' } }, required: ['path'] } },
  { name: 'jobs_profile_set', description: 'Save the profile the user confirmed (only the fields given change). Every job is scored again after a change.', parameters: { type: 'object', properties: {
    name: S, headline: { type: 'string', description: 'one line, e.g. "Full-stack developer, 4 years, React + Node"' },
    skills: { ...A, description: 'the 6-15 main skills from the CV' }, years: { type: 'number', description: 'years of experience' },
    roles: { ...A, description: 'roles wanted, e.g. ["frontend developer", "react developer"]' },
    locations: { ...A, description: 'cities wanted, e.g. ["bengaluru", "pune"]' }, remote: { type: 'boolean', description: 'remote jobs are fine' },
    min_salary_lpa: { type: 'number', description: 'lowest yearly pay for jobs, in lakhs' }, rate_hourly: { type: 'number', description: 'lowest hourly rate for freelance, in $' },
    avoid: { ...A, description: 'words that rule a job out, e.g. ["php", "night shift", "unpaid"]' },
    cv_path: S, notes: { type: 'string', description: 'anything else the user wants or does not want' },
  }, required: [] } },
  { name: 'jobs_profile_get', description: 'The saved profile.', parameters: { type: 'object', properties: {}, required: [] } },
  { name: 'jobs_search_add', description: `Save a search: a site and what to look for. The results link is built for known sites. kind "recommended" (no query) saves the site's own "Recommended jobs" list (${Object.keys(RECOMMENDED_URLS).join(', ')}; needs sign-in).`, parameters: { type: 'object', properties: { site: siteEnum, query: { type: 'string', description: 'what to search, e.g. "react developer"' }, location: { type: 'string', description: 'city, or "remote" (job sites only)' }, kind: { type: 'string', enum: ['job', 'freelance', 'recommended'] }, url: { type: 'string', description: 'results page link; needed for site "other"' } }, required: ['site'] } },
  { name: 'jobs_search_log', description: 'Why a saved search found nothing: what the browser answered on its last runs (failed reads, blocked or signed-out pages).', parameters: { type: 'object', properties: { search: { type: 'string', description: 'search id (default: every search)' } }, required: [] } },
  { name: 'jobs_mail_sources', description: 'Mail accounts read in the browser for job mail (Naukri and recruiter mail in Outlook, Yahoo, Zoho, Gmail on the web…), and whether the user said they are signed in.', parameters: { type: 'object', properties: {}, required: [] } },
  { name: 'jobs_mail_source_add', description: 'Add a mail account to check for job mail, read in the browser with the user\'s own sign-in. Then open its page with open_sign_in, ask the user to sign in, and record the answer with jobs_mail_source_mark.', parameters: { type: 'object', properties: { provider: { type: 'string', enum: Object.keys(MAIL_PROVIDERS) }, url: { type: 'string', description: 'the inbox link (custom, or another address)' }, label: { type: 'string', description: 'e.g. "work mail"' } }, required: ['provider'] } },
  { name: 'jobs_mail_source_remove', description: 'Stop checking a mail account.', parameters: { type: 'object', properties: { id: S }, required: ['id'] } },
  { name: 'jobs_mail_source_mark', description: 'Record the user\'s answer: signed in to that mail account in the browser, or not. Never ask for or record a password or code.', parameters: { type: 'object', properties: { id: S, signed_in: { type: 'boolean' } }, required: ['id', 'signed_in'] } },
  { name: 'jobs_search_list', description: 'Saved searches, each with the exact task to hand the Browser Agent (browser_task).', parameters: { type: 'object', properties: {}, required: [] } },
  { name: 'jobs_search_remove', description: 'Remove a saved search.', parameters: { type: 'object', properties: { search: { type: 'string', description: 'search id' } }, required: ['search'] } },
  { name: 'jobs_add', description: 'Save the jobs the browser read from a results or job page. Repeats are skipped; a longer description updates the job.', parameters: { type: 'object', properties: { site: siteEnum, search: { type: 'string', description: 'saved search id this came from' }, jobs: { type: 'array', items: { type: 'object' }, description: 'jobs in the format from jobs_guide' } }, required: ['site', 'jobs'] } },
  { name: 'jobs_score', description: 'Score jobs 0-100 against the profile, with the reasons (new ones, or all with rescore).', parameters: { type: 'object', properties: { rescore: { type: 'boolean' } }, required: [] } },
  { name: 'jobs_list', description: 'Jobs, best match first (dismissed and lost left out unless status or all is given).', parameters: { type: 'object', properties: { status: { type: 'string', enum: STATUSES }, min_score: { type: 'number' }, site: siteEnum, kind: { type: 'string', enum: ['job', 'freelance'] }, all: { type: 'boolean' }, limit: { type: 'number' } }, required: [] } },
  { name: 'jobs_get', description: 'One job with its full text, score, reasons and history.', parameters: { type: 'object', properties: { job: S }, required: ['job'] } },
  { name: 'jobs_mark', description: `Record where a job stands, as the user said: ${STATUSES.join(', ')}.`, parameters: { type: 'object', properties: { ...jobParam, status: { type: 'string', enum: STATUSES }, note: S }, required: ['job', 'status'] } },
  { name: 'jobs_digest', description: 'The new matches of the last hours (default 24), best first.', parameters: { type: 'object', properties: { hours: { type: 'number' }, min_score: { type: 'number', description: 'default 60' }, limit: { type: 'number' } }, required: [] } },
  { name: 'jobs_draft', description: `Keep a cover letter (job sites) or proposal (freelance sites) for one job. It is checked: ${LIMITS.cover_letter.min}-${LIMITS.cover_letter.max} words for a cover letter, ${LIMITS.proposal.min}-${LIMITS.proposal.max} for a proposal; no skill or years the profile does not have; no placeholders; no contact details in proposals. It then waits for the user's OK in the Jobs tab: you cannot send it.`, parameters: { type: 'object', properties: { job: { type: 'string', description: 'job id' }, text: { type: 'string', description: 'the full text, ready to send' }, kind: { type: 'string', enum: ['cover_letter', 'proposal'], description: 'default: proposal for freelance, cover letter for jobs' } }, required: ['job', 'text'] } },
  { name: 'jobs_drafts', description: 'Applications waiting for the user (or by state), with their text and what happened.', parameters: { type: 'object', properties: { state: { type: 'string', enum: DRAFT_STATES } }, required: [] } },
  { name: 'jobs_inbox', description: 'Conversations with recruiters and clients that need a reply (or all), with their last messages and the job they are about.', parameters: { type: 'object', properties: { all: { type: 'boolean' } }, required: [] } },
  { name: 'jobs_reply_draft', description: 'Keep a reply to one conversation. It waits for the user\'s Send in the Jobs tab: you cannot send it. Never accept, agree or commit for the user (rates, salary, start dates, contracts, interviews times are the user\'s to confirm); answer from the profile only. No contact details on Freelancer.', parameters: { type: 'object', properties: { thread: { type: 'string', description: 'conversation id from jobs_inbox' }, text: { type: 'string', description: 'the reply, ready to send' } }, required: ['thread', 'text'] } },
  { name: 'jobs_login_status', description: 'Which sites the user confirmed being signed in to, with each site\'s sign-in page (login_url). Searches, applications and inbox checks only run on confirmed sites.', parameters: { type: 'object', properties: { sites: { ...A, description: 'sites to check (default: the sites of the saved searches)' } }, required: [] } },
  { name: 'jobs_login_mark', description: 'Record the user\'s answer after you opened a site\'s sign-in page with open_sign_in and asked (ask_question): signed_in true only when the user said they are signed in; skip true when they want to leave that site out for now. Never ask for or record a password or code.', parameters: { type: 'object', properties: { site: { type: 'string', enum: Object.keys(LOGIN_URLS) }, signed_in: { type: 'boolean' }, skip: { type: 'boolean' } }, required: ['site', 'signed_in'] } },
  { name: 'jobs_questions', description: 'Questions sites asked while applying that wait for the user\'s answer (pending), and the answers the user saved; every application uses the saved answers.', parameters: { type: 'object', properties: { pending: { type: 'boolean', description: 'only the questions waiting for an answer' } }, required: [] } },
  { name: 'jobs_answer_set', description: 'Save the user\'s answer to an application question: one from jobs_questions (id), or one the user told you (question), e.g. notice period, current or expected CTC, years with a skill. Only what the user said, never your own guess. Applications that stopped on it are applied to again.', parameters: { type: 'object', properties: { id: { type: 'string', description: 'question id from jobs_questions' }, question: { type: 'string', description: 'the question, when it has no id yet' }, answer: { type: 'string', description: 'the user\'s answer, e.g. "30 days"' } }, required: ['answer'] } },
  { name: 'jobs_status', description: 'Overview: profile, saved searches with their last run, counts per status, warnings.', parameters: { type: 'object', properties: {}, required: [] } },
];

const where = (j) => [j.company, j.location, j.salary].filter(Boolean).join(' · ');
const line = (j, i) => `${i != null ? `${i + 1}. ` : ''}[${j.score ?? '–'}] ${j.title}${where(j) ? ` — ${where(j)}` : ''} (${j.site}, ${j.status}, id ${j.id})${j.reasons ? `\n   ${j.reasons}` : ''}${j.url ? `\n   ${j.url}` : ''}`;

const draftLine = (j) => `- ${j.title}${j.company ? ` — ${j.company}` : ''} (${j.site}, id ${j.id}): ${j.draft.kind.replace('_', ' ')}, ${j.draft.words} words, ${j.draft.state.replace('_', ' ')}${j.draft.note ? ` — ${j.draft.note}` : ''}`;

/** Tools only the app calls (not in TOOL_DEFS, so the agent never has them): the user's decision and the browser's result. */
export const APP_TOOLS = ['jobs_questions_add', 'jobs_question_remove', 'jobs_draft_state', 'jobs_apply_task', 'jobs_inbox_task', 'jobs_messages_add', 'jobs_reply_state', 'jobs_reply_task', 'jobs_auto_candidates', 'jobs_pipeline', 'jobs_won', 'jobs_search_log_add', 'jobs_webmail_task', 'jobs_schedule_lock'];
const threadLine = (t) => `- ${t.from || t.company}${t.company && t.from ? ` (${t.company})` : ''} on ${t.site}, id ${t.id}${t.job ? `, job ${t.job}` : ''}${t.signal ? ` [${t.signal}]` : ''}${t.sensitive ? ' ⚠ money or commitment' : ''}: "${(t.messages.filter((m) => !m.mine).at(-1)?.text || '').slice(0, 200)}"${t.reply?.state && t.reply.state !== 'none' ? ` — reply ${t.reply.state.replace('_', ' ')}` : ''}`;

const searchListText = (l) => (l.length ? l.map((s) => `- ${s.id}: ${SITES[s.site].name}, "${s.query}"${s.location ? ` in ${s.location}` : ''} (last run ${s.lastRunAt || 'never'})`).join('\n') + '\nEach has browser_task in data: hand it to the Browser Agent word for word.' : 'No saved searches yet. Add one with jobs_search_add.');

const RUN = {
  jobs_guide: () => ({ text: guide() }),
  jobs_cv_read: (p, ctx) => { const r = cvRead(p, ctx.cwd); return { text: `CV ${r.file} (${r.chars} characters):\n\n${r.text}`, data: { file: r.file, chars: r.chars } }; },
  jobs_profile_set: (p) => { const r = profileSet(p); return { text: `Saved the profile: ${r.headline || r.name || ''} — ${r.skills.length} skills${r.years != null ? `, ${r.years} yrs` : ''}${r.locations?.length ? `, ${r.locations.join('/')}` : ''}${r.remote ? ', remote ok' : ''}. Jobs are scored again on the next jobs_score.`, data: r }; },
  jobs_profile_get: () => { const r = profileGet(); return { text: r ? JSON.stringify(r, null, 2) : 'No profile yet. Read the CV with jobs_cv_read.', data: r }; },
  jobs_search_add: (p) => { const r = searchAdd(p); return { text: `${r.existed ? 'Updated' : 'Saved'} search ${r.search.id}: ${SITES[r.search.site].name} ${r.search.kind}, "${r.search.query}"${r.search.location ? ` in ${r.search.location}` : ''}\n${r.search.url}`, data: r.search }; },
  jobs_search_list: () => {
    // needs_sign_in: the search waits for the user's yes (Naukri, LinkedIn, Indeed, Freelancer); public listings do not.
    const l = searchList().map((s) => ({ ...s, signed_in: signedIn(s.site), needs_sign_in: searchNeedsSignIn(s.site), browser_task: browserTask(s) }));
    const out = [...new Set(l.filter((s) => s.needs_sign_in).map((s) => s.site))];
    if (out.length) {
      const base = searchListText(l);
      return { text: `${base}\n⚠ Not signed in yet: ${out.map((x) => SITE_NAMES[x] || x).join(', ')}. Before searching those, open each with open_sign_in (login_url from jobs_login_status) and ask the user if they are signed in.`, data: l };
    }
    return { text: searchListText(l), data: l };
  },
  jobs_search_remove: (p) => { const r = searchRemove(p); return { text: `Removed search ${r.removed}.`, data: r }; },
  jobs_search_log: (p) => {
    const ids = p.search ? [String(p.search)] : searchList().map((s) => s.id);
    const l = ids.map((id) => ({ search: id, runs: searchLogGet(id) }));
    const t = l.map((x) => `- ${x.search}: ${x.runs.length ? x.runs.map((r) => `${r.at.slice(0, 16).replace('T', ' ')} ${r.ok ? 'ok' : 'FAILED'}${r.read != null ? `, read ${r.read}` : ''}${r.added != null ? `, new ${r.added}` : ''}${r.reason ? ` — ${r.reason}` : ''}${r.model ? ` (model ${r.model})` : ''}`).join('\n    ') : 'no runs logged yet'}`).join('\n');
    return { text: t || 'No saved searches.', data: l };
  },
  jobs_search_log_add: (p) => { const e = searchLogAdd(p); return { text: `Logged: ${e.ok ? 'ok' : `failed — ${e.reason}`}.`, data: e }; },
  jobs_mail_sources: () => {
    const l = mailSources();
    return { text: l.length ? l.map((x) => `- ${x.id}: ${x.label} (${x.url}) — ${x.signed_in ? 'signed in' : 'not signed in yet'}`).join('\n') : 'No mail accounts yet. Add one with jobs_mail_source_add.', data: l };
  },
  jobs_mail_source_add: (p) => { const r = mailSourceAdd(p); return { text: `${r.existed ? 'Updated' : 'Added'} ${r.source.label} (${r.source.url}). Open it with open_sign_in, ask the user to sign in themselves, then jobs_mail_source_mark.`, data: r.source }; },
  jobs_mail_source_remove: (p) => { const r = mailSourceRemove(p); return { text: `Stopped checking ${r.removed}.`, data: r }; },
  jobs_mail_source_mark: (p) => { const r = mailSourceMark(p); return { text: `${r.label}: ${r.signed_in ? 'signed in, as the user said. Its job mail is read on each inbox check.' : 'not signed in yet.'}`, data: r }; },
  // Which app runs the timed searches (0.9.0): the desktop app and Opscode Server on one computer share this
  // data and the browser profile, so only one of them runs. The holder renews it every few minutes; a
  // lock not renewed for 10 minutes is free. The server (prefer) takes it over from the desktop.
  jobs_schedule_lock: (p) => {
    const now = Number(p.now) || Date.now();
    const ttl = 10 * 60_000;
    const owner = String(p.owner || '');
    const cur = readJson('schedule', 'lock', null);
    const fresh = cur && now - Number(cur.beat || 0) < ttl;
    if (p.peek || !owner) return { text: fresh ? `Held by ${cur.owner}.` : 'Free.', data: { held: false, owner: fresh ? cur.owner : null, beat: cur?.beat || null } };
    if (p.release) {
      if (cur?.owner === owner) writeJson('schedule', 'lock', { ...cur, beat: 0 });
      return { text: 'Released.', data: { held: false, owner: null } };
    }
    if (fresh && cur.owner !== owner && !(p.prefer && cur.owner !== 'server')) return { text: `Held by ${cur.owner}.`, data: { held: false, owner: cur.owner, beat: cur.beat } };
    writeJson('schedule', 'lock', { owner, pid: Number(p.pid) || null, beat: now });
    return { text: `Held by ${owner}.`, data: { held: true, owner, beat: now } };
  },
  jobs_webmail_task: (p) => {
    const src = mailSources().find((x) => x.id === p.id);
    if (!src) throw new FixError(`no mail account "${p.id}"`, 'use an id from jobs_mail_sources');
    return { text: webmailTask(src), data: src };
  },
  jobs_add: (p) => {
    const r = jobsAdd(p);
    const t = [`Added ${r.added.length} new job(s), updated ${r.updated.length}, skipped ${r.repeats.length} already known.`];
    if (r.invalid.length) t.push(`Skipped ${r.invalid.length} without a title or a link/company.`);
    if (r.added.length || r.updated.length) t.push('Next: jobs_score.');
    return { text: t.join(' '), data: r };
  },
  jobs_score: (p) => { const r = jobsScore(p); const top = [...r.jobs].filter((j) => j.status === 'found').sort((a, b) => (b.score ?? 0) - (a.score ?? 0)).slice(0, 3); return { text: `Scored ${r.scored} job(s).${top.length ? ` Best now: ${top.map((j) => `${j.score} ${j.title}`).join('; ')}.` : ''} Show them with jobs_digest.`, data: { scored: r.scored } }; },
  jobs_list: (p) => { const l = jobsList(p); return { text: l.length ? l.map((j, i) => line(j, i)).join('\n') : 'No jobs match.', data: l }; },
  jobs_get: (p) => { const j = getJob(p.job); return { text: `${line(j)}\nFound ${j.foundAt}${j.posted ? `, posted ${j.posted}` : ''}${j.experience ? `, ${j.experience}` : ''}\n\n${j.description || '(no description yet: open the link with the browser, read only, and jobs_add it again)'}`, data: j }; },
  jobs_mark: (p) => { const l = jobsMark(p); return { text: l.map((j) => `${j.title} (${j.id}) is now ${j.status}.`).join('\n'), data: l }; },
  jobs_digest: (p) => {
    const r = jobsDigest(p);
    const head = `${r.found} job(s) found in the last ${r.hours} h; ${r.matches.length + r.more} match ${r.min_score}+${r.unscored ? ` (${r.unscored} not scored yet: call jobs_score)` : ''}.`;
    return { text: r.matches.length ? `${head}\n${r.matches.map((j, i) => line(j, i)).join('\n')}${r.more ? `\n…and ${r.more} more (jobs_list)` : ''}` : head, data: r };
  },
  jobs_draft: (p) => {
    const r = jobsDraft(p);
    if (!r.ok) return { ok: false, text: [`Not kept: ${r.check.errors.length} problem(s):`, ...r.check.errors.map((e) => `- ${e.error}. Fix: ${e.fix}`)].join('\n'), data: { errors: r.check.errors, warnings: r.check.warnings } };
    const d = r.job.draft;
    return { text: `Kept the ${d.kind.replace('_', ' ')} for "${r.job.title}" (${d.words} words).${d.warnings.length ? ` Note: ${d.warnings.join('; ')}.` : ''} It waits for the user in the Jobs tab: ${d.submit ? 'one click there applies' : 'one click there fills in the proposal; the user sends it, as it costs their credits'}.`, data: { job: r.job.id, draft: d } };
  },
  jobs_drafts: (p) => { const l = jobsDrafts(p); return { text: l.length ? l.map(draftLine).join('\n') : 'No applications waiting.', data: l }; },
  jobs_draft_state: (p) => { const j = jobsDraftState(p); return { text: `${j.title}: ${j.draft.state.replace('_', ' ')}${j.status === 'applied' ? ' (marked applied)' : ''}.`, data: j }; },
  jobs_apply_task: (p) => {
    const j = getJob(p.job);
    if (!j.draft?.text) throw new FixError('the job has no draft', 'write one with jobs_draft first');
    if (!j.url && !j.apply_email) throw new FixError('the job has no link', 'add the job again with its link');
    const auto = p.auto && typeof p.auto === 'object' ? { min_score: Number(p.auto.min_score), sites: [].concat(p.auto.sites || []), daily_cap: Number(p.auto.daily_cap) } : null;
    if (!j.apply_email && LOGIN_URLS[j.site] && !signedIn(j.site)) throw new FixError(`the user has not confirmed being signed in to ${SITE_NAMES[j.site]}`, `open ${LOGIN_URLS[j.site]} for the user (Jobs tab → Sites → Open sign-in), and apply after they say they are signed in`);
    const prof = profileOf() || {};
    // Applying by e-mail: the app sends it through the user's Gmail (no browser).
    const email = j.apply_email ? { to: j.apply_email, subject: `Application: ${j.title}${prof.name ? ` — ${prof.name}` : ''}`, body: j.draft.text, attachment: prof.cv_path || null } : null;
    // The user's choice for jobs applied to on the company's own website: one mode, or one per site.
    const cs = typeof p.company_site === 'string' ? p.company_site : p.company_site && typeof p.company_site === 'object' ? p.company_site[j.site] : null;
    const companySite = j.kind === 'freelance' ? null : cs === 'fill' ? 'fill' : 'leave';
    // What the browser answers site questions from: the user's saved answers and the CV.
    let cv = '';
    if (prof.cv_path) { try { cv = cvRead({ path: prof.cv_path }, process.cwd()).text; } catch { /* the facts and answers still work */ } }
    return { text: applyTask(j, prof, auto, companySite || 'leave', { answers: savedAnswers(), cv }), data: { job: j.id, submit: !!j.draft.submit, url: j.url, site: j.site, title: j.title, company: j.company, email, company_site: companySite } };
  },
  jobs_questions: (p) => {
    const l = questionsList(p, profileOf());
    const open = l.filter((x) => x.pending), done = l.filter((x) => !x.pending);
    const t = [
      open.length ? `Waiting for the user's answer (${open.length}):\n${open.map((x) => `- ${x.q}${x.options?.length ? ` [${x.options.join(' / ')}]` : ''} (id ${x.id}${x.jobs?.length ? `, ${x.jobs.length} application(s) wait on it` : ''})`).join('\n')}` : 'No questions waiting.',
      done.length ? `Saved answers (${done.length}):\n${done.map((x) => `- ${x.q} → ${x.a} (id ${x.id})`).join('\n')}` : '',
    ].filter(Boolean);
    return { text: t.join('\n'), data: l };
  },
  jobs_answer_set: (p) => {
    const r = questionAnswer(p, jobsApi);
    return { text: `Saved: "${r.item.q}" → ${r.item.a}.${r.retried.length ? ` ${r.retried.length} application(s) that stopped on it can be applied to again.` : ''}`, data: r };
  },
  jobs_questions_add: (p) => {
    // The questions straight from the browser's answer (QUESTION lines), or given as a list.
    const qs = p.questions ? [].concat(p.questions) : parseQuestions(p.text);
    if (!qs.length) return { text: 'No questions in the answer.', data: { questions: 0, added: 0, pending: questionsList({ pending: true }).length, list: [] } };
    const r = questionsAdd({ job: p.job, site: p.site, questions: qs });
    return { text: `${qs.length} question(s) wait for the user (${r.added.length} new).`, data: { questions: qs.length, added: r.added.length, pending: r.pending, list: qs.map((x) => (typeof x === 'string' ? { q: x } : x)) } };
  },
  jobs_question_remove: (p) => { const it = questionRemove(p); return { text: `Removed "${it.q}".`, data: it }; },
  jobs_inbox: (p) => { const l = inbox(p); return { text: l.length ? l.map(threadLine).join('\n') : 'No conversations need a reply.', data: l }; },
  jobs_reply_draft: (p) => {
    const r = replyDraft(p);
    if (!r.ok) return { ok: false, text: [`Not kept: ${r.check.errors.length} problem(s):`, ...r.check.errors.map((e) => `- ${e.error}. Fix: ${e.fix}`)].join('\n'), data: { errors: r.check.errors } };
    return { text: `Kept the reply to ${r.thread.from || r.thread.company}.${r.check.sensitive ? ' It is about money or a commitment: the user reads it before sending.' : ''} It waits for the user's Send in the Jobs tab.`, data: { thread: r.thread.id, reply: r.thread.reply } };
  },
  jobs_inbox_task: (p) => {
    const site = String(p.site || '');
    if (!INBOX_URLS[site]) throw new FixError(`no inbox for "${site}"`, `use one of: ${Object.keys(INBOX_URLS).join(', ')}`);
    return { text: inboxTask(site, INBOX_URLS[site]), data: { site, url: INBOX_URLS[site] } };
  },
  jobs_messages_add: (p) => { const r = messagesAdd(p, jobsApi); return { text: `${r.fresh.length} conversation(s) with new messages.`, data: { fresh: r.fresh.map((t) => ({ id: t.id, from: t.from, company: t.company, site: t.site, job: t.job, sensitive: !!t.sensitive, signal: t.signal || null })), total: r.total } }; },
  jobs_reply_state: (p) => { const t = replyState(p); return { text: `Reply to ${t.from || t.company}: ${t.reply.state.replace('_', ' ')}.`, data: t }; },
  jobs_reply_task: (p) => {
    const t = getThread(p.thread);
    if (!t.reply?.text) throw new FixError('the conversation has no reply', 'write one with jobs_reply_draft first');
    const email = t.site === 'email' ? { to: t.email, subject: /^re:/i.test(t.subject || '') ? t.subject : `Re: ${t.subject || t.job_title || ''}`.trim(), body: t.reply.text, thread_id: t.gmail_thread || null, in_reply_to: t.message_id || null } : null;
    if (t.site === 'email' && !t.email) throw new FixError('the e-mail has no sender address', 'reply from Gmail yourself');
    return { text: t.site === 'email' ? '' : replyTask(t), data: { thread: t.id, site: t.site, from: t.from, company: t.company, sensitive: !!t.reply.sensitive, email } };
  },
  jobs_auto_candidates: (p) => { const l = autoCandidates(p); return { text: l.map((j) => `${j.score} ${j.title} (${j.id})`).join('\n') || 'None.', data: l }; },
  jobs_pipeline: (p) => { const r = pipeline(p); return { text: `${r.total} jobs: ${Object.entries(r.counts).filter(([, n]) => n).map(([k, n]) => `${k} ${n}`).join(', ')}`, data: r }; },
  jobs_won: () => { const l = wonJobs(); return { text: l.map((j) => `${j.title} — ${j.company}`).join('\n') || 'None yet.', data: l }; },
  jobs_login_status: (p) => {
    const sites = [].concat(p.sites || []).length ? [].concat(p.sites) : [...new Set(searchList().map((x) => x.site))];
    const l = loginStatus(sites);
    if (!l.length) return { text: 'No sites with a sign-in yet: save searches first.', data: [] };
    return { text: l.map((x) => `- ${x.name}: ${x.signed_in ? `signed in (the user confirmed ${x.at})` : x.skipped ? 'skipped for now' : 'not signed in yet'} — ${x.login_url}`).join('\n'), data: l };
  },
  jobs_login_mark: (p) => {
    const r = loginMark(p);
    return { text: r.signed_in ? `${r.name}: signed in, as the user said. Searches and applications on ${r.name} can run.` : r.skipped ? `${r.name}: skipped for now; leave its searches out.` : `${r.name}: not signed in yet. Ask again when the user is ready.`, data: r };
  },
  jobs_status: () => {
    const r = jobsStatus();
    const t = [
      r.profile ? `Profile: ${r.profile.headline || r.profile.name || 'saved'} (${r.profile.skills} skills)` : 'Profile: none',
      `Searches: ${r.searches.length ? r.searches.map((s) => `${s.site} "${s.query}" (last ${s.lastRunAt || 'never'})`).join('; ') : 'none'}`,
      `Jobs: ${r.total} — ${Object.entries(r.counts).filter(([, n]) => n).map(([s, n]) => `${s} ${n}`).join(', ') || 'none'}; strong matches waiting: ${r.strong}`,
      ...r.warnings.map((w) => `⚠ ${w}`),
    ];
    return { text: t.join('\n'), data: r };
  },
};

export async function runTool(name, params = {}, ctx = {}) {
  const fn = RUN[name];
  if (!fn) return { ok: false, text: `Unknown tool "${name}". Tools: ${Object.keys(RUN).join(', ')}` };
  try {
    const r = await fn(params || {}, { cwd: ctx.cwd || process.cwd() });
    return { ok: r.ok ?? true, text: r.text, data: r.data };
  } catch (e) {
    if (!(e instanceof FixError) && !e.fix) return { ok: false, text: `${e.message}.`, data: { error: e.message } };
    return { ok: false, text: `${e.message}. Fix: ${e.fix}`, data: { error: e.message, fix: e.fix, details: e.details } };
  }
}

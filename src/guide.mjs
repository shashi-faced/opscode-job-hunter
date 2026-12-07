// The steps of a search run, given to the agent by jobs_guide, and the browser tasks the app builds.
import { INBOX_URLS as INBOX_URLS_FOR_TASK, MAIL_PROVIDERS } from './messages.mjs';

export const JOB_FORMAT = `{
  "title": "Senior React Developer",
  "company": "Acme Tech",            // client name on freelance sites, if shown
  "location": "Bengaluru (Hybrid)",
  "salary": "12-18 Lacs PA",         // or "$25-40/hr", "Fixed: $500"; "" when not shown
  "experience": "4-7 Yrs",
  "posted": "3 days ago",
  "url": "https://www.naukri.com/job-listings-...",   // the job's own page, full link
  "description": "Short text shown with the job (up to 500 characters)",
  "remote": false,
  "skills": ["React", "Redux", "TypeScript"],         // the tags shown, if any
  "apply_email": ""                                     // only if the post says to send the CV to an e-mail address
}`;

export function browserTask(search) {
  if (search.recommended) return [
    `Open ${search.url} in the browser: the jobs ${search.site === 'linkedin' ? 'LinkedIn' : 'Naukri'} recommends for the user. READ ONLY: do not click Apply, Easy Apply, Message or Save, and do not change any setting.`,
    'If the page is not the recommended jobs list, open "Recommended jobs" (or "Jobs for you") from the site\'s menu.',
    'If a sign-in, verification or CAPTCHA page appears, hand it to the user (they sign in themselves) and continue when they are done.',
    'From the list (the first page, up to 20 jobs), return ONLY a JSON array, one object per job, in this format:',
    JOB_FORMAT,
    'Copy the text as shown on the page; leave a field "" when it is not shown. Never guess a link: use the link of the job\'s own page.',
  ].join('\n');
  return [
    `Open ${search.url} in the browser. READ ONLY: do not click Apply, Easy Apply, Submit a proposal, Message or Save, and do not change any setting or filter beyond what is needed to see the list.`,
    'If the page does not show results for the search words, type them into the site\'s own search box (searching is fine; nothing else).',
    'If a sign-in, verification or CAPTCHA page appears, hand it to the user (they sign in themselves) and continue when they are done.',
    'From the results list (the first page, up to 20 jobs), return ONLY a JSON array, one object per job, in this format:',
    JOB_FORMAT,
    'Copy the text as shown on the page; leave a field "" when it is not shown. Never guess a link: use the link of the job\'s own page.',
  ].join('\n');
}

export function guide() {
  return `# Job & Freelance Finder: how a search run works

You read job pages, keep the jobs, score them, show the best ones, and write cover letters and proposals (jobs_draft). You never apply, send or message anyone yourself, and never ask the browser to click Apply, Submit or Send: the user applies with one click in the Jobs tab, and the app does the rest.

## 1. Profile (once)
- jobs_cv_read {path} → the CV text.
- From it, propose the profile: headline, skills (the 6-15 that matter most), years of experience, roles wanted, locations and remote, minimum salary in LPA (jobs) and hourly rate in $ (freelance), words to avoid. Ask the user to confirm or change it (ask_question). Use only what the CV or the user says: never add skills or years.
- jobs_profile_set with the confirmed fields.

## 2. Saved searches
- When the user is signed in to Naukri (or LinkedIn), also save its recommended list: jobs_search_add {site: "naukri", kind: "recommended"}. Those are the site's own picks from the user's profile there.
- jobs_search_add {site, query, location} for each site the user wants (job sites: naukri, linkedin, indeed, foundit, shine, timesjobs, hirist, cutshort, wellfound, internshala, weworkremotely; freelance: freelancer, guru, peopleperhour; "other" with url). Suggest 1-3 queries from the roles and top skills.

## 2b. Signing in (the user does it, once per site)
- jobs_login_status shows each site of the saved searches, whether the user confirmed being signed in, and its login_url.
- For each site not signed in: open_sign_in {url: login_url}, then ask_question "I opened <Site> in the browser window. Sign in there yourself (I never see your password). Are you signed in?" with "Yes, I'm signed in" / "Not yet, give me a minute" / "Skip <Site> for now". Record the answer with jobs_login_mark. Never ask for a password or code.
- Naukri, LinkedIn, Indeed and Freelancer are searched only after the user signs in. The other sites' listings are public: they are searched right away, and the user signs in there before applying (jobs_apply_task says so).

## 3. A search run
For each saved search (or the one the user asked for), one at a time:
1. delegate_to_agent to "browser" with the task from jobs_search_list (field "browser_task"), word for word.
2. Take the JSON array from its answer (if it answered in prose, pull the jobs out yourself; never invent one).
3. jobs_add {site, search, jobs}.
Then jobs_score once, and jobs_digest to show the matches.

## 4. Showing matches
A numbered list, best first: score, title, company, place, pay, why it fits (and what does not), link. Ask which to shortlist (jobs_mark "shortlisted") or dismiss ("dismissed"). For a shortlisted job the user may ask for the full text: have the browser open the job's link (read only) and jobs_add it again with the longer description; it is scored again.

## Job format (what the browser returns)
${JOB_FORMAT}
`;
}

/**
 * The Browser Agent's task for one approved application (built for the app; the agent never gets it).
 * On job sites the user's click in the app is the confirmation to submit THIS application; on
 * freelance sites a proposal costs paid credits, so the form is filled and the user sends it.
 *
 * Sites differ and change (a chat panel of questions on Naukri, multi-page forms, pop-ups), so the
 * browser works in a loop: look at the page, decide what it asks, do that, look again. Questions are
 * answered from the facts, the user's saved answers and the CV only; a required question none of them
 * answers is reported (QUESTION lines) for the user to answer once in the Jobs tab.
 * extra: { answers: [{ q, a }] saved by the user, cv: the CV's text }.
 */
export function applyTask(job, profile, auto = null, companySite = 'leave', extra = {}) {
  const submit = !!job.draft?.submit;
  // Job sites only: some jobs are applied to on the company's own website. The user chose per site in
  // the app (Jobs tab → Company websites) whether those are left for later (the default) or filled in.
  const company = job.kind === 'freelance' ? null : companySite === 'fill' ? 'fill' : 'leave';
  const facts = [
    profile?.name && `Name: ${profile.name}`,
    profile?.headline && `Headline: ${profile.headline}`,
    profile?.years != null && `Total years of experience: ${profile.years}`,
    profile?.skills?.length && `Skills: ${profile.skills.join(', ')}`,
    profile?.locations?.length && `Preferred locations: ${profile.locations.join(', ')}${profile.remote ? ' (remote is fine)' : ''}`,
    profile?.remote && !profile?.locations?.length && 'Remote work is fine',
    profile?.cv_path && `CV file to upload when the form asks for one and none is attached: ${profile.cv_path}`,
  ].filter(Boolean);
  const answers = [].concat(extra.answers || []).filter((x) => x && x.q && x.a);
  const cv = String(extra.cv || '').trim().slice(0, 6000);
  const where = `${job.title}${job.company ? ` at ${job.company}` : ''} on ${job.site}`;
  return [
    submit && auto
      ? `USER CONFIRMED: the user switched on automatic applications in the app (jobs scoring ${auto.min_score}+ on ${auto.sites.join(', ')}, up to ${auto.daily_cap} a day). This is one of them: "${where}". Submit only this application, with the text below.`
      : submit
      ? `USER CONFIRMED: the user approved this one application in the app: "${where}". Submit only this application, with the text below.`
      : `The user approved this proposal for "${where}". Fill it in, but do NOT click Send / Submit a proposal: that spends the user's paid credits, so the user sends it.`,
    `Job page: ${job.url}`,
    '',
    'How to work: sites differ and change, and anything can show up, so do not follow a fixed path. Work in a loop: look at the page (snapshot), decide what it is asking for right now, do that one thing, then look again. Go on until the application is sent or you have to stop.',
    '',
    '1. Open the job page. If a sign-in, verification or CAPTCHA page appears, hand it to the user and continue when they are done.',
    '2. Click Apply (or Easy Apply, Apply now, I\'m interested, Submit a proposal).',
    company === 'leave' && '   Company website: if the button says "Apply on company site" (or company website, employer site, apply externally), or Apply takes you to another website, the user chose to leave these for now. Do not fill anything in there and do not create an account. End with RESULT: COMPANY_SITE and the address of the company\'s page if you can see it (the button\'s link, or the page it opened).',
    company === 'fill' && '   Company website: if Apply takes you to the company\'s own website, carry on there and fill in its application form the same way (steps 3 to 5). If it asks you to create an account, sign in or confirm an e-mail, hand that page to the user (they do it themselves; never make up a password) and continue when they are done.',
    company === null && '   If the site sends you to another website, stop there.',
    '3. Then handle whatever the site shows. For example:',
    `   - A chat or questions panel (Naukri asks one question at a time in a side panel: the question, a "Type message here" box or choice buttons, and Save or Send): answer the question (step 4), ${submit ? 'press Save / Send (add confirmed: true if the browser asks for it: this application is confirmed)' : 'press Save / Send, unless it would send the application: then stop there'}, wait a moment, look again, and repeat with the next question until the panel says the application is sent or closes. If the same question comes back, your answer was refused: read the hint (format, range) and correct it.`,
    '   - A form, on one page or several (Next, Continue, Review): fill each field (step 4) and go on.',
    '   - Fields the site already filled from the user\'s account (name, e-mail, phone, CV): leave them as they are. If it asks for a CV and none is attached, upload the CV file named below.',
    '   - A cover letter / message / proposal box: paste the text below EXACTLY, without changing a word. If there is no such box, skip it.',
    '   - Pop-ups: cookie banners (decline what is not needed), "complete your profile", "rate us", "get the app", "similar jobs": close or skip them, unless the site will not go on without it.',
    '   - Ticks this application needs (sharing the CV with this employer, the site\'s terms for applying): tick them. Never tick marketing, newsletters or other offers.',
    '   - "Already applied" / "You applied on …": there is nothing to do. End with RESULT: SENT already applied before.',
    '   - The job is closed, expired or no longer taking applications: end with RESULT: FAILED and say so.',
    '   - A test, assessment, video interview or a call to book: end with RESULT: NEEDS_YOU and say what it asks.',
    '4. Answering questions: answer ONLY from the facts, the user\'s saved answers and the user\'s CV below. Never guess, never invent, and never pick an answer just to get through.',
    '   - The same question in other words gets the saved answer ("Notice period" = "How soon can you join?"). Fit the answer to the field: a number box gets the number only ("30" for 30 days, "4" for 4 years; a salary in the unit the field asks, e.g. 18 LPA is "18" in lakhs or "1800000" in rupees); a choice gets the option that means the same.',
    '   - Total experience comes from the facts. Years with one skill: a saved answer; else only what the CV clearly shows (jobs with dates that name the skill: count those years and round down). A skill the facts, saved answers and CV never mention is a question for the user.',
    '   - Yes/no questions the facts settle can be answered (a city in the preferred locations, or remote work when remote is fine: yes; a skill in the skills: yes, has experience).',
    '   - Optional questions none of them answers: leave them empty (or choose "prefer not to say" when offered).',
    '   - A required question none of them answers: do not answer it. Note every such question you can see (in a chat panel, the current one), then stop, and before the RESULT line write one line per question:',
    '     QUESTION: <the question exactly as the site asks it> | OPTIONS: <choice 1> / <choice 2>     (the OPTIONS part only when the site offers choices)',
    submit
      ? '5. When everything is filled in, look over it once, then click the final Submit / Send / Apply button with confirmed: true (in a chat panel, the last Save sends it). Then look at the page once more: it should say the application was sent ("Applied", "Application submitted", "Thank you for applying").'
      : '5. When the proposal is filled in, stop. Do not click Send or Submit.',
    '6. End your answer with exactly ONE line:',
    '   RESULT: SENT                       (the site showed the application was sent)',
    '   RESULT: READY_FOR_YOU <what is left for the user to click>',
    '   RESULT: NEEDS_YOU <the questions or step the user must answer>     (after the QUESTION lines, if any)',
    '   RESULT: FAILED <why>',
    company === 'leave' && '   RESULT: COMPANY_SITE <the company page\'s address>   (only when Apply leads to the company\'s own website)',
    '',
    'Facts about the user:',
    ...facts.map((f) => `- ${f}`),
    '',
    answers.length ? 'The user\'s saved answers (use them wherever a site asks the same thing):' : 'The user has no saved answers yet.',
    ...answers.map((x) => `- ${x.q} → ${x.a}`),
    ...(cv ? ['', 'The user\'s CV (only for questions about their experience; never copy contact details from it into fields):', '---', cv, '---'] : []),
    '',
    `${job.draft?.kind === 'proposal' ? 'Proposal' : 'Cover letter'} (paste exactly):`,
    '---',
    job.draft?.text || '',
    '---',
  ].filter((l) => l !== false && l !== null && l !== undefined).join('\n');
}

/** The Browser Agent's read-only task for one site's inbox (built for the app). */
export function inboxTask(site, url) {
  return [
    `Open ${url} in the browser (the ${site} messages / inbox). If it is not the inbox, open Messages from the site's menu. READ ONLY: do not reply, send, accept, decline, archive or mark anything.`,
    'If a sign-in, verification or CAPTCHA page appears, hand it to the user (they sign in themselves) and continue when they are done.',
    'Open each of the 10 most recent conversations (fewer if there are fewer) and return ONLY a JSON array, one object per conversation:',
    `{
  "url": "link of the conversation (copy it from the address bar after opening it)",
  "from": "the other person's name",
  "company": "their company or client name, if shown",
  "job_title": "the job or project it is about, if shown",
  "messages": [ { "from": "name", "mine": false, "text": "the message, word for word", "at": "time as shown" } ]   // the last 6 messages, oldest first; mine: true for the user's own
}`,
    'Copy the text as shown. Leave a field "" when it is not shown. Never invent a message.',
  ].join('\n');
}

/** The Browser Agent's task to send one reply the user approved with a click (built for the app). */
export function replyTask(thread) {
  return [
    `USER CONFIRMED: the user approved this one reply in the app, to ${thread.from || thread.company} on ${thread.site}. Send only this reply, in this conversation.`,
    `Conversation: ${thread.url || `the conversation with ${thread.from}${thread.company ? ` (${thread.company})` : ''} in the ${thread.site} inbox: ${INBOX_URLS_FOR_TASK[thread.site] || ''}`}`,
    '',
    '1. Open the conversation. If a sign-in, verification or CAPTCHA page appears, hand it to the user and continue when they are done.',
    '2. Check it is the right conversation (same person, and their last message is there). If not, stop.',
    thread.site === 'webmail'
      ? '3. Click Reply (not Reply all, not Forward), type the reply below EXACTLY, without changing a word, then press Send with confirmed: true. Do not attach anything or click anything else.'
      : '3. Type the reply below EXACTLY, without changing a word, in the message box, then press Send with confirmed: true. Do not attach anything, accept, decline or click anything else.',
    '4. End your answer with exactly ONE line: RESULT: SENT, or RESULT: NEEDS_YOU <why>, or RESULT: FAILED <why>.',
    '',
    'Reply (type exactly):',
    '---',
    thread.reply?.text || '',
    '---',
  ].join('\n');
}

/** The Browser Agent's task to read job mail from a webmail inbox the user signed in to (0.9.0). */
export function webmailTask(source) {
  const def = MAIL_PROVIDERS[source.provider] || MAIL_PROVIDERS.custom;
  return [
    `Open ${source.url} in the browser (the user's ${source.label || def.name} inbox). READ ONLY: do not reply, send, delete, archive, move, label or mark anything as read or unread.`,
    'If a sign-in, verification or CAPTCHA page appears, hand it to the user (they sign in themselves) and continue when they are done.',
    `Find mail about the user's job search from the last 4 days: search the mailbox with its own search box for: ${def.search}. Mail from naukri.com, linkedin.com, indeed.com, recruiters and companies counts; job alert digests ("jobs you may like", newsletters) and ads do not.`,
    'Open each matching conversation (up to 10, newest first) and return ONLY a JSON array, one object per conversation:',
    `{
  "url": "link of the conversation (copy it from the address bar after opening it)",
  "from": "the sender's name",
  "email": "the sender's e-mail address, if shown",
  "company": "their company, if shown",
  "job_title": "the subject line",
  "messages": [ { "from": "name", "mine": false, "text": "the message, word for word (up to 1500 characters)", "at": "time as shown" } ]   // the last 4 messages, oldest first; mine: true for the user's own
}`,
    'Copy the text as shown. Leave a field "" when it is not shown. Never invent a message. Return [] when there is no such mail.',
  ].join('\n');
}

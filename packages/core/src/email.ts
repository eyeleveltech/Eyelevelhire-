// Branded emails, ported from lib/email.js. The wording is now an editable template per email (subject, preheader,
// eyebrow, headline, body); the look (table layout + inline styles so Gmail, Outlook and phones render it) stays in code.
//
// Template language, kept small on purpose so an admin cannot break the layout:
//   {{name}}                         a variable (HTML-escaped)
//   {{#if laptop}}A{{else}}B{{/if}}  show A when the variable is set and not false/empty, else B ({{else}} optional)
//   **bold**                         bold text
//   a blank line                     starts a new paragraph; a single line break stays a line break
//   ## Heading                       a small label
//   1. Title | detail                a numbered step (consecutive lines form one list)
//   [[block]] or [[block Label]]     a designed block filled from the email's data, e.g. [[button Schedule your interview]]

export type TemplateKey =
  | 'screening_link'
  | 'reminder_1'
  | 'reminder_2'
  | 'invitation'
  | 'confirmation'
  | 'day_of'
  | 'rejection'
  | 'interviewer_booking'
  | 'new_lead'
  | 'lead_digest'
  | 'interviewer_day'
  | 'alert';

export interface TemplateContent {
  subject: string;
  preheader: string;
  eyebrow: string;
  headline: string;
  body: string;
}

export interface TemplateDef {
  key: TemplateKey;
  name: string;
  audience: 'candidate' | 'internal';
  /** When the system sends it, for the admin screen. */
  when: string;
  /** Footer line: why the person got this email (candidate emails only). */
  reason: string;
  variables: Record<string, string>;
  blocks: string[];
  defaults: TemplateContent;
}

export type Vars = Record<string, string | number | boolean | null | undefined>;

/** The company's look and links, from the company settings. */
export interface Brand {
  companyName: string;
  logoUrl: string;
  websiteUrl: string;
  privacyUrl: string;
  termsUrl: string;
  replyEmail: string;
  address: string;
  mapUrl: string;
}

export interface Row {
  label: string;
  value: string;
}

/** Structured data the [[blocks]] draw from. Each block renders nothing when its data is missing. */
export interface EmailData {
  link?: string; // [[button]]
  laptop?: boolean; // [[bring]]
  contact?: { name: string; phone: string } | null; // [[contact]]
  slot?: { day: string; time: string; tz: string; tzLong: string; minutes: number }; // [[date_tile]] [[today]] [[interview_card]]
  role?: string;
  details?: Row[]; // [[details]]
  candidate?: Row[]; // [[candidate]]
  aiReview?: Row[]; // [[ai_review]]
  tara?: Row[]; // [[tara]]
  lead?: { name: string; recommendation: string; rows: Row[]; application: Row[] }; // [[lead]]
  leads?: { name: string; role: string; city: string; score: string; recommendation: string }[]; // [[lead_list]]
  schedule?: { time: string; name: string; role: string; phone: string; email: string }[]; // [[schedule]]
  secondaryLink?: { href: string; text: string }; // second button in [[buttons]]
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

// ---------------------------------------------------------------- defaults
const SIGNOFF = 'Warm regards,\n**Talent Acquisition Team**\n{{company_name}}';

const CANDIDATE_VARS = {
  first_name: 'Candidate first name',
  candidate_name: 'Candidate full name',
  role: 'The role they applied for',
  company_name: 'Your company name',
};

export const TEMPLATES: Record<TemplateKey, TemplateDef> = {
  screening_link: {
    key: 'screening_link',
    name: 'Shortlisted: talk to Tara',
    audience: 'candidate',
    when: 'A candidate is moved to Shortlisted (and screening is on for the job).',
    reason: 'You are receiving it because you applied for a position with us.',
    variables: { ...CANDIDATE_VARS, link: 'Their private link', until: 'Last day the link works' },
    blocks: ['button'],
    defaults: {
      subject: 'You are shortlisted: first-round interview with our AI recruiter | {{role}}',
      preheader: 'You are shortlisted for the first round of the {{role}} position.',
      eyebrow: 'You have been shortlisted',
      headline: 'You are shortlisted for the first round.',
      body: `Dear {{first_name}},

Congratulations. After reviewing your application for the **{{role}}** position at {{company_name}}, we have **shortlisted you for the first round**.

Our AI recruiter, **Tara**, would like to interview you. It is a short voice conversation of about 5 minutes, and you can take it on your phone or laptop whenever it suits you.

[[button Start your first-round interview]]

## How it works
1. Open the link and allow your microphone | Use earphones in a quiet place for the best experience.
2. Talk to Tara for about 5 minutes | This is an AI-generated conversation. It is transcribed and recorded for assessment purposes.
3. Choose your interview slot straight after | If it is a good fit, you can schedule your in-person interview on the same page.

Your link is personal to you and stays active until **{{until}}**.

${SIGNOFF}`,
    },
  },
  reminder_1: {
    key: 'reminder_1',
    name: 'Reminder 1: Tara link not used',
    audience: 'candidate',
    when: 'The candidate has not talked to Tara some hours after the link was sent.',
    reason: 'You are receiving it because you applied for a position with us and have not yet completed the conversation.',
    variables: { ...CANDIDATE_VARS, link: 'Their private link', until: 'Last day the link works' },
    blocks: ['button'],
    defaults: {
      subject: 'Reminder: your conversation with our AI recruiter | {{role}}',
      preheader: 'Your application is still open. It takes about 5 minutes.',
      eyebrow: 'Reminder',
      headline: 'Your application is still open.',
      body: `Dear {{first_name}},

You have not had the chance to speak with our AI recruiter yet. Your application for the **{{role}}** position is still open, and the conversation takes only about 5 minutes.

You can start whenever it suits you, on your phone or laptop. Your link is active until **{{until}}**.

[[button Start your first-round interview]]

${SIGNOFF}`,
    },
  },
  reminder_2: {
    key: 'reminder_2',
    name: 'Reminder 2: final reminder',
    audience: 'candidate',
    when: 'Still no conversation some hours after reminder 1.',
    reason: 'You are receiving it because you applied for a position with us and have not yet completed the conversation.',
    variables: { ...CANDIDATE_VARS, link: 'Their private link', until: 'Last day the link works' },
    blocks: ['button'],
    defaults: {
      subject: 'Final reminder: your AI recruiter link expires on {{until}} | {{role}}',
      preheader: 'Final reminder: your link expires on {{until}}.',
      eyebrow: 'Final reminder',
      headline: 'Your link expires soon.',
      body: `Dear {{first_name}},

This is a final reminder about your application for the **{{role}}** position. Your conversation link expires on **{{until}}**, and after that we will not be able to take your application forward.

You can start whenever it suits you, on your phone or laptop. Your link is active until **{{until}}**.

[[button Start your first-round interview]]

${SIGNOFF}`,
    },
  },
  invitation: {
    key: 'invitation',
    name: 'Interview invitation',
    audience: 'candidate',
    when: 'The candidate talked to Tara and said yes, but has not booked a slot after a while. Also sent on Shortlisted when screening is off.',
    reason: 'You are receiving it because you applied for a position with us.',
    variables: { ...CANDIDATE_VARS, link: 'Their private link', laptop: 'Yes when they must bring a laptop', screened: 'Yes when they talked to Tara' },
    blocks: ['button', 'details', 'bring'],
    defaults: {
      subject: 'Interview Invitation: {{role}}{{#if laptop}} | Please Bring Your Laptop{{else}} | {{company_name}}{{/if}}',
      preheader: 'Interview invitation for the {{role}} position. Please schedule your slot.',
      eyebrow: 'Interview invitation',
      headline: 'You are invited to interview with us.',
      body: `Dear {{first_name}},

{{#if screened}}Thank you for speaking with our AI recruiter. As confirmed during the conversation, we{{else}}After reviewing your application, we{{/if}} are pleased to invite you to an in-person interview for the **{{role}}** position at {{company_name}}.

You have not scheduled your slot yet. Please choose a time that suits you using the button below.

[[button Schedule your interview]]

## What happens next
1. Schedule your slot | Choose a date and time on the scheduling page.
2. Receive your confirmation | A confirmation email and a calendar invitation are sent as soon as you submit.
3. Attend in person | Meet our team at the {{company_name}} office in Ekkatuthangal, Chennai.

[[details]]
[[bring]]

We look forward to meeting you.

${SIGNOFF}`,
    },
  },
  confirmation: {
    key: 'confirmation',
    name: 'Interview confirmed',
    audience: 'candidate',
    when: 'Right after a candidate books or changes their slot.',
    reason: 'You are receiving it because you scheduled an interview slot with us.',
    variables: { ...CANDIDATE_VARS, day: 'e.g. Tue, 6 Oct', time: 'e.g. 10:00 AM to 11:00 AM', tz: 'e.g. IST', laptop: 'Yes when they must bring a laptop' },
    blocks: ['date_tile', 'venue', 'contact', 'bring'],
    defaults: {
      subject: 'Interview Confirmed: {{day}}, {{time}} {{tz}}{{#if laptop}} | Please Bring Your Laptop{{/if}}',
      preheader: 'Confirmed for {{day}}, {{time}} {{tz}}. {{#if laptop}}Please bring your laptop.{{/if}}',
      eyebrow: 'Interview confirmed',
      headline: 'Your interview is confirmed.',
      body: `Dear {{first_name}},

Thank you for scheduling your interview for the **{{role}}** position. Your slot is confirmed, and a calendar invitation has been sent to this email address.

[[date_tile]]
[[venue]]
[[contact]]
[[bring]]

Please arrive 10 minutes before your scheduled time. To change your slot, open the scheduling link from our earlier email and select another time.

We look forward to meeting you.

${SIGNOFF}`,
    },
  },
  day_of: {
    key: 'day_of',
    name: 'Interview today',
    audience: 'candidate',
    when: 'The morning of the interview (skipped when they booked the same day or it starts within the hour).',
    reason: 'You are receiving it because you have an interview scheduled with us today.',
    variables: { ...CANDIDATE_VARS, day: 'e.g. Tue, 6 Oct', time: 'e.g. 10:00 AM to 11:00 AM', tz: 'e.g. IST', laptop: 'Yes when they must bring a laptop' },
    blocks: ['today', 'map', 'contact', 'bring'],
    defaults: {
      subject: 'Today: your interview at {{company_name}}, {{time}} {{tz}}',
      preheader: 'Today at {{time}} {{tz}} at {{company_name}}.',
      eyebrow: 'Interview today',
      headline: 'Your interview is today.',
      body: `Dear {{first_name}},

This is a reminder that you have an interview **today** for the **{{role}}** position at {{company_name}}.

[[today]]
[[map Get directions]]
[[contact]]
[[bring]]

Please arrive 10 minutes before your scheduled time. If something has come up and you cannot make it, reply to this email as early as you can.

${SIGNOFF}`,
    },
  },
  rejection: {
    key: 'rejection',
    name: 'Not taken forward (rejection)',
    audience: 'candidate',
    when: 'A candidate is moved to Rejected or Not selected (only when the rejection message is on), after the set delay.',
    reason: 'You are receiving it because you applied for a position with us.',
    variables: { ...CANDIDATE_VARS, interviewed: 'Yes when they had an interview (Not selected)' },
    blocks: [],
    defaults: {
      subject: 'Your application for {{role}} at {{company_name}}',
      preheader: 'An update on your application for the {{role}} position.',
      eyebrow: 'Application update',
      headline: 'Thank you for your interest in {{company_name}}.',
      body: `Dear {{first_name}},

Thank you for {{#if interviewed}}taking the time to meet us and interview{{else}}applying{{/if}} for the **{{role}}** position at {{company_name}}.

After careful consideration, we have decided not to move forward with your application at this time. This was not an easy decision, and it is not a reflection of your potential.

We will keep your details on file and get in touch if a role that matches your profile opens up. You are welcome to apply for other positions with us in the future.

We wish you all the very best.

${SIGNOFF}`,
    },
  },
  interviewer_booking: {
    key: 'interviewer_booking',
    name: 'Interviewer: interview booked or assigned',
    audience: 'internal',
    when: 'A candidate books a slot, or the interviewer of a booked interview is changed.',
    reason: '',
    variables: {
      first_name: 'Interviewer first name',
      name: 'Candidate name',
      role: 'Role',
      day: 'Interview day',
      time: 'Interview time',
      tz: 'Time zone label',
      reassigned: 'Yes when the interview was handed to them',
      company_name: 'Your company name',
    },
    blocks: ['interview_card', 'candidate', 'ai_review', 'tara', 'button'],
    defaults: {
      subject: '{{#if reassigned}}Interview assigned to you{{else}}Interview booked{{/if}}: {{name}} | {{role}} | {{day}}, {{time}} {{tz}}',
      preheader: '{{name}} booked {{day}}, {{time}} {{tz}} for {{role}}.',
      eyebrow: '{{#if reassigned}}Interview assigned to you{{else}}Interview booked{{/if}}',
      headline: '{{#if reassigned}}A candidate is assigned to you.{{else}}A candidate booked an interview.{{/if}}',
      body: `Hi {{first_name}},

{{#if reassigned}}An interview has been **assigned to you**.{{else}}**{{name}}** has booked an interview slot, and you are the assigned interviewer.{{/if}} Details below.

[[interview_card]]
[[candidate]]
[[ai_review]]
[[tara]]
[[button Open the candidate]]

Not the right interviewer? Change the interviewer on the candidate's page. The new person is notified and the calendar is updated.`,
    },
  },
  new_lead: {
    key: 'new_lead',
    name: 'Recruiter: new lead',
    audience: 'internal',
    when: 'A new application is scored and assigned (only when lead emails are on).',
    reason: '',
    variables: { first_name: 'Recruiter first name', name: 'Candidate name', role: 'Role', score: 'AI score', recommendation: 'PROCEED, HOLD or REJECT', company_name: 'Your company name' },
    blocks: ['lead', 'buttons'],
    defaults: {
      subject: 'New lead: {{name}} | {{role}} | AI {{score}}/10 {{recommendation}}',
      preheader: '{{name}} applied for {{role}}. AI: {{score}}/10 {{recommendation}}.',
      eyebrow: 'New lead',
      headline: 'A new application has come in.',
      body: `Hi {{first_name}},

A new application has come in for **{{role}}**, and it is assigned to you.

**Please check the candidate and decide**: Shortlist, Hold or Reject. The candidate is contacted only after you move them to **Shortlisted**.

[[lead]]
[[buttons Open this candidate]]`,
    },
  },
  lead_digest: {
    key: 'lead_digest',
    name: 'Recruiter: new leads summary',
    audience: 'internal',
    when: 'Instead of single lead emails, when more than the set number arrive at once.',
    reason: '',
    variables: { first_name: 'Recruiter first name', count: 'How many', company_name: 'Your company name' },
    blocks: ['lead_list', 'button'],
    defaults: {
      subject: '{{count}} new applications assigned to you',
      preheader: '{{count}} new applications assigned to you.',
      eyebrow: 'New leads',
      headline: '{{count}} new applications for you.',
      body: `Hi {{first_name}},

**{{count}} new applications** have come in and are assigned to you.

**Please check each candidate and decide**: Shortlist, Hold or Reject. A candidate is contacted only after you move them to **Shortlisted**. The best matches are listed first.

[[lead_list]]
[[button Open my candidates]]`,
    },
  },
  interviewer_day: {
    key: 'interviewer_day',
    name: "Interviewer: today's schedule",
    audience: 'internal',
    when: 'Each morning an interviewer has interviews.',
    reason: '',
    variables: { first_name: 'Interviewer first name', count: 'Number of interviews', plural: 'Yes when more than one', day: 'Today', tz: 'Time zone label', company_name: 'Your company name' },
    blocks: ['schedule', 'venue_line'],
    defaults: {
      subject: 'Today: {{count}} interview{{#if plural}}s{{/if}} scheduled | {{day}}',
      preheader: '{{count}} interview{{#if plural}}s{{/if}} today.',
      eyebrow: 'Interviews today',
      headline: 'You have {{count}} interview{{#if plural}}s{{/if}} today.',
      body: `Hi {{first_name}},

You have **{{count}} interview{{#if plural}}s{{/if}} scheduled today**, {{day}}, in person at {{company_name}}. Candidates have been asked to bring their laptop for the practical task.

## Today's schedule ({{tz}})
[[schedule]]
[[venue_line]]

Changed plans? Change the interviewer on the candidate's page and the new person is notified.`,
    },
  },
  alert: {
    key: 'alert',
    name: 'Admin alert',
    audience: 'internal',
    when: 'Something needs an admin, e.g. the AI account has run out of credit or Google was disconnected.',
    reason: '',
    variables: { title: 'What happened', message: 'The details', company_name: 'Your company name' },
    blocks: [],
    defaults: {
      subject: 'Action needed: {{title}}',
      preheader: '{{title}}',
      eyebrow: 'Action needed',
      headline: '{{title}}',
      body: `{{message}}

Nothing is lost: applications stay in the mailbox and are read automatically once this is fixed.`,
    },
  },
};

export const TEMPLATE_KEYS = Object.keys(TEMPLATES) as TemplateKey[];
export const isTemplateKey = (k: string): k is TemplateKey => Object.hasOwn(TEMPLATES, k);

// ---------------------------------------------------------------- the small template language
export const esc = (s: unknown): string =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const truthy = (v: Vars[string]) => v !== undefined && v !== null && v !== false && v !== '' && v !== 0;

const IF_RE = /\{\{#if\s+(\w+)\s*\}\}([\s\S]*?)(?:\{\{else\}\}([\s\S]*?))?\{\{\/if\}\}/g;
const VAR_RE = /\{\{\s*(\w+)\s*\}\}/g;

function applyConditionals(src: string, vars: Vars): string {
  return src.replace(IF_RE, (_m, name: string, yes: string, no = '') => (truthy(vars[name]) ? yes : no));
}

/** Plain text with variables filled in (for the subject and the text version). */
export function fillText(src: string, vars: Vars): string {
  return applyConditionals(src, vars).replace(VAR_RE, (_m, name: string) => String(vars[name] ?? ''));
}

/** HTML: the template's own text is escaped, **bold** becomes <b>, and variable values are escaped and never parsed. */
export function fillInline(src: string, vars: Vars): string {
  const values: string[] = [];
  const marked = applyConditionals(src, vars).replace(VAR_RE, (_m, name: string) => {
    values.push(esc(vars[name] ?? ''));
    return `\u0000${values.length - 1}\u0000`;
  });
  return esc(marked)
    .replace(/\*\*([^*]+?)\*\*/g, '<b>$1</b>')
    .replace(/\u0000(\d+)\u0000/g, (_m, i: string) => values[Number(i)] ?? '');
}

const stripBold = (s: string) => s.replace(/\*\*([^*]+?)\*\*/g, '$1');

/** Variables and blocks a template uses that the email does not know: shown as warnings in the editor. */
export function checkTemplate(key: TemplateKey, content: TemplateContent): string[] {
  const def = TEMPLATES[key];
  const problems: string[] = [];
  const all = [content.subject, content.preheader, content.eyebrow, content.headline, content.body].join('\n');
  for (const m of all.matchAll(/\{\{\s*(?:#if\s+)?(\w+)\s*\}\}/g)) {
    const name = m[1]!;
    if (name !== 'else' && !Object.hasOwn(def.variables, name)) problems.push(`Unknown variable {{${name}}}`);
  }
  const opens = (all.match(/\{\{#if\s/g) ?? []).length;
  const closes = (all.match(/\{\{\/if\}\}/g) ?? []).length;
  if (opens !== closes) problems.push('Every {{#if ...}} needs a matching {{/if}}');
  for (const m of content.body.matchAll(/^\[\[(\w+)/gm)) {
    if (!def.blocks.includes(m[1]!)) problems.push(`Unknown block [[${m[1]}]]`);
  }
  if (!content.subject.trim()) problems.push('The subject is empty');
  return [...new Set(problems)];
}

// ---------------------------------------------------------------- layout pieces (from lib/email.js)
const SANS = "font-family:'Helvetica Neue',Helvetica,Arial,sans-serif;";
const LABEL = `${SANS}font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#5f6b64;font-weight:bold;`;
const tel = (p: string) => p.replace(/[^+\d]/g, '');

const tr = (inner: string, pad = '0 40px 26px') => `<tr><td style="padding:${pad};">${inner}</td></tr>`;

const buttonHtml = (href: string, text: string) => `<tr><td style="padding:22px 40px 10px;">
  <table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="background:#163027;border-radius:10px;">
    <a href="${esc(href)}" style="display:inline-block;padding:15px 30px;${SANS}font-size:15px;font-weight:bold;color:#ffffff;text-decoration:none;">${esc(text)}</a>
  </td></tr></table>
</td></tr>
<tr><td style="padding:0 40px 28px;${SANS}font-size:12px;line-height:19px;color:#6f7a73;">
  If the button does not work, copy this link into your browser:<br><a href="${esc(href)}" style="color:#163027;word-break:break-all;">${esc(href)}</a>
</td></tr>`;

const btnInline = (href: string, text: string, solid = true) =>
  `<table role="presentation" cellpadding="0" cellspacing="0" style="display:inline-block;margin:0 10px 10px 0;"><tr><td style="background:${solid ? '#163027' : '#ffffff'};border:1px solid #163027;border-radius:10px;"><a href="${esc(href)}" style="display:inline-block;padding:13px 24px;${SANS}font-size:14px;font-weight:bold;color:${solid ? '#ffffff' : '#163027'};text-decoration:none;">${esc(text)}</a></td></tr></table>`;

const rowsTable = (rows: Row[], labelWidth = 140) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid #e3e8df;">${rows
    .filter((r) => r.value)
    .map(
      (r) =>
        `<tr><td width="${labelWidth}" valign="top" style="padding:10px 0;border-bottom:1px solid #e3e8df;${LABEL}line-height:20px;">${esc(r.label)}</td><td valign="top" style="padding:10px 0;border-bottom:1px solid #e3e8df;${SANS}font-size:14px;line-height:21px;color:#14201b;">${esc(r.value).replace(/\n/g, '<br>')}</td></tr>`,
    )
    .join('')}</table>`;
const rowsText = (rows: Row[]) =>
  rows
    .filter((r) => r.value)
    .map((r) => `${r.label}: ${r.value}`)
    .join('\n');

const section = (label: string, inner: string) => tr(`<div style="${LABEL}margin-bottom:6px;">${esc(label)}</div>${inner}`, '14px 40px 8px');

const bringRow = (title: string, body: string, strong = false) => `<tr>
  <td width="26" valign="top" style="padding:${strong ? '14px 0 14px 16px' : '9px 0 9px 16px'};${SANS}font-size:14px;color:#163027;font-weight:bold;">&#9656;</td>
  <td valign="top" style="padding:${strong ? '14px 16px 14px 0' : '9px 16px 9px 0'};${SANS}font-size:14px;line-height:21px;color:#14201b;"><b>${title}</b>${body ? `<br><span style="color:#5f6b64;">${body}</span>` : ''}</td>
</tr>`;

const TAG: Record<string, [string, string]> = { PROCEED: ['#e2f0d4', '#2c5a12'], HOLD: ['#fdf0cf', '#7a5a08'], REJECT: ['#f8dcd6', '#8a2a1a'] };
const tag = (rec: string) => {
  const [bg, fg] = TAG[rec] ?? ['#e8ece6', '#3b4a42'];
  return `<span style="display:inline-block;background:${bg};color:${fg};border-radius:6px;padding:3px 10px;${SANS}font-size:12px;font-weight:bold;letter-spacing:1px;">${esc(rec || 'NO SUGGESTION')}</span>`;
};

interface BlockOut {
  html: string;
  text: string;
}
type BlockFn = (d: EmailData, brand: Brand, label: string) => BlockOut | null;

const BLOCKS: Record<string, BlockFn> = {
  button: (d, _b, label) => (d.link ? { html: buttonHtml(d.link, label || 'Open'), text: `${label || 'Open'}: ${d.link}` } : null),
  buttons: (d, _b, label) =>
    d.link
      ? {
          html: tr(`${btnInline(d.link, label || 'Open')}${d.secondaryLink ? btnInline(d.secondaryLink.href, d.secondaryLink.text, false) : ''}`, '18px 40px 30px'),
          text: `${label || 'Open'}: ${d.link}${d.secondaryLink ? `\n${d.secondaryLink.text}: ${d.secondaryLink.href}` : ''}`,
        }
      : null,
  details: (d) => (d.details?.length ? { html: section('Details', rowsTable(d.details, 120)), text: rowsText(d.details) } : null),
  bring: (d) => ({
    html: tr(
      `<div style="${LABEL}margin-bottom:10px;">What to bring</div>
  ${d.laptop ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#fffbd6;border-left:4px solid #ffe600;margin-bottom:6px;">${bringRow('Your laptop (required)', 'After the interview you will complete a short practical task on your own laptop. Please make sure it is fully charged and has the software you normally work with.', true)}</table>` : ''}
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${bringRow('An updated copy of your CV', '')}${bringRow('Your portfolio or work samples', 'Where applicable to the role.')}</table>`,
      '0 40px 30px',
    ),
    text: `${d.laptop ? 'PLEASE BRING YOUR LAPTOP: after the interview you will complete a short practical task on your own laptop. Make sure it is fully charged.\n\n' : ''}Also bring an updated copy of your CV and your portfolio or work samples, where applicable.`,
  }),
  contact: (d) =>
    d.contact?.name && d.contact.phone
      ? {
          html: tr(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f7ee;border-left:4px solid #163027;border-radius:0 10px 10px 0;"><tr><td style="padding:16px 22px;">
    <div style="${LABEL}">Your contact</div>
    <div style="${SANS}font-size:17px;line-height:24px;font-weight:bold;color:#163027;margin-top:4px;">${esc(d.contact.name)}</div>
    <div style="${SANS}font-size:14px;line-height:22px;color:#14201b;"><a href="tel:${esc(tel(d.contact.phone))}" style="color:#14201b;text-decoration:none;">${esc(d.contact.phone)}</a></div>
  </td></tr></table>`),
          text: `Your contact: ${d.contact.name}, ${d.contact.phone}`,
        }
      : null,
  date_tile: (d) => {
    if (!d.slot) return null;
    const [dow = '', rest = ''] = d.slot.day.split(', ');
    const [dnum = '', mon = ''] = rest.split(' ');
    return {
      html: tr(
        `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #d9dfd5;border-radius:12px;"><tr>
    <td width="112" align="center" valign="middle" style="background:#163027;border-radius:11px 0 0 11px;padding:20px 8px;">
      <div style="${SANS}font-size:11px;letter-spacing:2.5px;text-transform:uppercase;color:#d0e898;font-weight:bold;">${esc(mon)}</div>
      <div style="${SANS}font-size:44px;line-height:48px;font-weight:bold;color:#ffffff;">${esc(dnum)}</div>
      <div style="${SANS}font-size:12px;color:#9fb5a7;">${esc(dow)}</div>
    </td>
    <td valign="middle" style="padding:18px 22px;">
      <div style="${LABEL}">Your interview</div>
      <div style="${SANS}font-size:21px;line-height:27px;font-weight:bold;color:#14201b;margin-top:5px;">${esc(d.slot.time)}</div>
      <div style="${SANS}font-size:13px;line-height:20px;color:#5f6b64;margin-top:3px;">${esc(d.slot.tzLong)} &nbsp;|&nbsp; In person &nbsp;|&nbsp; About ${esc(minutesLabel(d.slot.minutes))}</div>
    </td>
  </tr></table>`,
        '22px 40px 28px',
      ),
      text: `Date: ${d.slot.day}\nTime: ${d.slot.time} ${d.slot.tz}\nFormat: In person, about ${minutesLabel(d.slot.minutes)}`,
    };
  },
  venue: (_d, b) =>
    b.address
      ? {
          html: tr(
            `<div style="${LABEL}margin-bottom:8px;">Venue</div>
  <div style="${SANS}font-size:14px;line-height:22px;color:#14201b;">${esc(b.address)}</div>
  ${b.mapUrl ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:12px;"><tr><td style="border:1px solid #163027;border-radius:8px;"><a href="${esc(b.mapUrl)}" style="display:inline-block;padding:9px 16px;${SANS}font-size:13px;font-weight:bold;color:#163027;text-decoration:none;">View on Google Maps</a></td></tr></table>` : ''}`,
            '0 40px 30px',
          ),
          text: `Venue: ${b.address}${b.mapUrl ? `\nMap: ${b.mapUrl}` : ''}`,
        }
      : null,
  venue_line: (_d, b) =>
    b.address ? { html: tr(`<span style="${SANS}font-size:13px;line-height:21px;color:#5f6b64;">Venue: ${esc(b.address)}</span>`, '16px 40px 8px'), text: `Venue: ${b.address}` } : null,
  today: (d, b) =>
    d.slot
      ? {
          html: tr(
            `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f7ee;border-left:4px solid #163027;border-radius:0 10px 10px 0;">
    <tr><td style="padding:20px 24px;">
      <div style="${LABEL}">Today, ${esc(d.slot.day)}</div>
      <div style="${SANS}font-size:26px;line-height:32px;font-weight:bold;color:#163027;margin-top:6px;">${esc(d.slot.time)} ${esc(d.slot.tz)}</div>
      <div style="${SANS}font-size:14px;line-height:22px;color:#14201b;margin-top:12px;"><b>${esc(b.companyName)}</b><br>${esc(b.address)}</div>
    </td></tr>
  </table>`,
            '22px 40px 8px',
          ),
          text: `Today, ${d.slot.day}\nTime: ${d.slot.time} ${d.slot.tz}\nVenue: ${b.address}`,
        }
      : null,
  map: (_d, b, label) =>
    b.mapUrl
      ? {
          html: tr(
            `<table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="background:#163027;border-radius:10px;"><a href="${esc(b.mapUrl)}" style="display:inline-block;padding:14px 28px;${SANS}font-size:15px;font-weight:bold;color:#ffffff;text-decoration:none;">${esc(label || 'Get directions')}</a></td></tr></table>`,
            '18px 40px 28px',
          ),
          text: `${label || 'Directions'}: ${b.mapUrl}`,
        }
      : null,
  interview_card: (d, b) =>
    d.slot
      ? {
          html: tr(
            `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f7ee;border-left:4px solid #163027;border-radius:0 10px 10px 0;"><tr><td style="padding:18px 22px;">
    <div style="${LABEL}">${esc(d.slot.day)}</div>
    <div style="${SANS}font-size:24px;line-height:30px;font-weight:bold;color:#163027;margin-top:4px;">${esc(d.slot.time)} ${esc(d.slot.tz)}</div>
    <div style="${SANS}font-size:14px;color:#14201b;margin-top:8px;">${esc(d.role ?? '')} &nbsp;|&nbsp; In person, ${esc(b.companyName)}</div>
  </td></tr></table>`,
            '22px 40px 8px',
          ),
          text: `When: ${d.slot.day}, ${d.slot.time} ${d.slot.tz} (in person, ${b.companyName})\nRole: ${d.role ?? ''}`,
        }
      : null,
  candidate: (d) => (d.candidate?.length ? { html: section('Candidate', rowsTable(d.candidate, 150)), text: rowsText(d.candidate) } : null),
  ai_review: (d) =>
    d.aiReview?.some((r) => r.value) ? { html: section('AI review of the application', rowsTable(d.aiReview, 150)), text: `AI review\n${rowsText(d.aiReview)}` } : null,
  tara: (d) =>
    d.tara?.some((r) => r.value) ? { html: section('What the candidate told Tara', rowsTable(d.tara, 150)), text: `Told Tara\n${rowsText(d.tara)}` } : null,
  lead: (d) =>
    d.lead
      ? {
          html:
            tr(`<div style="${LABEL}margin-bottom:6px;">${esc(d.lead.name)} &nbsp; ${tag(d.lead.recommendation)}</div>${rowsTable(d.lead.rows)}`, '22px 40px 6px') +
            section('Application', rowsTable(d.lead.application)),
          text: `${d.lead.name} (${d.lead.recommendation || 'no suggestion'})\n${rowsText(d.lead.rows)}\n${rowsText(d.lead.application)}`,
        }
      : null,
  lead_list: (d) => {
    if (!d.leads?.length) return null;
    const sorted = d.leads.slice().sort((a, b) => Number(b.score || 0) - Number(a.score || 0));
    const shown = sorted.slice(0, 30);
    const more = sorted.length - shown.length;
    const rows = shown
      .map(
        (l) =>
          `<tr><td style="padding:10px 0;border-bottom:1px solid #e3e8df;${SANS}font-size:14px;line-height:20px;color:#14201b;"><b>${esc(l.name)}</b><br><span style="color:#5f6b64;">${esc(l.role)}${l.city ? ' | ' + esc(l.city) : ''}</span></td><td align="right" valign="top" style="padding:10px 0;border-bottom:1px solid #e3e8df;white-space:nowrap;${SANS}font-size:14px;">${esc(l.score || '-')} / 10 &nbsp; ${tag(l.recommendation)}</td></tr>`,
      )
      .join('');
    return {
      html: tr(
        `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid #e3e8df;">${rows}</table>${more > 0 ? `<div style="${SANS}font-size:13px;color:#5f6b64;padding-top:12px;">and ${more} more. Open your candidates to see all of them.</div>` : ''}`,
        '18px 40px 6px',
      ),
      text: shown.map((l) => `- ${l.name} | ${l.role} | ${l.score || '-'}/10 ${l.recommendation}`).join('\n') + (more > 0 ? `\nand ${more} more` : ''),
    };
  },
  schedule: (d) =>
    d.schedule?.length
      ? {
          html: tr(
            `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid #e3e8df;">${d.schedule
              .map(
                (it) =>
                  `<tr><td width="150" valign="top" style="padding:12px 0;border-bottom:1px solid #e3e8df;${SANS}font-size:14px;line-height:20px;font-weight:bold;color:#163027;">${esc(it.time)}</td><td valign="top" style="padding:12px 0;border-bottom:1px solid #e3e8df;${SANS}font-size:14px;line-height:21px;color:#14201b;"><b>${esc(it.name)}</b><br><span style="color:#5f6b64;">${esc(it.role)}</span><br>${esc(it.phone)}${it.email ? ' | ' + esc(it.email) : ''}</td></tr>`,
              )
              .join('')}</table>`,
            '0 40px 6px',
          ),
          text: d.schedule.map((it) => `${it.time}: ${it.name} | ${it.role} | ${it.phone}`).join('\n'),
        }
      : null,
};

function minutesLabel(m: number): string {
  if (m % 60 === 0) return m === 60 ? '1 hour' : `${m / 60} hours`;
  return `${m} minutes`;
}

// ---------------------------------------------------------------- body + shell
function renderBody(body: string, vars: Vars, data: EmailData, brand: Brand): { html: string; text: string } {
  const src = applyConditionals(body, vars);
  const html: string[] = [];
  const text: string[] = [];
  let para: string[] = [];
  let steps: { title: string; detail: string }[] = [];
  let heading = '';
  let first = true;

  const flushPara = () => {
    if (!para.length) return;
    const raw = para.join('\n');
    html.push(
      `<tr><td style="padding:${first ? 34 : 4}px 40px 18px;${SANS}font-size:15px;line-height:24px;color:#14201b;">${para.map((l) => fillInline(l, vars)).join('<br>')}</td></tr>`,
    );
    text.push(stripBold(fillText(raw, vars)));
    para = [];
    first = false;
  };
  const flushHeading = () => {
    if (!heading) return;
    html.push(tr(`<div style="${LABEL}">${fillInline(heading, vars)}</div>`, '14px 40px 4px'));
    text.push(fillText(heading, vars).toUpperCase());
    heading = '';
  };
  const flushSteps = () => {
    if (!steps.length) return;
    const items = steps
      .map(
        (s, i) => `<tr><td width="46" valign="top" style="padding:0 0 16px;">
  <table role="presentation" cellpadding="0" cellspacing="0"><tr><td width="30" height="30" align="center" style="background:#163027;border-radius:15px;${SANS}font-size:13px;font-weight:bold;color:#d0e898;">${i + 1}</td></tr></table></td>
  <td valign="top" style="padding:4px 0 16px;${SANS}font-size:14px;line-height:21px;color:#14201b;"><b>${fillInline(s.title, vars)}</b>${s.detail ? `<br><span style="color:#5f6b64;">${fillInline(s.detail, vars)}</span>` : ''}</td></tr>`,
      )
      .join('');
    html.push(
      tr(`${heading ? `<div style="${LABEL}margin-bottom:16px;">${fillInline(heading, vars)}</div>` : ''}<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${items}</table>`, '6px 40px 14px'),
    );
    text.push(
      (heading ? `${fillText(heading, vars)}:\n` : '') +
        steps.map((s, i) => `${i + 1}. ${stripBold(fillText(s.title, vars))}${s.detail ? `: ${stripBold(fillText(s.detail, vars))}` : ''}`).join('\n'),
    );
    steps = [];
    heading = '';
  };

  for (const line of src.split(/\r?\n/)) {
    const t = line.trim();
    const block = /^\[\[(\w+)(?:\s+([^\]]*))?\]\]$/.exec(t);
    const step = /^\d+\.\s+(.+?)(?:\s+\|\s+(.+))?$/.exec(t);
    if (block) {
      flushPara();
      flushSteps();
      flushHeading();
      const fn = BLOCKS[block[1]!];
      const out = fn?.(data, brand, fillText(block[2] ?? '', vars).trim());
      if (out) {
        html.push(out.html);
        text.push(out.text);
        first = false;
      }
    } else if (t.startsWith('## ')) {
      flushPara();
      flushSteps();
      flushHeading();
      heading = t.slice(3);
    } else if (step) {
      flushPara();
      steps.push({ title: step[1]!, detail: step[2] ?? '' });
    } else if (!t) {
      flushPara();
      flushSteps();
    } else {
      flushSteps();
      flushHeading();
      para.push(t);
    }
  }
  flushPara();
  flushSteps();
  flushHeading();
  return { html: html.join('\n'), text: text.join('\n\n') };
}

function shell(o: { brand: Brand; preheader: string; eyebrow: string; headline: string; inner: string; reason: string; internal: boolean; year: number }): string {
  const b = o.brand;
  const logo = b.logoUrl
    ? `<img src="${esc(b.logoUrl)}" width="84" alt="${esc(b.companyName)}" style="display:block;border:0;width:84px;height:auto;color:#d0e898;font-size:16px;font-weight:bold;">`
    : `<span style="${SANS}font-size:16px;font-weight:bold;color:#d0e898;">${esc(b.companyName)}</span>`;
  const reply = b.replyEmail ? ` For any questions, reply to this email or write to <a href="mailto:${esc(b.replyEmail)}" style="color:#163027;">${esc(b.replyEmail)}</a>.` : ' For any questions, reply to this email.';
  const footer = o.internal
    ? `<b style="color:#14201b;">This is an internal, automatically generated email</b> from the ${esc(b.companyName)} recruitment system. Candidate details are confidential: please do not forward this email.`
    : `<b style="color:#14201b;">This is an automatically generated email</b> from the ${esc(b.companyName)} recruitment system. ${esc(o.reason)}${reply}${b.privacyUrl ? `<br><br>Your application information is handled in accordance with our <a href="${esc(b.privacyUrl)}" style="color:#163027;">Privacy Policy</a>.` : ''}`;
  const links = [
    b.websiteUrl ? `<a href="${esc(b.websiteUrl)}" style="color:#163027;font-weight:bold;text-decoration:none;">${esc(b.websiteUrl.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''))}</a>` : '',
    b.privacyUrl ? `<a href="${esc(b.privacyUrl)}" style="color:#6f7a73;">Privacy Policy</a>` : '',
    b.termsUrl ? `<a href="${esc(b.termsUrl)}" style="color:#6f7a73;">Terms &amp; Conditions</a>` : '',
  ].filter(Boolean);
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#eef1ea;">
<span style="display:none;max-height:0;overflow:hidden;opacity:0;">${esc(o.preheader)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef1ea;padding:32px 12px;"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;${SANS}color:#14201b;">
<tr><td style="background:#163027;border-radius:14px 14px 0 0;padding:28px 40px 0;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
    <td>${logo}</td>
    <td align="right" style="${SANS}font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#9fb5a7;font-weight:bold;">Talent Acquisition</td>
  </tr></table>
</td></tr>
<tr><td style="background:#163027;padding:34px 40px 36px;">
  <div style="${SANS}font-size:11px;letter-spacing:2.5px;text-transform:uppercase;color:#d0e898;font-weight:bold;">${esc(o.eyebrow)}</div>
  <div style="${SANS}font-size:30px;line-height:35px;font-weight:bold;color:#ffffff;letter-spacing:-0.5px;margin-top:12px;">${esc(o.headline)}</div>
  <table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:20px;"><tr><td width="44" height="4" style="background:#ffe600;font-size:0;line-height:0;">&nbsp;</td></tr></table>
</td></tr>
<tr><td style="background:#ffffff;padding:0;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${o.inner}</table>
</td></tr>
<tr><td style="background:#ffffff;border-top:1px solid #e3e8df;border-radius:0 0 14px 14px;padding:24px 40px 28px;${SANS}font-size:12px;line-height:19px;color:#6f7a73;">${footer}</td></tr>
<tr><td align="center" style="padding:22px 20px 0;${SANS}font-size:12px;line-height:20px;color:#6f7a73;">
  ${links.join(' &nbsp;|&nbsp; ')}${links.length ? '<br>' : ''}
  &copy; ${o.year} ${esc(b.companyName)}
</td></tr>
</table></td></tr></table></body></html>`;
}

/** Renders one email. `content` is the company's edited template, or the default. */
export function renderEmail(key: TemplateKey, content: TemplateContent, vars: Vars, data: EmailData, brand: Brand, now = new Date()): RenderedEmail {
  const def = TEMPLATES[key];
  const internal = def.audience === 'internal';
  const v: Vars = { company_name: brand.companyName, ...vars };
  const body = renderBody(content.body, v, data, brand);
  const html = shell({
    brand,
    preheader: fillText(content.preheader, v),
    eyebrow: fillText(content.eyebrow, v),
    headline: fillText(content.headline, v),
    inner: body.html,
    reason: def.reason,
    internal,
    year: now.getUTCFullYear(),
  });
  const footer = internal
    ? 'Internal email. Candidate details are confidential.'
    : `--\nThis is an automatically generated email from the ${brand.companyName} recruitment system.${brand.replyEmail ? ` For questions, reply to this email or write to ${brand.replyEmail}.` : ''}${brand.privacyUrl ? `\nPrivacy Policy: ${brand.privacyUrl}` : ''}`;
  const subject = fillText(content.subject, v).replace(/\s+/g, ' ').trim();
  return { subject, html, text: `${body.text}\n\n${footer}`.replace(/\n{3,}/g, '\n\n') };
}

/** Sample data for the editor's preview and "send me a test". */
export function sampleEmail(key: TemplateKey, appUrl: string): { vars: Vars; data: EmailData } {
  const slot = { day: 'Tue, 6 Oct', time: '10:00 AM to 11:00 AM', tz: 'IST', tzLong: 'India Standard Time', minutes: 60 };
  const link = `${appUrl.replace(/\/$/, '')}/c/sample-link`;
  const base: Vars = {
    first_name: 'Priya',
    candidate_name: 'Priya Raman',
    name: 'Priya Raman',
    role: 'Graphic Designer',
    link,
    until: '2026-10-13',
    day: slot.day,
    time: slot.time,
    tz: slot.tz,
    laptop: true,
    screened: true,
    reassigned: false,
    score: 8,
    recommendation: 'PROCEED',
    count: 3,
    plural: true,
    title: 'New applications cannot be read: AI credit has run out',
    message: 'The Claude (Anthropic) account that reads and scores applications has no credit left, so new applications are waiting unread.',
  };
  const data: EmailData = {
    link,
    laptop: true,
    contact: { name: 'Akmal', phone: '+91 98765 43210' },
    slot,
    role: 'Graphic Designer',
    details: [
      { label: 'Position', value: 'Graphic Designer' },
      { label: 'Format', value: 'In-person interview, about 1 hour' },
    ],
    candidate: [
      { label: 'Name', value: 'Priya Raman' },
      { label: 'Phone', value: '9876543210' },
      { label: 'Email', value: 'priya@example.com' },
    ],
    aiReview: [
      { label: 'Fit score', value: '8 / 10 (PROCEED)' },
      { label: 'Strengths', value: 'Strong Behance portfolio; brand identity work' },
      { label: 'Gaps', value: 'Little motion design' },
    ],
    tara: [
      { label: 'Location', value: 'Chennai' },
      { label: 'Expected CTC', value: '4.5 LPA' },
    ],
    lead: {
      name: 'Priya Raman',
      recommendation: 'PROCEED',
      rows: [
        { label: 'AI fit score', value: '8 / 10' },
        { label: 'Why', value: 'Score 8/10, meets the cutoff of 7.' },
      ],
      application: [
        { label: 'City', value: 'Chennai' },
        { label: 'Received', value: '2026-10-05 11:20' },
      ],
    },
    leads: [
      { name: 'Priya Raman', role: 'Graphic Designer', city: 'Chennai', score: '8', recommendation: 'PROCEED' },
      { name: 'Arun K', role: 'Video Editor', city: 'Madurai', score: '6', recommendation: 'HOLD' },
      { name: 'Sana M', role: 'Copywriter', city: '', score: '4', recommendation: 'REJECT' },
    ],
    schedule: [
      { time: '10:00 AM to 11:00 AM', name: 'Priya Raman', role: 'Graphic Designer', phone: '9876543210', email: 'priya@example.com' },
      { time: '11:00 AM to 12:00 PM', name: 'Arun K', role: 'Video Editor', phone: '9123456780', email: '' },
    ],
    secondaryLink: { href: `${appUrl.replace(/\/$/, '')}/admin/candidates?owner=me`, text: 'My candidates' },
  };
  return { vars: base, data };
}

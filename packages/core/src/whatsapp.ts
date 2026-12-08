// WhatsApp messages go out through Meta's WhatsApp Cloud API. A business can only start a WhatsApp conversation with
// a template Meta has approved, so the texts are fixed here: an admin creates each one, word for word, in WhatsApp
// Manager (category Utility), and the app fills in the {{1}}, {{2}}... parts. The admin panel shows this list.
//
// [company] in a text is replaced by the company name from Settings > Company, and a button's url starts at the
// app's own address, so the admin panel shows the exact text to paste.

export interface WaButton {
  /** The button's label (25 characters at most). */
  text: string;
  /** Path after the app's address. "{{1}}" at the end = the part the app fills in for each message. */
  path: string;
  /** Sample for the {{1}} part, which Meta asks for. */
  example?: string;
}

export interface WaTemplate {
  /** The template name in WhatsApp Manager. */
  name: string;
  /** Who gets it and when, for the admin panel. */
  when: string;
  /** The body to paste into WhatsApp Manager. *bold* is WhatsApp's bold. */
  body: string;
  footer: string;
  button?: WaButton;
  /** What each {{n}} in the body is, in order. */
  params: string[];
  /** Sample values Meta asks for when the template is submitted. */
  example: string[];
}

const FOOTER = '[company] · Hiring team';

export const WA_TEMPLATES = {
  screening_link: {
    name: 'el_tara_link',
    when: 'Candidate is shortlisted',
    body: `Hi {{1}} 👋

Thank you for applying for the *{{2}}* role at [company]. You have been shortlisted for the next step!

The next step is a short voice conversation with Tara, our AI recruiter. It takes about 5 minutes and works on your phone or laptop.

📅 Please complete it by *{{3}}*.

Tap the button below to begin.`,
    footer: FOOTER,
    button: { text: 'Talk to Tara', path: '/c/{{1}}', example: 'k3Jd8sLq0aZx' },
    params: ['first name', 'role', 'last day the link works'],
    example: ['Priya', 'Graphic Designer', 'Mon, 14 Dec'],
  },
  screening_reminder: {
    name: 'el_tara_reminder',
    when: 'Candidate has not talked to Tara yet (reminders)',
    body: `Hi {{1}}, a friendly reminder 😊

Your short voice conversation with Tara for the *{{2}}* role is still waiting for you. It takes only about 5 minutes.

📅 The link works until *{{3}}*.

Tap the button below whenever you are ready.`,
    footer: FOOTER,
    button: { text: 'Talk to Tara', path: '/c/{{1}}', example: 'k3Jd8sLq0aZx' },
    params: ['first name', 'role', 'last day the link works'],
    example: ['Priya', 'Graphic Designer', 'Mon, 14 Dec'],
  },
  interview_invite: {
    name: 'el_interview_invite',
    when: 'Invitation to book an interview slot',
    body: `Hi {{1}} 🎉

We would like to meet you for an in-person interview for the *{{2}}* role at [company].

🎒 *Please bring:* {{3}}.

Please pick a date and time that suits you using the button below.

See you soon!`,
    footer: FOOTER,
    button: { text: 'Book my interview', path: '/c/{{1}}', example: 'k3Jd8sLq0aZx' },
    params: ['first name', 'role', 'what to bring (laptop when the job asks for it)'],
    example: ['Priya', 'Graphic Designer', 'your laptop (fully charged, for a short practical task after the interview), your CV and samples of your work'],
  },
  interview_confirmed: {
    name: 'el_interview_booked',
    when: 'Candidate booked (or changed) an interview slot',
    body: `Hi {{1}}, your interview is confirmed ✅

*Role:* {{2}}
*Date:* {{3}}
*Time:* {{4}}
*Venue:* {{5}}

🎒 *Please bring:* {{6}}.

If you need to change the time, use the button below. We look forward to meeting you!`,
    footer: FOOTER,
    button: { text: 'Change time', path: '/c/{{1}}', example: 'k3Jd8sLq0aZx' },
    params: ['first name', 'role', 'date', 'time', 'venue', 'what to bring (laptop when the job asks for it)'],
    example: ['Priya', 'Graphic Designer', 'Monday, 14 Dec', '11:00 AM IST', '43, 2nd Cross Street, Defence Colony, Ekkatuthangal, Chennai 600032', 'your laptop (fully charged, for a short practical task after the interview), your CV and samples of your work'],
  },
  interview_today: {
    name: 'el_interview_today',
    when: 'Morning of the interview',
    body: `Good morning {{1}} ☀️

A reminder that your interview for the *{{2}}* role is *today at {{3}}*.

📍 {{4}}

🎒 *Please bring:* {{5}}.

See you soon!`,
    footer: FOOTER,
    params: ['first name', 'role', 'time', 'venue', 'what to bring (laptop when the job asks for it)'],
    example: ['Priya', 'Graphic Designer', '11:00 AM IST', '43, 2nd Cross Street, Defence Colony, Ekkatuthangal, Chennai 600032', 'your laptop (fully charged, for a short practical task after the interview), your CV and samples of your work'],
  },
  application_update: {
    name: 'el_application_update',
    when: 'Candidate is rejected or not selected (when the rejection message is on)',
    body: `Hi {{1}}, this is an update on your application for the *{{2}}* role at [company].

After careful review, we will not be moving forward with your application at this time. Thank you for the time and interest you have shown.

We will keep your details on file and contact you if a suitable role opens up. We wish you all the best.`,
    footer: FOOTER,
    params: ['first name', 'role'],
    example: ['Priya', 'Graphic Designer'],
  },
  team_new_lead: {
    name: 'el_team_new_candidate',
    when: 'Team: a new candidate for your job was scored by AI',
    body: `Hi {{1}}, a new candidate is waiting for your review 📋

*Name:* {{2}}
*Role:* {{3}}
*AI fit score:* {{4}}

Tap the button below to open the application and decide.`,
    footer: FOOTER,
    button: { text: 'Review candidate', path: '/admin/candidates/{{1}}', example: '3f1c9a52-7d4e-4b8a-9c11-2e5f6a7b8c9d' },
    params: ['team member first name', 'candidate name', 'role', 'AI score'],
    example: ['Thanujaa', 'Priya Kumar', 'Social Media Intern', '8/10'],
  },
  // Meta files a short "N new candidates are waiting" with a fixed link as Marketing. Worded as an account update
  // with the count and the roles, it reads as what it is: a work item for this person.
  team_lead_digest: {
    name: 'el_team_pending_reviews',
    when: 'Team: several candidates for your jobs at once',
    body: `Hi {{1}}, this is an update on the job applications assigned to you.

*Waiting for your review:* {{2}} applications
*Roles:* {{3}}

Please open the list to approve or reject each application.`,
    footer: FOOTER,
    button: { text: 'View applications', path: '/admin/candidates?owner=me&stage=ai_scored' },
    params: ['team member first name', 'number of applications', 'the roles'],
    example: ['Thanujaa', '5', 'Social Media Intern, Video Editor'],
  },
  team_interview_booked: {
    name: 'el_team_interview_booked',
    when: 'Team: a candidate booked an interview with you',
    body: `Hi {{1}}, a new interview has been booked with you 📅

*Candidate:* {{2}}
*Role:* {{3}}
*Date:* {{4}}
*Time:* {{5}}

It is also in your Google Calendar. Tap the button below to see the candidate's details.`,
    footer: FOOTER,
    button: { text: 'View candidate', path: '/admin/candidates/{{1}}', example: '3f1c9a52-7d4e-4b8a-9c11-2e5f6a7b8c9d' },
    params: ['interviewer first name', 'candidate name', 'role', 'date', 'time'],
    example: ['Thanujaa', 'Priya Kumar', 'Social Media Intern', 'Monday, 14 Dec', '11:00 AM IST'],
  },
} as const satisfies Record<string, WaTemplate>;

export type WaTemplateKey = keyof typeof WA_TEMPLATES;
export const WA_TEMPLATE_KEYS = Object.keys(WA_TEMPLATES) as WaTemplateKey[];

/** A template as it is pasted into WhatsApp Manager: company name filled in, button url complete. */
export function waTemplateText(key: WaTemplateKey, company: string, appUrl: string) {
  const t: WaTemplate = WA_TEMPLATES[key];
  const fill = (s: string) => s.replaceAll('[company]', company);
  const base = appUrl.replace(/\/$/, '');
  const button = t.button
    ? {
        text: t.button.text,
        url: `${base}${t.button.path}`,
        dynamic: t.button.path.includes('{{1}}'),
        example: t.button.example ? `${base}${t.button.path.replace('{{1}}', t.button.example)}` : null,
      }
    : null;
  return { key, name: t.name, when: t.when, body: fill(t.body), footer: fill(t.footer), button, params: t.params, example: t.example };
}

/** "Please bring: ..." in the interview messages. The laptop is asked for when the job says so, as in the emails. */
export const waBring = (laptop: boolean) =>
  laptop ? 'your laptop (fully charged, for a short practical task after the interview), your CV and samples of your work' : 'your CV and samples of your work';

/** Whether the template's button needs a value for each message (the candidate's link, the application id). */
export const waButtonIsDynamic = (key: WaTemplateKey) => !!(WA_TEMPLATES[key] as WaTemplate).button?.path.includes('{{1}}');

/**
 * A phone number as WhatsApp wants it: country code and number, digits only ("919876543210"). Indian numbers are
 * the default: 10 digits starting 6-9 get "91" in front. Returns null when it cannot be a mobile number.
 */
export function waPhone(raw: string | null | undefined): string | null {
  const s = (raw ?? '').trim();
  if (!s) return null;
  const international = s.startsWith('+') || s.startsWith('00');
  let d = s.replace(/\D/g, '');
  if (s.startsWith('00')) d = d.slice(2);
  if (!international) {
    if (/^[6-9]\d{9}$/.test(d)) return `91${d}`;
    if (/^0[6-9]\d{9}$/.test(d)) return `91${d.slice(1)}`;
    if (/^91[6-9]\d{9}$/.test(d)) return d;
    return null;
  }
  return /^[1-9]\d{9,14}$/.test(d) ? d : null;
}

/** Meta refuses template values with new lines, tabs, more than 4 spaces in a row, or nothing at all. */
export function waParam(v: unknown): string {
  const s = String(v ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim()
    .slice(0, 700);
  return s || '-';
}

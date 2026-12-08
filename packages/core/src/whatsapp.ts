// WhatsApp messages go out through Meta's WhatsApp Cloud API. A business can only start a WhatsApp conversation with
// a template Meta has approved, so the texts are fixed here: an admin creates each one, word for word, in WhatsApp
// Manager (category Utility), and the app fills in the {{1}}, {{2}}... parts. The admin panel shows this list.

export interface WaTemplate {
  /** The template name in WhatsApp Manager. */
  name: string;
  /** Who gets it and when, for the admin panel. */
  when: string;
  /** The body to paste into WhatsApp Manager. */
  body: string;
  /** What each {{n}} is, in order. */
  params: string[];
  /** Sample values Meta asks for when the template is submitted. */
  example: string[];
}

export const WA_TEMPLATES = {
  screening_link: {
    name: 'hire_screening_link',
    when: 'Candidate is shortlisted (with the Tara link)',
    body: 'Hi {{1}}, thank you for applying for the {{2}} role at {{3}}. The next step is a short voice conversation with Tara, our AI recruiter. It takes about 5 minutes on your phone or laptop. Start here: {{4}} The link works until {{5}}. All the best!',
    params: ['first name', 'role', 'company', 'Tara link', 'last day the link works'],
    example: ['Priya', 'Graphic Designer', 'EyeLevel Growth Studio', 'https://interview.theeyelevelstudio.com/c/abc123', '15 Dec 2026'],
  },
  screening_reminder: {
    name: 'hire_screening_reminder',
    when: 'Reminder when the candidate has not talked to Tara yet',
    body: 'Hi {{1}}, a quick reminder: your short voice conversation with Tara for the {{2}} role is still waiting. It takes about 5 minutes: {{3}} The link works until {{4}}. We look forward to hearing from you.',
    params: ['first name', 'role', 'Tara link', 'last day the link works'],
    example: ['Priya', 'Graphic Designer', 'https://interview.theeyelevelstudio.com/c/abc123', '15 Dec 2026'],
  },
  interview_invite: {
    name: 'hire_interview_invite',
    when: 'Invitation to book an interview slot',
    body: 'Hi {{1}}, we would like to meet you for an in-person interview for the {{2}} role at {{3}}. Please pick a time that suits you here: {{4}} See you soon.',
    params: ['first name', 'role', 'company', 'booking link'],
    example: ['Priya', 'Graphic Designer', 'EyeLevel Growth Studio', 'https://interview.theeyelevelstudio.com/c/abc123'],
  },
  interview_confirmed: {
    name: 'hire_interview_confirmed',
    when: 'Candidate booked (or changed) an interview slot',
    body: 'Hi {{1}}, your interview for the {{2}} role is booked for {{3}} at {{4}}. Venue: {{5}}. To change the time, use this link: {{6}} We look forward to meeting you.',
    params: ['first name', 'role', 'day', 'time', 'venue', 'manage link'],
    example: ['Priya', 'Graphic Designer', 'Monday, 14 Dec', '11:00 AM', '43, 2nd Cross Street, Defence Colony, Chennai', 'https://interview.theeyelevelstudio.com/c/abc123'],
  },
  interview_today: {
    name: 'hire_interview_today',
    when: 'Morning of the interview',
    body: 'Good morning {{1}}, a reminder that your interview for the {{2}} role is today at {{3}}. Venue: {{4}}. Please bring your CV and samples of your work. See you soon.',
    params: ['first name', 'role', 'time', 'venue'],
    example: ['Priya', 'Graphic Designer', '11:00 AM', '43, 2nd Cross Street, Defence Colony, Chennai'],
  },
  team_new_lead: {
    name: 'hire_team_new_lead',
    when: 'Team: a new candidate for your job was scored',
    body: 'Hi {{1}}, a new candidate is waiting for your decision. {{2}} applied for {{3}}, AI fit score {{4}}. Review the application here: {{5}} Thank you.',
    params: ['team member first name', 'candidate name', 'role', 'AI score', 'candidate page link'],
    example: ['Thanujaa', 'Priya Kumar', 'Social Media Intern', '8/10', 'https://interview.theeyelevelstudio.com/admin/candidates/1'],
  },
  team_lead_digest: {
    name: 'hire_team_lead_digest',
    when: 'Team: several new candidates at once',
    body: 'Hi {{1}}, {{2}} new candidates are waiting for your decision. Review them here: {{3}} Thank you.',
    params: ['team member first name', 'number of candidates', 'list link'],
    example: ['Thanujaa', '5', 'https://interview.theeyelevelstudio.com/admin/candidates'],
  },
  team_interview_booked: {
    name: 'hire_team_interview_booked',
    when: 'Team: a candidate booked an interview with you',
    body: 'Hi {{1}}, {{2}} has booked an interview for the {{3}} role on {{4}} at {{5}}. Candidate details: {{6}} It is also in your Google Calendar.',
    params: ['interviewer first name', 'candidate name', 'role', 'day', 'time', 'candidate page link'],
    example: ['Thanujaa', 'Priya Kumar', 'Social Media Intern', 'Monday, 14 Dec', '11:00 AM', 'https://interview.theeyelevelstudio.com/admin/candidates/1'],
  },
} as const satisfies Record<string, WaTemplate>;

export type WaTemplateKey = keyof typeof WA_TEMPLATES;
export const WA_TEMPLATE_KEYS = Object.keys(WA_TEMPLATES) as WaTemplateKey[];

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

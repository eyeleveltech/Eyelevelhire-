import type { CompanySettings } from '../../api/types.ts';
import { ErrorNote, Panel, SelectField, SkeletonBlock, TextArea, TextField } from '../../components/ui.tsx';
import { SaveBar, SectionHead, useSectionForm } from './SettingsLayout.tsx';

const ZONES = ['Asia/Kolkata', 'Asia/Dubai', 'Asia/Singapore', 'Europe/London', 'America/New_York', 'UTC'];

export function CompanySettingsPage() {
  const form = useSectionForm('company');
  const d = form.draft;
  const ro = !form.canWrite;
  const text = (k: keyof CompanySettings, label: string, extra: Partial<Parameters<typeof TextField>[0]> = {}) =>
    d && <TextField label={label} value={d[k]} onChange={(e) => form.set(k, e.target.value)} disabled={ro} error={form.field(k)} {...extra} />;

  return (
    <>
      <SectionHead title="Company" sub="Your name, address and links. Used in every email and on the candidate's page." />
      <ErrorNote error={form.loadError} />
      {!d ? (
        <Panel>
          <SkeletonBlock lines={8} />
        </Panel>
      ) : (
        <div className="stack">
          <Panel title="Who you are">
            <div className="form-grid">
              {text('companyName', 'Company name', { required: true })}
              <SelectField label="Time zone" value={d.timezone} onChange={(e) => form.set('timezone', e.target.value)} disabled={ro} error={form.field('timezone')} hint="Slots, reminders and the sending window follow this.">
                {(ZONES.includes(d.timezone) ? ZONES : [d.timezone, ...ZONES]).map((z) => (
                  <option key={z} value={z}>
                    {z === 'Asia/Kolkata' ? 'India (IST, Asia/Kolkata)' : z}
                  </option>
                ))}
              </SelectField>
              {d && (
                <TextArea className="full" label="Office address" rows={3} value={d.address} onChange={(e) => form.set('address', e.target.value)} disabled={ro} error={form.field('address')} hint="Where candidates come for the interview." />
              )}
              {text('mapUrl', 'Google Maps link', { type: 'url', placeholder: 'https://maps.app.goo.gl/…', hint: 'The "Get directions" link in emails.' })}
              {text('logoUrl', 'Logo image URL', { type: 'url', placeholder: 'Empty = the EyeLevel logo', hint: 'A PNG at a public https address.' })}
            </div>
          </Panel>
          <Panel title="Links in the email footer">
            <div className="form-grid three">
              {text('websiteUrl', 'Website', { type: 'url' })}
              {text('privacyUrl', 'Privacy policy', { type: 'url' })}
              {text('termsUrl', 'Terms', { type: 'url' })}
            </div>
          </Panel>
          <Panel title="Job pages on the website" desc="Shown as “About the company” on every job switched on for the careers page.">
            {d && (
              <TextArea
                label="About the company"
                rows={5}
                value={d.aboutForJobs}
                onChange={(e) => form.set('aboutForJobs', e.target.value)}
                disabled={ro}
                error={form.field('aboutForJobs')}
                maxLength={3000}
              />
            )}
          </Panel>
          <Panel title="Sender" desc="How emails appear in the candidate's inbox. They are sent from the connected Google account.">
            <div className="form-grid">
              {text('senderName', 'Sender name', { hint: 'e.g. EyeLevel Growth Studio HR' })}
              {text('replyContactEmail', 'Reply-to email', { type: 'email', hint: 'Where candidate replies go, and the address shown to write to.' })}
              {text('senderEmail', 'Sender email', { type: 'email', hint: 'The address you expect emails to come from (the connected Google mailbox).' })}
            </div>
          </Panel>
          <SaveBar form={form} />
        </div>
      )}
    </>
  );
}

import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client.ts';
import type { AutomationSettings, OrgSettings } from '../../api/types.ts';
import { Alert, Confirm, ErrorNote, Panel, SkeletonBlock, Switch, cx, useToast } from '../../components/ui.tsx';
import { hourLabel } from '../../lib/format.ts';
import { SaveBar, SectionHead, useSectionForm } from './SettingsLayout.tsx';

const HOURS = Array.from({ length: 25 }, (_, i) => i);

export function AutomationSettingsPage() {
  const form = useSectionForm('automation');
  const qc = useQueryClient();
  const toast = useToast();
  const d = form.draft;
  const ro = !form.canWrite;
  const [confirmOn, setConfirmOn] = useState(false);

  // The master switch saves on its own, straight away, from the saved values (other unsaved edits stay as drafts)
  const master = useMutation({
    mutationFn: (on: boolean) => api.put<AutomationSettings>('/settings/automation', { ...form.saved!, emailsEnabled: on }),
    onSuccess: (value) => {
      qc.setQueryData<OrgSettings>(['settings'], (old) => (old ? { ...old, automation: value } : old));
      form.setDraft((x) => (x ? { ...x, emailsEnabled: value.emailsEnabled } : x));
      setConfirmOn(false);
      toast(value.emailsEnabled ? 'Emails are on. Candidates and the team will be emailed from now.' : 'Emails are off. Nothing will be sent.');
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      void qc.invalidateQueries({ queryKey: ['integrations'] });
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });

  const on = form.saved?.emailsEnabled ?? false;
  const num = (v: string) => (v === '' ? 0 : Number(v));

  return (
    <>
      <SectionHead title="Automation" sub="What the system does on its own: reading the inbox, emailing candidates, reminders." />
      <ErrorNote error={form.loadError} />
      {!d || !form.saved ? (
        <Panel>
          <SkeletonBlock lines={8} />
        </Panel>
      ) : (
        <div className="stack">
          <section className={cx('master-switch', on ? 'on' : 'off')} aria-labelledby="ms-title">
            <div className="grow">
              <h2 id="ms-title">
                Emails are <span className="state">{on ? 'ON' : 'OFF'}</span>
              </h2>
              <p>
                {on ? (
                  <>Candidates and the team are emailed (and sent WhatsApp messages, if WhatsApp is connected) as applications move: Tara links, reminders, invitations, confirmations and alerts.</>
                ) : (
                  <>
                    <b>Off = nothing is emailed or sent on WhatsApp; each message is recorded as skipped.</b> Turn on only after the old app's scheduler is stopped, or candidates will get every email twice.
                  </>
                )}
              </p>
              <p className="small" style={{ marginTop: 8 }}>
                Test emails from <Link to="/settings/emails">Settings › Emails</Link> are always sent to you, even when this is off.
              </p>
            </div>
            <Switch large checked={on} label="Send emails" disabled={ro || master.isPending} onChange={(v) => (v ? setConfirmOn(true) : master.mutate(false))} />
          </section>

          <Panel title="Reading the hiring inbox" flush>
            <Line title="Read the inbox every" hint="New applications are picked up this often.">
              <NumInput value={d.intakeEveryMinutes} min={2} max={1440} unit="minutes" disabled={ro} onChange={(v) => form.set('intakeEveryMinutes', num(v))} error={form.field('intakeEveryMinutes')} />
            </Line>
          </Panel>

          <Panel title="When candidates are emailed" flush>
            <Line title="Sending window" hint="Candidate emails go out only between these hours (company time). Anything due outside waits for the window.">
              <span className="row" style={{ gap: 6 }}>
                <HourSelect value={d.sendWindowStartHour} disabled={ro} onChange={(v) => form.set('sendWindowStartHour', v)} label="From" />
                <span className="muted">to</span>
                <HourSelect value={d.sendWindowEndHour} disabled={ro} onChange={(v) => form.set('sendWindowEndHour', v)} label="Until" max24 />
              </span>
              {(form.field('sendWindowEndHour') || d.sendWindowEndHour <= d.sendWindowStartHour) && (
                <span className="err-text">{form.field('sendWindowEndHour') ?? 'The window must end after it starts.'}</span>
              )}
            </Line>
          </Panel>

          <Panel title="Tara link and reminders" flush>
            <Toggle title="Email the Tara link when someone is shortlisted" hint="Off: you send it yourself from the candidate's page." checked={d.screeningLink} disabled={ro} onChange={(v) => form.set('screeningLink', v)} />
            <Toggle title="Reminder 1" hint="When the candidate has not talked to Tara yet." checked={d.reminder1.enabled} disabled={ro} onChange={(v) => form.set('reminder1', { ...d.reminder1, enabled: v })}>
              <NumInput label="Send after" value={d.reminder1.afterHours} min={1} max={240} unit="hours after the link" disabled={ro || !d.reminder1.enabled} onChange={(v) => form.set('reminder1', { ...d.reminder1, afterHours: num(v) })} error={form.field('reminder1.afterHours')} />
            </Toggle>
            <Toggle title="Reminder 2 (final reminder)" checked={d.reminder2.enabled} disabled={ro} onChange={(v) => form.set('reminder2', { ...d.reminder2, enabled: v })}>
              <NumInput label="Send after" value={d.reminder2.afterHours} min={1} max={240} unit="hours after reminder 1" disabled={ro || !d.reminder2.enabled} onChange={(v) => form.set('reminder2', { ...d.reminder2, afterHours: num(v) })} error={form.field('reminder2.afterHours')} />
            </Toggle>
            <Line title="The Tara link works for" hint="After this the application closes as Link expired.">
              <NumInput value={d.linkValidDays} min={1} max={60} unit="days" disabled={ro} onChange={(v) => form.set('linkValidDays', num(v))} error={form.field('linkValidDays')} />
            </Line>
          </Panel>

          <Panel title="Interviews" flush>
            <Toggle title="Interview invitation" hint="For candidates who talked to Tara and want to go ahead, but have not booked a slot." checked={d.invitation.enabled} disabled={ro} onChange={(v) => form.set('invitation', { ...d.invitation, enabled: v })}>
              <NumInput label="Send" value={d.invitation.afterMinutes} min={0} max={10080} unit="minutes after the talk" disabled={ro || !d.invitation.enabled} onChange={(v) => form.set('invitation', { ...d.invitation, afterMinutes: num(v) })} error={form.field('invitation.afterMinutes')} />
            </Toggle>
            <Toggle title="Morning-of reminder to the candidate" checked={d.dayOfReminder.enabled} disabled={ro} onChange={(v) => form.set('dayOfReminder', { ...d.dayOfReminder, enabled: v })}>
              <span className="small">Send at</span>
              <HourSelect value={d.dayOfReminder.atHour} disabled={ro || !d.dayOfReminder.enabled} onChange={(v) => form.set('dayOfReminder', { ...d.dayOfReminder, atHour: v })} label="Morning-of reminder hour" />
              <span className="small muted">on the day of the interview</span>
            </Toggle>
            <Toggle title="Day's schedule to each interviewer" checked={d.interviewerDaySchedule.enabled} disabled={ro} onChange={(v) => form.set('interviewerDaySchedule', { ...d.interviewerDaySchedule, enabled: v })}>
              <span className="small">Send at</span>
              <HourSelect value={d.interviewerDaySchedule.atHour} disabled={ro || !d.interviewerDaySchedule.enabled} onChange={(v) => form.set('interviewerDaySchedule', { ...d.interviewerDaySchedule, atHour: v })} label="Interviewer schedule hour" />
              <span className="small muted">on days they have interviews</span>
            </Toggle>
          </Panel>

          <Panel title="Candidates not taken forward" flush>
            <Toggle
              title="Rejection message"
              hint="A polite email (and WhatsApp, if on below) to candidates moved to Rejected or Not selected. Whoever rejects can still choose not to send it for one candidate."
              checked={d.rejection.enabled}
              disabled={ro}
              onChange={(v) => form.set('rejection', { ...d.rejection, enabled: v })}
            >
              <NumInput label="Send" value={d.rejection.afterHours} min={0} max={168} unit="hours after the rejection" disabled={ro || !d.rejection.enabled} onChange={(v) => form.set('rejection', { ...d.rejection, afterHours: num(v) })} error={form.field('rejection.afterHours')} />
            </Toggle>
          </Panel>

          <Panel title="Emails to the team" flush>
            <Toggle title="New lead emails" hint="The recruiter gets an email for each new application assigned to them." checked={d.leadEmails.enabled} disabled={ro} onChange={(v) => form.set('leadEmails', { ...d.leadEmails, enabled: v })}>
              <NumInput label="Send one digest instead when more than" value={d.leadEmails.digestOver} min={1} max={100} unit="arrive at once" disabled={ro || !d.leadEmails.enabled} onChange={(v) => form.set('leadEmails', { ...d.leadEmails, digestOver: num(v) })} error={form.field('leadEmails.digestOver')} />
            </Toggle>
            <Toggle title="Alert admins when AI credit or budget runs out" hint="Owners and admins get one email a day while it lasts." checked={d.adminCreditAlert} disabled={ro} onChange={(v) => form.set('adminCreditAlert', v)} />
          </Panel>

          <Panel title="WhatsApp" flush>
            <p className="small muted" style={{ padding: '12px 16px 0', margin: 0 }}>
              A WhatsApp message goes out with these emails when WhatsApp is connected in <Link to="/settings/integrations">Settings › Integrations</Link>, the
              email above is on, and the person has a mobile number. The switch at the top covers WhatsApp too.
            </p>
            <Toggle title="Tara link on WhatsApp" hint="With the shortlist email. Goes out even when the candidate has no email address." checked={d.whatsapp.screeningLink} disabled={ro} onChange={(v) => form.set('whatsapp', { ...d.whatsapp, screeningLink: v })} />
            <Toggle title="Reminders on WhatsApp" hint="The Tara reminders and the morning-of interview reminder." checked={d.whatsapp.reminders} disabled={ro} onChange={(v) => form.set('whatsapp', { ...d.whatsapp, reminders: v })} />
            <Toggle title="Interview booking on WhatsApp" hint="The invitation to book a slot, and the confirmation once booked." checked={d.whatsapp.booking} disabled={ro} onChange={(v) => form.set('whatsapp', { ...d.whatsapp, booking: v })} />
            <Toggle title="Rejection message on WhatsApp" hint="With the rejection email, when the rejection message is on." checked={d.whatsapp.rejection} disabled={ro} onChange={(v) => form.set('whatsapp', { ...d.whatsapp, rejection: v })} />
            <Toggle title="Team alerts on WhatsApp" hint="New leads to the job's recruiter, and new bookings to the interviewer. Uses the phone number on the Team page." checked={d.whatsapp.team} disabled={ro} onChange={(v) => form.set('whatsapp', { ...d.whatsapp, team: v })} />
          </Panel>

          <SaveBar form={form} />
        </div>
      )}
      <Confirm
        open={confirmOn}
        title="Turn emails on?"
        confirmLabel="Yes, turn emails on"
        busy={master.isPending}
        onClose={() => setConfirmOn(false)}
        onConfirm={() => master.mutate(true)}
      >
        <div className="stack">
          <Alert tone="warn" title="Is the old app's scheduler stopped?">
            If the old app is still sending, candidates will get two of every email.
          </Alert>
          <p className="small">From now on, candidates and the team are emailed (and sent WhatsApp messages, if connected) as applications move. Messages recorded as skipped while this was off are not sent again.</p>
        </div>
      </Confirm>
    </>
  );
}

function Line({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <div className="setting-line">
      <div className="txt">
        <b>{title}</b>
        {hint && <span className="hint">{hint}</span>}
      </div>
      <div className="row line-ctl" style={{ gap: 6 }}>
        {children}
      </div>
    </div>
  );
}

function Toggle({ title, hint, checked, onChange, disabled, children }: { title: string; hint?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; children?: ReactNode }) {
  return (
    <div className="setting-line switch-line">
      <div className="txt">
        <b>{title}</b>
        {hint && <span className="hint">{hint}</span>}
      </div>
      <Switch checked={checked} onChange={onChange} label={title} disabled={disabled} />
      {children && <div className={cx('extra')} style={{ opacity: checked ? 1 : 0.55 }}>{children}</div>}
    </div>
  );
}

function NumInput({ value, onChange, min, max, unit, label, disabled, error }: { value: number; onChange: (v: string) => void; min: number; max: number; unit: string; label?: string; disabled?: boolean; error?: string }) {
  return (
    <span className="row" style={{ gap: 6 }}>
      {label && <span className="small">{label}</span>}
      <input className="input sm" style={{ width: 84 }} type="number" min={min} max={max} value={value} disabled={disabled} aria-label={label ? `${label} (${unit})` : unit} aria-invalid={error ? true : undefined} onChange={(e) => onChange(e.target.value)} />
      <span className="small muted">{unit}</span>
      {error && <span className="err-text">{error}</span>}
    </span>
  );
}

function HourSelect({ value, onChange, disabled, label, max24 }: { value: number; onChange: (v: number) => void; disabled?: boolean; label: string; max24?: boolean }) {
  return (
    <select className="select sm" style={{ width: 'auto' }} value={value} disabled={disabled} aria-label={label} onChange={(e) => onChange(Number(e.target.value))}>
      {HOURS.filter((h) => max24 || h < 24).map((h) => (
        <option key={h} value={h}>
          {hourLabel(h)}
        </option>
      ))}
    </select>
  );
}

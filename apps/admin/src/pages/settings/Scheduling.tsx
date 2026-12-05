import { useState } from 'react';
import { X } from 'lucide-react';
import { Button, ErrorNote, Field, Panel, SelectField, SkeletonBlock, TextArea, TextField } from '../../components/ui.tsx';
import { clock, fmtYmd, hourLabel, istDate } from '../../lib/format.ts';
import { SaveBar, SectionHead, useSectionForm } from './SettingsLayout.tsx';

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const HOURS = Array.from({ length: 25 }, (_, i) => i);
const LENGTHS = [15, 20, 30, 45, 60, 90, 120, 180, 240];

export function SchedulingSettingsPage() {
  const form = useSectionForm('scheduling');
  const d = form.draft;
  const ro = !form.canWrite;
  const [date, setDate] = useState('');

  const slots: number[] = [];
  if (d && d.slotMinutes >= 15) for (let m = d.firstSlotHour * 60; m <= d.lastSlotHour * 60 && slots.length < 100; m += d.slotMinutes) slots.push(m);
  const today = istDate(new Date());

  return (
    <>
      <SectionHead title="Interview slots" sub="When candidates can book an in-person interview. Changes apply to new bookings; booked interviews stay as they are." />
      <ErrorNote error={form.loadError} />
      {!d ? (
        <Panel>
          <SkeletonBlock lines={8} />
        </Panel>
      ) : (
        <div className="stack">
          <Panel title="Days and times">
            <div className="stack">
              <Field label="Open days" hint="Tap a day to open or close it." error={form.field('openWeekdays')}>
                <div className="chips" role="group" aria-label="Open days">
                  {DAYS.map((name, i) => {
                    const n = i + 1;
                    const on = d.openWeekdays.includes(n);
                    return (
                      <button
                        key={n}
                        type="button"
                        className="chip"
                        aria-pressed={on}
                        disabled={ro || (on && d.openWeekdays.length === 1)}
                        title={on && d.openWeekdays.length === 1 ? 'At least one day must stay open' : undefined}
                        onClick={() => form.set('openWeekdays', on ? d.openWeekdays.filter((x) => x !== n) : [...d.openWeekdays, n].sort())}
                      >
                        {name}
                      </button>
                    );
                  })}
                </div>
              </Field>
              <div className="form-grid three">
                <SelectField label="First slot starts" value={d.firstSlotHour} onChange={(e) => form.set('firstSlotHour', Number(e.target.value))} disabled={ro} error={form.field('firstSlotHour')}>
                  {HOURS.slice(0, 24).map((h) => (
                    <option key={h} value={h}>
                      {hourLabel(h)}
                    </option>
                  ))}
                </SelectField>
                <SelectField label="Last slot starts" value={d.lastSlotHour} onChange={(e) => form.set('lastSlotHour', Number(e.target.value))} disabled={ro} error={form.field('lastSlotHour') ?? (d.lastSlotHour < d.firstSlotHour ? 'Must not be before the first slot.' : undefined)}>
                  {HOURS.slice(0, 24).map((h) => (
                    <option key={h} value={h}>
                      {hourLabel(h)}
                    </option>
                  ))}
                </SelectField>
                <SelectField label="Slot length" value={d.slotMinutes} onChange={(e) => form.set('slotMinutes', Number(e.target.value))} disabled={ro} error={form.field('slotMinutes')}>
                  {(LENGTHS.includes(d.slotMinutes) ? LENGTHS : [...LENGTHS, d.slotMinutes].sort((a, b) => a - b)).map((m) => (
                    <option key={m} value={m}>
                      {m < 60 ? `${m} minutes` : m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} hour${m > 60 ? 's' : ''}`}
                    </option>
                  ))}
                </SelectField>
              </div>
              <div>
                <span className="label strong small">Each open day has these slots</span>
                <div className="slot-preview" style={{ marginTop: 8 }} aria-live="polite">
                  {slots.length ? slots.map((m) => <span key={m}>{clock(m)}</span>) : <span className="muted">No slots: check the hours.</span>}
                </div>
                <p className="hint" style={{ marginTop: 6 }}>
                  {slots.length} {slots.length === 1 ? 'slot' : 'slots'} a day
                  {d.seatsPerSlot > 0 ? `, up to ${d.seatsPerSlot} ${d.seatsPerSlot === 1 ? 'candidate' : 'candidates'} each (${slots.length * d.seatsPerSlot} a day).` : ', no limit on candidates per slot.'}
                </p>
              </div>
            </div>
          </Panel>
          <Panel title="Booking rules">
            <div className="form-grid three">
              <TextField
                label="Candidates per slot"
                type="number"
                min={0}
                max={500}
                value={d.seatsPerSlot}
                onChange={(e) => form.set('seatsPerSlot', Number(e.target.value))}
                disabled={ro}
                error={form.field('seatsPerSlot')}
                hint="0 = no limit."
              />
              <TextField
                label="Bookable up to"
                type="number"
                min={1}
                max={90}
                affix="days ahead"
                value={d.bookingWindowDays}
                onChange={(e) => form.set('bookingWindowDays', Number(e.target.value))}
                disabled={ro}
                error={form.field('bookingWindowDays')}
              />
              <TextField
                label="Minimum notice"
                type="number"
                min={0}
                max={168}
                step={0.5}
                affix="hours"
                value={d.minNoticeHours}
                onChange={(e) => form.set('minNoticeHours', Number(e.target.value))}
                disabled={ro}
                error={form.field('minNoticeHours')}
                hint="A slot this soon cannot be booked."
              />
              <TextArea
                className="full"
                label="Interview location"
                optional
                rows={2}
                value={d.location}
                onChange={(e) => form.set('location', e.target.value)}
                disabled={ro}
                error={form.field('location')}
                hint="Shown in the calendar invite. Empty = the office address from Company."
              />
            </div>
          </Panel>
          <Panel title="Closed dates" desc="Holidays and days the office is closed. No slots on these dates.">
            <div className="stack">
              {!ro && (
                <div className="row" style={{ alignItems: 'flex-end' }}>
                  <TextField label="Date" type="date" min={today} value={date} onChange={(e) => setDate(e.target.value)} />
                  <Button
                    disabled={!date || d.blockedDates.includes(date)}
                    onClick={() => {
                      form.set('blockedDates', [...d.blockedDates, date].sort());
                      setDate('');
                    }}
                  >
                    Close this date
                  </Button>
                </div>
              )}
              {d.blockedDates.length === 0 ? (
                <p className="muted small">No closed dates.</p>
              ) : (
                <div className="row" style={{ gap: 6 }}>
                  {d.blockedDates.map((x) => (
                    <span key={x} className={`tag${ro ? ' plain' : ''}`} style={x < today ? { opacity: 0.6 } : undefined}>
                      {fmtYmd(x)}
                      {!ro && (
                        <button type="button" aria-label={`Open ${fmtYmd(x)} again`} onClick={() => form.set('blockedDates', d.blockedDates.filter((y) => y !== x))}>
                          <X />
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              )}
              {form.field('blockedDates') && <span className="err-text">{form.field('blockedDates')}</span>}
            </div>
          </Panel>
          <SaveBar form={form} />
        </div>
      )}
    </>
  );
}

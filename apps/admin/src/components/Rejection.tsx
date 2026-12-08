// The "send the rejection message" choice, shown wherever someone is rejected (one, several, or not selected).
import { useSettings } from '../api/hooks.ts';

export function RejectionChoice({ notify, onChange, many }: { notify: boolean; onChange: (v: boolean) => void; many?: boolean }) {
  const a = useSettings().data?.automation;
  if (!a) return null;
  const them = many ? 'them' : 'the candidate';
  if (!a.rejection.enabled) {
    return <p className="small muted">No message goes to {them}: the rejection message is off in Settings › Automation.</p>;
  }
  const h = a.rejection.afterHours;
  const when = h === 0 ? 'within the sending hours' : `in about ${h} hour${h === 1 ? '' : 's'}, within the sending hours`;
  return (
    <label className="check">
      <input type="checkbox" checked={notify} onChange={(e) => onChange(e.target.checked)} />
      <span>
        Send the rejection message
        <span className="hint" style={{ display: 'block' }}>
          A polite email{a.whatsapp.rejection ? ' and WhatsApp' : ''} to {them} {when}. Reopening before then cancels it.
          {!a.emailsEnabled && ' Emails are switched off right now, so it is only recorded.'}
        </span>
      </span>
    </label>
  );
}

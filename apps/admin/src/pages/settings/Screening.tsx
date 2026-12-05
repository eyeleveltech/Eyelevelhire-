import { ErrorNote, Panel, SkeletonBlock, SwitchRow, TextField } from '../../components/ui.tsx';
import { SaveBar, SectionHead, useSectionForm } from './SettingsLayout.tsx';

export function ScreeningSettingsPage() {
  const form = useSectionForm('screening');
  const d = form.draft;
  const ro = !form.canWrite;
  return (
    <>
      <SectionHead title="Tara screening" sub="The short voice conversation shortlisted candidates have with Tara, our AI recruiter." />
      <ErrorNote error={form.loadError} />
      {!d ? (
        <Panel>
          <SkeletonBlock lines={6} />
        </Panel>
      ) : (
        <div className="stack">
          <Panel flush>
            <div className="section">
              <SwitchRow
                title="Screen shortlisted candidates with Tara"
                hint="Off: shortlisted candidates are invited to book an interview straight away, for every job. Each job can also switch it off on its own."
                checked={d.enabled}
                onChange={(v) => form.set('enabled', v)}
                disabled={ro}
              />
            </div>
            <div className="section">
              <SwitchRow
                title="On-site work is required"
                hint="When a candidate tells Tara they will not work from the office, their application is closed as Declined."
                checked={d.requireOnsite}
                onChange={(v) => form.set('requireOnsite', v)}
                disabled={ro}
              />
            </div>
            <div className="section">
              <div className="form-grid">
                <TextField
                  label="Fewest replies for a complete conversation"
                  type="number"
                  min={1}
                  max={20}
                  value={d.minCandidateTurns}
                  onChange={(e) => form.set('minCandidateTurns', Number(e.target.value))}
                  disabled={ro}
                  error={form.field('minCandidateTurns')}
                  hint="Fewer replies than this counts as ended early, and the candidate can try again."
                />
                <TextField
                  className="full"
                  label="Default question"
                  value={d.defaultQuestion}
                  maxLength={400}
                  onChange={(e) => form.set('defaultQuestion', e.target.value)}
                  disabled={ro}
                  error={form.field('defaultQuestion')}
                  hint="Tara asks this when the job has no question of its own."
                />
              </div>
            </div>
          </Panel>
          <SaveBar form={form} />
        </div>
      )}
    </>
  );
}

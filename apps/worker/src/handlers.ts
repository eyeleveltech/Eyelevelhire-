// What each task does: the automations in @eyelevel/services, adapted to the runner's handler shape.
import { automationHandlers, scheduleRecurring, type Deps } from '@eyelevel/services';
import type { Handler } from './runner.ts';

export function buildHandlers(deps: Deps): Record<string, Handler> {
  const out: Record<string, Handler> = {};
  for (const [name, fn] of Object.entries(automationHandlers(deps))) out[name] = (task) => fn(task);
  return out;
}

/** Runs once a minute: queues the recurring jobs (inbox reading, interviewers' day schedule, cleanup). */
export const everyMinute = (deps: Deps) => () => scheduleRecurring(deps);

// PM2 config for the VPS. Run from the repository folder: pm2 start deploy/ecosystem.config.cjs && pm2 save
// After editing .env:                                    pm2 restart deploy/ecosystem.config.cjs --update-env
// Two processes: the API (web pages + admin panel; runs the database migrations when it starts) and the worker
// (emails, inbox reading, reminders, calendar). The task queue makes a second worker safe, but one is plenty.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const env = {};
for (const line of fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)=(.*)$/);
  if (m) env[m[1]] = m[2].trim();
}
env.NODE_ENV = 'production';

const common = { cwd: ROOT, interpreter: 'node', node_args: '--import tsx', instances: 1, exec_mode: 'fork', autorestart: true, restart_delay: 5000, max_memory_restart: '600M', time: true };

module.exports = {
  apps: [
    { ...common, name: 'eyelevel-api', script: 'apps/api/src/server.ts', env: { ...env, RUN_WORKER: '0' } },
    { ...common, name: 'eyelevel-worker', script: 'apps/worker/src/main.ts', env },
  ],
};

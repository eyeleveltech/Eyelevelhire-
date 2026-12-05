// Who can do what. Checked on every API call. Replaces "whoever has the Sheet can change anything".

export const ROLES = ['owner', 'admin', 'recruiter', 'interviewer', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  'applications.read',
  'applications.read_salary', // CTC fields; interviewers do not see them by default
  'applications.write', // stage changes, notes, reassign, add by hand
  'positions.read',
  'positions.write',
  'settings.read',
  'settings.write',
  'members.read',
  'members.write',
  'integrations.write',
  'audit.read',
  'interviews.feedback',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const ALL = new Set<Permission>(PERMISSIONS);

const GRANTS: Record<Role, ReadonlySet<Permission>> = {
  owner: ALL,
  admin: ALL,
  recruiter: new Set<Permission>([
    'applications.read',
    'applications.read_salary',
    'applications.write',
    'positions.read',
    'settings.read',
    'members.read',
    'interviews.feedback',
  ]),
  interviewer: new Set<Permission>(['applications.read', 'positions.read', 'interviews.feedback']),
  viewer: new Set<Permission>(['applications.read', 'positions.read', 'settings.read', 'members.read']),
};

export function isRole(x: unknown): x is Role {
  return typeof x === 'string' && (ROLES as readonly string[]).includes(x);
}

export function can(role: Role, permission: Permission): boolean {
  return GRANTS[role].has(permission);
}

/** Only an owner may create or promote another owner. */
export function canAssignRole(actor: Role, target: Role): boolean {
  if (target === 'owner') return actor === 'owner';
  return actor === 'owner' || actor === 'admin';
}

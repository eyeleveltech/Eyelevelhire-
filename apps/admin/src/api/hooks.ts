// Data used on many screens: the team, the jobs, the settings. Cached by TanStack Query.
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../auth.tsx';
import { api } from './client.ts';
import type { Member, OrgSettings, Position } from './types.ts';

export function useMembers() {
  const { can } = useAuth();
  return useQuery({ queryKey: ['members'], queryFn: () => api.get<Member[]>('/members'), enabled: can('members.read'), staleTime: 60_000 });
}

export function usePositions() {
  const { can } = useAuth();
  return useQuery({ queryKey: ['positions'], queryFn: () => api.get<Position[]>('/positions'), enabled: can('positions.read'), staleTime: 60_000 });
}

export function useSettings() {
  const { can } = useAuth();
  return useQuery({ queryKey: ['settings'], queryFn: () => api.get<OrgSettings>('/settings'), enabled: can('settings.read'), staleTime: 30_000 });
}

/** Name of a team member by user id, from the team list (when the user may read it). */
export function useNameOf() {
  const { me } = useAuth();
  const members = useMembers().data;
  return (userId: string | null | undefined): string | null => {
    if (!userId) return null;
    if (me && userId === me.user.id) return me.user.name;
    return members?.find((m) => m.userId === userId)?.name ?? null;
  };
}

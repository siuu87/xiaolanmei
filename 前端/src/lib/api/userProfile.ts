import { request } from './conversations';

export interface ProfileSectionDTO {
  no: number;
  title: string;
  body: string;
}

export interface RevisionDTO {
  id: string;
  savedAt: number;
  chars: number;
}

export interface UserProfileDTO {
  markdown: string;
  sections: ProfileSectionDTO[];
  activeChars: number;
  updatedAt: number;
  revisions: RevisionDTO[];
}

export const getUserProfile = () => request<UserProfileDTO>('/api/user-profile');

export const saveUserProfile = (markdown: string, force = false) =>
  request<{ ok: true; chars: number }>('/api/user-profile', {
    method: 'PUT',
    body: JSON.stringify({ markdown, force }),
  });

export const rollbackUserProfile = (id: string) =>
  request<{ ok: true }>('/api/user-profile/rollback', {
    method: 'POST',
    body: JSON.stringify({ id }),
  });

export const clearUserProfile = () =>
  request<{ ok: true }>('/api/user-profile/clear', { method: 'POST' });

export const refreshUserProfile = (force = false) =>
  request<{ ok: boolean; changed?: boolean; count?: number; changes?: { op?: string; summary?: string }[]; message?: string }>(
    '/api/user-profile/auto/refresh',
    { method: 'POST', body: JSON.stringify({ force }) },
  );

export const getProfileAutoStatus = () =>
  request<{ cursor: number; lastRunAt: number | null; lastError: string | null }>(
    '/api/user-profile/auto/status',
  );

export const listProfileRevisions = () => request<RevisionDTO[]>('/api/user-profile/revisions');

import { request } from './conversations';

export type RagCategory =
  | 'preference'
  | 'agreement'
  | 'experience'
  | 'info'
  | 'inspiration'
  | 'plan'
  | 'general';

export interface RagDocumentDTO {
  id: string;
  title: string;
  content: string;
  chunkCount: number;
  source: 'manual' | 'agent' | 'import' | 'file';
  fileType: string | null;
  tags: string[] | null;
  category: string;
  importance: number;
  embeddingModel: string | null;
  meta: Record<string, unknown> | null;
  collectionIds: string[];
  createdAt: number;
  updatedAt: number;
}

export interface RagDocumentInput {
  title: string;
  content: string;
  category?: RagCategory | string;
  tags?: string[];
  importance?: number;
  collectionId?: string | null;
  fileType?: string | null;
}

export interface RagCollectionDTO {
  id: string;
  name: string;
  description: string | null;
  color: string | null;
  /** M6 项目指令 / 风格：在该项目里聊天时拼进 system prompt */
  instructions?: string;
  documentCount: number;
  createdAt: number;
  updatedAt: number;
}

export const listRagCollections = () => request<RagCollectionDTO[]>('/api/rag/collections');

export const createRagCollection = (input: {
  name: string;
  description?: string;
  color?: string;
  instructions?: string;
}) =>
  request<{ id: string }>('/api/rag/collections', { method: 'POST', body: JSON.stringify(input) });

/** M6：更新项目（含 instructions 项目指令；允许置空） */
export const updateRagCollection = (
  id: string,
  patch: Partial<{ name: string; description: string; color: string; instructions: string }>,
) =>
  request<{ ok?: boolean }>(`/api/rag/collections/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });

export const deleteRagCollection = (id: string) =>
  request<{ ok: true }>(`/api/rag/collections/${id}`, { method: 'DELETE' });

export const listRagDocuments = (params?: {
  collectionId?: string;
  category?: string;
  search?: string;
}) => {
  const q = new URLSearchParams();
  if (params?.collectionId) q.set('collectionId', params.collectionId);
  if (params?.category) q.set('category', params.category);
  if (params?.search) q.set('search', params.search);
  const qs = q.toString();
  return request<RagDocumentDTO[]>(`/api/rag/documents${qs ? `?${qs}` : ''}`);
};

export const createRagDocument = (input: RagDocumentInput) =>
  request<{ id: string; chunkCount: number; collectionId: string }>('/api/rag/documents', {
    method: 'POST',
    body: JSON.stringify({ ...input, source: 'manual' }),
  });

export const patchRagDocument = (
  id: string,
  patch: Partial<{ title: string; content: string; category: string; tags: string[]; importance: number }>,
) => request<{ ok: true }>(`/api/rag/documents/${id}`, { method: 'PATCH', body: JSON.stringify(patch) });

export const deleteRagDocument = (id: string) =>
  request<{ ok: true }>(`/api/rag/documents/${id}`, { method: 'DELETE' });

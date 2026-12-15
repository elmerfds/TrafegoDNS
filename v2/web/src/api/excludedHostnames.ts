/**
 * Excluded Hostnames API
 */
import { apiClient } from './client';

export interface ExcludedHostname {
  /** null for patterns from EXCLUDED_HOSTNAMES (read-only) */
  id: string | null;
  pattern: string;
  /** Publish matching names only to these provider ids; nowhere if none is available */
  onlyTo: string[] | null;
  /** Never publish matching names to these provider ids */
  excludeFrom: string[] | null;
  note: string | null;
  createdBy: string | null;
  source: 'list' | 'env';
  createdAt: string | null;
  updatedAt: string | null;
}

export interface ExcludedHostnameInput {
  pattern: string;
  note?: string | null;
  onlyTo?: string[] | null;
  excludeFrom?: string[] | null;
}

export const excludedHostnamesApi = {
  list: () => apiClient.get<ExcludedHostname[]>('/excluded-hostnames'),
  create: (input: ExcludedHostnameInput) => apiClient.post<ExcludedHostname>('/excluded-hostnames', input),
  update: (id: string, input: Partial<ExcludedHostnameInput>) =>
    apiClient.put<ExcludedHostname>(`/excluded-hostnames/${id}`, input),
  delete: (id: string) => apiClient.delete(`/excluded-hostnames/${id}`),
};

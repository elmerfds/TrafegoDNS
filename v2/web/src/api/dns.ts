/**
 * DNS Records API
 */
import { apiClient } from './client';

export type DNSRecordType = 'A' | 'AAAA' | 'CNAME' | 'MX' | 'TXT' | 'SRV' | 'CAA' | 'NS';

export interface DNSRecord {
  id: string;
  hostname: string;
  type: DNSRecordType;
  content: string;
  ttl: number;
  priority?: number;
  weight?: number;
  port?: number;
  flags?: number;
  tag?: string;
  comment?: string;
  proxied?: boolean;
  providerId: string;
  providerRecordId?: string;
  source: string;
  status: 'active' | 'pending' | 'orphaned' | 'error';
  managed: boolean;
  /** How TrafegoDNS came to manage it; null/absent on older rows (treated as created). */
  ownership?: 'created' | 'adopted' | 'released';
  /** Set while a provider rule forbids this record and it is waiting to be removed. */
  forbiddenAt?: string;
  forbiddenBy?: string;
  orphanedAt?: string;
  lastSyncedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateDNSRecordInput {
  hostname: string;
  type: DNSRecordType;
  content: string;
  ttl?: number;
  priority?: number;
  proxied?: boolean;
  providerId: string;
  preserved?: boolean;
}

export interface UpdateDNSRecordInput {
  content?: string;
  ttl?: number;
  priority?: number;
  weight?: number;
  port?: number;
  flags?: number;
  tag?: string;
  comment?: string;
  proxied?: boolean;
}

export interface DNSRecordFilters {
  hostname?: string;
  type?: DNSRecordType;
  status?: 'active' | 'orphaned';
  providerId?: string;
  managed?: boolean;
  search?: string;
  zone?: string;
  source?: string;
  orderBy?: string;
  direction?: 'asc' | 'desc';
  page?: number;
  limit?: number;
}

export interface DNSRecordsResponse {
  records: DNSRecord[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

// API response types (what the backend actually returns)
interface ApiDNSRecord {
  id: string;
  name: string;
  type: DNSRecordType;
  content: string;
  ttl: number;
  priority?: number | null;
  weight?: number | null;
  port?: number | null;
  flags?: number | null;
  tag?: string | null;
  comment?: string | null;
  proxied?: boolean | null;
  providerId: string;
  externalId?: string;
  source: string;
  managed: boolean;
  ownership?: 'created' | 'adopted' | 'released' | null;
  forbiddenAt?: string | null;
  forbiddenBy?: string | null;
  orphanedAt?: string | null;
  lastSyncedAt?: string;
  createdAt: string;
  updatedAt: string;
}

interface ApiDNSRecordsResponse {
  records: ApiDNSRecord[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

// Transform API record to frontend record
function transformRecord(record: ApiDNSRecord): DNSRecord {
  return {
    id: record.id,
    hostname: record.name, // Map 'name' to 'hostname'
    type: record.type,
    content: record.content,
    ttl: record.ttl,
    priority: record.priority ?? undefined,
    weight: record.weight ?? undefined,
    port: record.port ?? undefined,
    flags: record.flags ?? undefined,
    tag: record.tag ?? undefined,
    comment: record.comment ?? undefined,
    proxied: record.proxied ?? undefined,
    ownership: record.ownership ?? undefined,
    forbiddenAt: record.forbiddenAt ?? undefined,
    forbiddenBy: record.forbiddenBy ?? undefined,
    providerId: record.providerId,
    providerRecordId: record.externalId,
    source: record.source,
    status: record.orphanedAt ? 'orphaned' : 'active', // Compute status from orphanedAt
    managed: record.managed,
    orphanedAt: record.orphanedAt ?? undefined,
    lastSyncedAt: record.lastSyncedAt,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export const dnsApi = {
  async listRecords(filters?: DNSRecordFilters): Promise<DNSRecordsResponse> {
    const response = await apiClient.get<ApiDNSRecordsResponse>('/dns/records', filters as Record<string, unknown>);
    return {
      records: response.records.map(transformRecord),
      pagination: response.pagination,
    };
  },

  async getRecord(id: string): Promise<DNSRecord> {
    const record = await apiClient.get<ApiDNSRecord>(`/dns/records/${id}`);
    return transformRecord(record);
  },

  async createRecord(data: CreateDNSRecordInput): Promise<DNSRecord> {
    // Transform hostname to name for the API
    const apiData = {
      ...data,
      name: data.hostname,
    };
    const record = await apiClient.post<ApiDNSRecord>('/dns/records', apiData);
    return transformRecord(record);
  },

  async updateRecord(id: string, data: UpdateDNSRecordInput): Promise<DNSRecord> {
    const record = await apiClient.put<ApiDNSRecord>(`/dns/records/${id}`, data);
    return transformRecord(record);
  },

  async deleteRecord(id: string): Promise<void> {
    await apiClient.delete(`/dns/records/${id}`);
  },

  async bulkDeleteRecords(ids: string[]): Promise<{ deleted: number; failed: number; errors?: Array<{ id: string; error: string }> }> {
    return apiClient.post<{ deleted: number; failed: number; errors?: Array<{ id: string; error: string }> }>('/dns/records/bulk-delete', { ids });
  },

  async syncRecords(providerId?: string): Promise<{
    message: string;
    total: number;
    updated: number;
    unchanged: number;
    errors: number;
    details: Array<{ hostname: string; field: string; oldValue: string; newValue: string }>;
  }> {
    const params = providerId ? { providerId } : undefined;
    return apiClient.post<{
      message: string;
      total: number;
      updated: number;
      unchanged: number;
      errors: number;
      details: Array<{ hostname: string; field: string; oldValue: string; newValue: string }>;
    }>('/dns/records/sync', params);
  },

  /** Export with the same filters as the list (paging aside), so the file matches the view. */
  async exportRecords(filters?: Omit<DNSRecordFilters, 'page' | 'limit' | 'orderBy' | 'direction' | 'hostname'> & {
    format?: 'json' | 'csv';
  }): Promise<ExportRecordsResponse | string> {
    const params: Record<string, unknown> = { ...filters };
    if (filters?.managed !== undefined) {
      params.managed = String(filters.managed);
    }

    // Build clean query params for both formats
    const cleanParams: Record<string, string> = {};
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null) {
        cleanParams[key] = String(value);
      }
    }

    // Authenticated by the httpOnly session cookie
    const response = await fetch(`/api/v1/dns/records/export?${new URLSearchParams(cleanParams)}`, {
      credentials: 'include',
    });
    if (!response.ok) throw new Error('Export failed');

    if (filters?.format === 'csv') {
      return response.text();
    }

    const json = await response.json();
    return json.data as ExportRecordsResponse;
  },

  async importRecords(data: ImportRecordsInput): Promise<ImportRecordsResponse> {
    return apiClient.post<ImportRecordsResponse>('/dns/records/import', data);
  },

  /** Claim a record for TrafegoDNS (managed: true) or release it (managed: false). */
  async setManaged(id: string, managed: boolean): Promise<void> {
    await apiClient.patch(`/dns/records/${id}/managed`, { managed });
  },

  async extendGracePeriod(id: string, minutes: number): Promise<DNSRecord> {
    const record = await apiClient.patch<ApiDNSRecord>(`/dns/records/${id}/extend-grace`, { minutes });
    return transformRecord(record);
  },

  async multiCreateRecord(data: MultiCreateDNSRecordInput): Promise<MultiCreateResult> {
    return apiClient.post<MultiCreateResult>('/dns/records/multi-create', data);
  },
};

export interface ExportRecordsResponse {
  exportedAt: string;
  count: number;
  records: Array<{
    hostname: string;
    type: string;
    content: string;
    ttl: number;
    proxied?: boolean;
    priority?: number;
    weight?: number;
    port?: number;
    flags?: number;
    tag?: string;
    managed: boolean;
    source: string;
    providerId: string;
  }>;
}

export interface ImportRecordsInput {
  records: Array<{
    hostname: string;
    type: string;
    content: string;
    ttl?: number;
    proxied?: boolean;
    priority?: number;
    weight?: number;
    port?: number;
    flags?: number;
    tag?: string;
  }>;
  providerId: string;
  skipDuplicates?: boolean;
  dryRun?: boolean;
}

export interface ImportRecordsResponse {
  total: number;
  created: number;
  skipped: number;
  failed: number;
  errors: Array<{ hostname: string; error: string }>;
  preview: Array<{
    hostname: string;
    type: string;
    content: string;
    action: 'create' | 'skip' | 'error';
    reason?: string;
  }>;
}

export interface MultiCreateProviderTarget {
  providerId: string;
  hostname?: string;
  ttl?: number;
  proxied?: boolean;
  content?: string;
  priority?: number;
  weight?: number;
  port?: number;
  flags?: number;
  tag?: string;
  comment?: string;
}

export interface MultiCreateDNSRecordInput {
  baseHostname: string;
  type: DNSRecordType;
  content: string;
  preserved?: boolean;
  providers: MultiCreateProviderTarget[];
}

export interface MultiCreateResult {
  total: number;
  created: number;
  failed: number;
  duplicates: number;
  results: Array<{
    providerId: string;
    providerName: string;
    hostname: string;
    status: 'created' | 'error' | 'duplicate';
    record?: DNSRecord;
    error?: string;
  }>;
}

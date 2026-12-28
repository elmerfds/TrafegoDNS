/**
 * Excluded Hostnames tab: names TrafegoDNS never creates, updates or deletes.
 */
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, Edit, Lock, Plus, Search, Trash2, X } from 'lucide-react';
import { excludedHostnamesApi, providersApi, type ExcludedHostname, type Provider } from '../api';
import { Alert, Badge, Button, DataTable, Modal, ModalFooter, type DataTableColumn } from './common';

export function ExcludedHostnamesTab() {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<ExcludedHostname | 'new' | null>(null);
  const [deleting, setDeleting] = useState<ExcludedHostname | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ['excluded-hostnames'],
    queryFn: () => excludedHostnamesApi.list(),
  });
  const { data: providers } = useQuery({
    queryKey: ['providers'],
    queryFn: () => providersApi.listProviders(),
  });
  const providerName = (id: string) => providers?.find((p) => p.id === id)?.name ?? id;

  const rows = useMemo(() => {
    const all = (data ?? []).map((r) => ({ ...r, key: r.id ?? `env:${r.pattern}` }));
    const q = search.trim().toLowerCase();
    if (!q) return all;
    return all.filter((r) => r.pattern.includes(q) || r.note?.toLowerCase().includes(q));
  }, [data, search]);

  const deleteMutation = useMutation({
    mutationFn: (id: string) => excludedHostnamesApi.delete(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['excluded-hostnames'] });
      setDeleting(null);
    },
  });

  const columns: DataTableColumn<ExcludedHostname & { key: string }>[] = [
    {
      id: 'pattern',
      header: 'Pattern',
      render: (row) => (
        <div className="flex items-center gap-2">
          <Ban className="w-4 h-4 text-amber-500" />
          <span className="font-medium font-mono text-gray-900 dark:text-gray-100">{row.pattern}</span>
        </div>
      ),
    },
    {
      id: 'scope',
      header: 'Applies to',
      render: (row) =>
        row.onlyTo ? (
          <span className="text-sm text-gray-700 dark:text-gray-300">
            Only {row.onlyTo.map(providerName).join(', ')}
            <span className="block text-xs text-gray-500 dark:text-gray-400">Nowhere else, even if unavailable</span>
          </span>
        ) : row.excludeFrom ? (
          <span className="text-sm text-gray-700 dark:text-gray-300">Not {row.excludeFrom.map(providerName).join(', ')}</span>
        ) : (
          <span className="text-sm text-gray-700 dark:text-gray-300">Every provider</span>
        ),
    },
    {
      id: 'note',
      header: 'Note',
      render: (row) => <span className="text-sm text-gray-500 dark:text-gray-400">{row.note ?? '-'}</span>,
    },
    {
      id: 'source',
      header: 'Added by',
      render: (row) =>
        row.source === 'env' ? (
          <Badge variant="default">
            <Lock className="w-3 h-3 mr-1 inline" />
            EXCLUDED_HOSTNAMES
          </Badge>
        ) : (
          <span className="text-sm text-gray-500 dark:text-gray-400">
            {row.createdBy ?? '-'}
            {row.createdAt ? ` · ${new Date(row.createdAt).toLocaleDateString()}` : ''}
          </span>
        ),
    },
    {
      id: 'actions',
      header: '',
      render: (row) =>
        row.source === 'env' ? (
          <span className="text-xs text-gray-400" title="Set in the environment; change EXCLUDED_HOSTNAMES to remove it">
            Read-only
          </span>
        ) : (
          <div className="flex items-center gap-1">
            <button
              className="p-1 text-gray-400 hover:text-blue-600 dark:hover:text-blue-400"
              onClick={() => setEditing(row)}
              title="Edit exclusion"
            >
              <Edit className="w-4 h-4" />
            </button>
            <button
              className="p-1 text-gray-400 hover:text-red-600 dark:hover:text-red-400"
              onClick={() => setDeleting(row)}
              title="Remove exclusion"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        ),
    },
  ];

  return (
    <>
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-lg font-medium text-gray-900 dark:text-gray-100">Excluded Hostnames</h2>
          <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
            Names TrafegoDNS never creates, updates or deletes, from any source.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search exclusions..."
              aria-label="Search exclusions"
              className="pl-9 pr-8 py-2 w-48 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white placeholder-gray-400 focus:ring-2 focus:ring-primary-500 focus:border-primary-500"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
          <Button leftIcon={<Plus className="w-4 h-4" />} onClick={() => setEditing('new')}>
            Exclude Hostname
          </Button>
        </div>
      </div>

      <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg p-4 text-sm text-amber-800 dark:text-amber-300">
        <p>
          Use an exact name (<code>grafana.example.com</code>) or a leading wildcard (<code>*.home.example.com</code>, which
          matches every name below home.example.com but not home.example.com itself).
        </p>
        <p className="mt-2">
          Excluding a name freezes any record that already exists: TrafegoDNS stops updating it and will not delete it.
          Remove the record at the provider yourself if it should go.
        </p>
      </div>

      <div className="card p-0">
        <DataTable
          columns={columns}
          data={rows}
          keyField="key"
          isLoading={isLoading}
          emptyMessage={search ? `No exclusions matching "${search}"` : 'No excluded hostnames.'}
        />
      </div>

      {editing && (
        <ExclusionModal
          existing={editing === 'new' ? null : editing}
          providers={providers ?? []}
          onClose={() => setEditing(null)}
        />
      )}

      <Modal isOpen={deleting !== null} onClose={() => setDeleting(null)} title="Remove exclusion" size="sm">
        <p className="text-sm text-gray-600 dark:text-gray-300">
          Remove <span className="font-mono">{deleting?.pattern}</span>? Matching hostnames will be published again at the next sync.
        </p>
        <ModalFooter>
          <Button variant="secondary" onClick={() => setDeleting(null)}>
            Cancel
          </Button>
          <Button
            variant="danger"
            isLoading={deleteMutation.isPending}
            onClick={() => deleting?.id && deleteMutation.mutate(deleting.id)}
          >
            Remove exclusion
          </Button>
        </ModalFooter>
      </Modal>
    </>
  );
}

type Scope = 'everywhere' | 'onlyTo' | 'excludeFrom';

function ExclusionModal({
  existing,
  providers,
  onClose,
}: {
  existing: ExcludedHostname | null;
  providers: Provider[];
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [pattern, setPattern] = useState(existing?.pattern ?? '');
  const [note, setNote] = useState(existing?.note ?? '');
  const [scope, setScope] = useState<Scope>(existing?.onlyTo ? 'onlyTo' : existing?.excludeFrom ? 'excludeFrom' : 'everywhere');
  const [selected, setSelected] = useState<Set<string>>(new Set(existing?.onlyTo ?? existing?.excludeFrom ?? []));
  const [error, setError] = useState<string | null>(null);

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const lists = {
    onlyTo: scope === 'onlyTo' ? [...selected] : null,
    excludeFrom: scope === 'excludeFrom' ? [...selected] : null,
  };

  const mutation = useMutation({
    mutationFn: () =>
      existing?.id
        ? excludedHostnamesApi.update(existing.id, { pattern, note: note || null, ...lists })
        : excludedHostnamesApi.create({ pattern, note: note || undefined, ...lists }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['excluded-hostnames'] });
      onClose();
    },
    onError: (err) => setError(err instanceof Error ? err.message : 'Could not save the exclusion'),
  });

  return (
    <Modal isOpen onClose={onClose} title={existing ? 'Edit exclusion' : 'Exclude hostname'} size="md">
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!pattern.trim()) {
            setError('Enter a hostname or pattern');
            return;
          }
          if (scope !== 'everywhere' && selected.size === 0) {
            setError('Choose at least one provider');
            return;
          }
          mutation.mutate();
        }}
      >
        {error && (
          <Alert variant="error" onClose={() => setError(null)}>
            {error}
          </Alert>
        )}
        <div>
          <label className="label" htmlFor="exclusion-pattern">Hostname or pattern</label>
          <input
            id="exclusion-pattern"
            type="text"
            className="input mt-1 font-mono"
            value={pattern}
            onChange={(e) => setPattern(e.target.value)}
            placeholder="*.home.example.com"
            autoFocus
          />
        </div>
        <fieldset>
          <legend className="label">Applies to</legend>
          <div className="mt-1 space-y-2">
            {(
              [
                ['everywhere', 'Every provider', 'Never published anywhere.'],
                ['onlyTo', 'Only these providers', 'Published only to the providers you tick. If none of them is available, the name is published nowhere.'],
                ['excludeFrom', 'Not to these providers', 'Never published to the providers you tick; routing is otherwise normal.'],
              ] as const
            ).map(([value, label, help]) => (
              <label key={value} className="flex items-start gap-2 text-sm text-gray-700 dark:text-gray-300">
                <input
                  type="radio"
                  name="exclusion-scope"
                  className="mt-1"
                  checked={scope === value}
                  onChange={() => setScope(value)}
                />
                <span>
                  {label}
                  <span className="block text-xs text-gray-500 dark:text-gray-400">{help}</span>
                </span>
              </label>
            ))}
          </div>
          {scope !== 'everywhere' && (
            <div className="mt-3 grid grid-cols-2 gap-2 rounded-lg bg-gray-50 dark:bg-gray-800/50 p-3">
              {providers.map((p) => (
                <label key={p.id} className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
                  <input type="checkbox" checked={selected.has(p.id)} onChange={() => toggle(p.id)} />
                  {p.name}
                  {!p.enabled && <span className="text-xs text-gray-400">(disabled)</span>}
                </label>
              ))}
            </div>
          )}
        </fieldset>
        <div>
          <label className="label" htmlFor="exclusion-note">Note (optional)</label>
          <input
            id="exclusion-note"
            type="text"
            className="input mt-1"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="e.g. local-only names"
          />
        </div>
        <ModalFooter>
          <Button variant="secondary" type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" isLoading={mutation.isPending}>
            {existing ? 'Save exclusion' : 'Exclude hostname'}
          </Button>
        </ModalFooter>
      </form>
    </Modal>
  );
}

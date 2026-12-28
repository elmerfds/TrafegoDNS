/**
 * API Documentation Page
 * Reference documentation for the TrafegoDNS REST API
 */
import { useState } from 'react';
import { ChevronDown, ChevronRight, Copy, Check, ExternalLink } from 'lucide-react';
import { Badge } from '../components/common';

import { apiGroups, type Endpoint, type EndpointGroup } from '../next/apiEndpoints';

const methodColors: Record<string, string> = {
  GET: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400',
  POST: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400',
  PUT: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400',
  PATCH: 'bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-400',
  DELETE: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400',
};

function EndpointRow({ endpoint, basePath }: { endpoint: Endpoint; basePath: string }) {
  const [copied, setCopied] = useState(false);
  const fullPath = `${basePath}${endpoint.path}`;

  const copyToClipboard = () => {
    navigator.clipboard.writeText(fullPath);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="flex items-start gap-3 py-3 px-4 hover:bg-gray-50 dark:hover:bg-gray-800/50 rounded-lg group">
      <span className={`px-2 py-1 text-xs font-bold rounded ${methodColors[endpoint.method]}`}>
        {endpoint.method}
      </span>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <code className="text-sm font-mono text-gray-900 dark:text-gray-100">{fullPath}</code>
          <button
            onClick={copyToClipboard}
            className="p-1 text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 opacity-0 group-hover:opacity-100 transition-opacity"
            title="Copy path"
          >
            {copied ? <Check className="w-4 h-4 text-green-500" /> : <Copy className="w-4 h-4" />}
          </button>
        </div>
        <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">{endpoint.description}</p>
        <div className="flex items-center gap-2 mt-2">
          {endpoint.auth === 'required' && (
            <Badge variant="default" size="sm">Auth Required</Badge>
          )}
          {endpoint.auth === 'none' && (
            <Badge variant="success" size="sm">Public</Badge>
          )}
          {endpoint.permission === 'admin' && (
            <Badge variant="error" size="sm">Admin Only</Badge>
          )}
          {endpoint.permission === 'write' && (
            <Badge variant="warning" size="sm">Write Permission</Badge>
          )}
          {endpoint.permission === 'read' && (
            <Badge variant="info" size="sm">Read Permission</Badge>
          )}
        </div>
      </div>
    </div>
  );
}

function EndpointGroupCard({ group }: { group: EndpointGroup }) {
  const [expanded, setExpanded] = useState(true);

  return (
    <div className="card overflow-hidden">
      <button
        onClick={() => setExpanded(!expanded)}
        className="w-full flex items-center justify-between p-4 hover:bg-gray-50 dark:hover:bg-gray-800/50 transition-colors"
      >
        <div>
          <h3 className="text-lg font-semibold text-gray-900 dark:text-white">{group.name}</h3>
          <p className="text-sm text-gray-500 dark:text-gray-400">{group.description}</p>
          <code className="text-xs text-primary-600 dark:text-primary-400 mt-1">{group.basePath}</code>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-sm text-gray-500">{group.endpoints.length} endpoints</span>
          {expanded ? (
            <ChevronDown className="w-5 h-5 text-gray-400" />
          ) : (
            <ChevronRight className="w-5 h-5 text-gray-400" />
          )}
        </div>
      </button>
      {expanded && (
        <div className="border-t border-gray-200 dark:border-gray-700 divide-y divide-gray-100 dark:divide-gray-800">
          {group.endpoints.map((endpoint, index) => (
            <EndpointRow key={index} endpoint={endpoint} basePath={group.basePath} />
          ))}
        </div>
      )}
    </div>
  );
}

export function ApiDocsPage() {
  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {/* Header */}
      <div>
        <h2 className="text-2xl font-bold text-gray-900 dark:text-white">API Reference</h2>
        <p className="text-gray-500 dark:text-gray-400 mt-1">
          REST API documentation for TrafegoDNS v2
        </p>
      </div>

      {/* Quick Info */}
      <div className="card p-4">
        <h3 className="text-sm font-semibold text-gray-900 dark:text-white mb-3">Quick Start</h3>
        <div className="space-y-2 text-sm text-gray-600 dark:text-gray-400">
          <p><strong>Base URL:</strong> <code className="bg-gray-100 dark:bg-gray-800 px-2 py-0.5 rounded">/api/v1</code></p>
          <p><strong>Authentication:</strong> Bearer token in <code className="bg-gray-100 dark:bg-gray-800 px-2 py-0.5 rounded">Authorization</code> header or API key</p>
          <p><strong>Content-Type:</strong> <code className="bg-gray-100 dark:bg-gray-800 px-2 py-0.5 rounded">application/json</code></p>
        </div>
        <div className="mt-4 p-3 bg-gray-50 dark:bg-gray-800 rounded-lg">
          <p className="text-xs font-medium text-gray-500 dark:text-gray-400 mb-2">Example Request:</p>
          <code className="text-sm text-gray-900 dark:text-gray-100 block">
            curl -H "Authorization: Bearer YOUR_TOKEN" \<br />
            &nbsp;&nbsp;http://localhost:3070/api/v1/dns/records
          </code>
        </div>
      </div>

      {/* Permission Levels */}
      <div className="card p-4">
        <h3 className="text-sm font-semibold text-gray-900 dark:text-white mb-3">Permission Levels</h3>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-sm">
          <div>
            <Badge variant="info" size="sm" className="mb-2">Read</Badge>
            <p className="text-gray-600 dark:text-gray-400">View data (all authenticated users)</p>
          </div>
          <div>
            <Badge variant="warning" size="sm" className="mb-2">Write</Badge>
            <p className="text-gray-600 dark:text-gray-400">Create, update, delete resources</p>
          </div>
          <div>
            <Badge variant="error" size="sm" className="mb-2">Admin</Badge>
            <p className="text-gray-600 dark:text-gray-400">System configuration and user management</p>
          </div>
        </div>
      </div>

      {/* Endpoint Groups */}
      <div className="space-y-4">
        {apiGroups.map((group) => (
          <EndpointGroupCard key={group.name} group={group} />
        ))}
      </div>

      {/* Footer */}
      <div className="text-center text-sm text-gray-500 dark:text-gray-400 py-4">
        <p>Need help? Check the <a href="https://github.com/elmerfds/TrafegoDNS" target="_blank" rel="noopener noreferrer" className="text-primary-600 hover:text-primary-700 dark:text-primary-400 inline-flex items-center gap-1">GitHub repository <ExternalLink className="w-3 h-3" /></a></p>
      </div>
    </div>
  );
}

'use client';

/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-23.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { MagnifyingGlassIcon } from '@heroicons/react/24/outline';

type ModelOption = {
  id: string;
  display_name?: string | null;
  vendor?: string | null;
};

type Props = {
  models: readonly ModelOption[];
  selected: readonly string[];
  disabled?: boolean;
  onChange: (next: string[]) => void;
};

function modelLabel(model: ModelOption | undefined, modelId: string): string {
  return model?.display_name?.trim() || modelId;
}

/** 用户可见模型：开启开关后门户模型广场 / 接入指南只展示这些模型；全部关闭表示不过滤。 */
export function UserVisibleModelsEditor({ models, selected, disabled = false, onChange }: Props) {
  const t = useTranslations('users.visibleModels');
  const [search, setSearch] = useState('');
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return models;
    return models.filter(
      (model) =>
        model.id.toLowerCase().includes(q) ||
        modelLabel(model, model.id).toLowerCase().includes(q) ||
        (model.vendor ?? '').toLowerCase().includes(q)
    );
  }, [models, search]);

  const toggle = (modelId: string) => {
    if (selectedSet.has(modelId)) {
      onChange(selected.filter((id) => id !== modelId));
    } else {
      onChange([...selected, modelId]);
    }
  };

  return (
    <section className="admin-content-panel admin-table-surface rounded-xl border border-gray-200 bg-white p-4 sm:p-6 mb-4">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-medium text-gray-900">{t('title')}</h2>
        <span className="text-xs text-gray-500">
          {selected.length > 0 ? t('selectedCount', { count: selected.length }) : t('unlimited')}
        </span>
      </div>
      <p className="mb-4 text-xs leading-5 text-gray-500">{t('hint')}</p>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <label className="relative block min-w-[12rem] flex-1">
          <MagnifyingGlassIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
          <input
            type="search"
            value={search}
            disabled={disabled}
            onChange={(event) => setSearch(event.target.value)}
            aria-label={t('search')}
            placeholder={t('search')}
            className="h-8 w-full rounded-md border border-gray-300 bg-white py-1.5 pl-9 pr-3 text-xs text-gray-900"
          />
        </label>
        {selected.length > 0 ? (
          <button
            type="button"
            disabled={disabled}
            onClick={() => onChange([])}
            className="h-8 rounded-md border border-gray-300 px-3 text-xs text-gray-700 hover:bg-gray-50 disabled:opacity-50"
          >
            {t('clear')}
          </button>
        ) : null}
      </div>
      <div className="max-h-72 overflow-auto rounded-md border border-gray-200">
        {filtered.length === 0 ? (
          <p className="px-3 py-4 text-xs text-gray-500">{t('empty')}</p>
        ) : (
          <ul className="divide-y divide-gray-100">
            {filtered.map((model) => {
              const checked = selectedSet.has(model.id);
              return (
                <li key={model.id} className="flex items-center gap-3 px-3 py-2 text-sm hover:bg-gray-50">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-gray-900">{modelLabel(model, model.id)}</span>
                    <span className="block truncate font-mono text-xs text-gray-500">{model.id}</span>
                  </span>
                  {model.vendor ? (
                    <span className="shrink-0 text-xs text-gray-400">{model.vendor}</span>
                  ) : null}
                  <button
                    type="button"
                    role="switch"
                    aria-checked={checked}
                    aria-label={t('toggle', { name: modelLabel(model, model.id) })}
                    disabled={disabled}
                    onClick={() => toggle(model.id)}
                    className={`relative h-5 w-9 shrink-0 rounded-full transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-500 focus-visible:ring-offset-2 disabled:opacity-50 ${
                      checked ? 'bg-gray-900' : 'bg-gray-300'
                    }`}
                  >
                    <span
                      className={`absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white transition-transform ${
                        checked ? 'translate-x-4' : ''
                      }`}
                      aria-hidden
                    />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}

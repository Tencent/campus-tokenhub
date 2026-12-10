'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from '@/ui/navigation';
import { useTranslations } from 'next-intl';
import { adminApiPath } from '@/lib/admin-browser-path';
import { readApiJson } from '@/lib/api-json';
import {
  ChevronDownIcon,
  ChevronRightIcon,
  EllipsisHorizontalIcon,
  PlusIcon,
} from '@heroicons/react/24/outline';

type DepartmentNode = {
  id: string;
  parentId: string | null;
  name: string;
  path: string;
  userCount: number;
  children: DepartmentNode[];
};

/** 就地编辑：新增挂在某个父节点下，改名直接替换节点名 */
type Inline =
  | { mode: 'add'; parentId: string; value: string }
  | { mode: 'rename'; id: string; value: string }
  | null;

function findNode(nodes: DepartmentNode[], id: string): DepartmentNode | null {
  for (const node of nodes) {
    if (node.id === id) return node;
    const found = findNode(node.children, id);
    if (found) return found;
  }
  return null;
}

function collectIds(nodes: DepartmentNode[], out: Set<string> = new Set()): Set<string> {
  for (const node of nodes) {
    out.add(node.id);
    collectIds(node.children, out);
  }
  return out;
}

/** 搜索时只保留命中的节点及其祖先，保证层级不丢。 */
function filterTree(nodes: DepartmentNode[], keyword: string): DepartmentNode[] {
  const q = keyword.trim().toLowerCase();
  if (!q) return nodes;
  const walk = (list: DepartmentNode[]): DepartmentNode[] =>
    list.flatMap((node) => {
      const children = walk(node.children);
      const hit = node.name.toLowerCase().includes(q) || node.path.toLowerCase().includes(q);
      return hit || children.length > 0 ? [{ ...node, children }] : [];
    });
  return walk(nodes);
}

function flatten(nodes: DepartmentNode[], depth = 0, out: Array<{ id: string; label: string; depth: number }> = []) {
  for (const node of nodes) {
    out.push({ id: node.id, label: node.name || node.path || node.id, depth });
    flatten(node.children, depth + 1, out);
  }
  return out;
}

/** 含子部门的用户数：与右侧列表口径保持一致 */
function subtreeCount(node: DepartmentNode): number {
  return node.children.reduce((sum, child) => sum + subtreeCount(child), node.userCount);
}

const INPUT_CLASS =
  'h-7 w-full min-w-0 rounded border border-gray-300 bg-white px-1.5 text-xs text-gray-900 outline-none focus:border-gray-400 focus:ring-2 focus:ring-gray-100';

const ACTION_CLASS =
  'rounded px-1.5 py-0.5 text-left text-xs text-gray-600 hover:bg-white hover:text-gray-900 disabled:opacity-50';

export function DepartmentTreeSidebar() {
  const t = useTranslations('users.departmentTree');
  const router = useRouter();
  const searchParams = useSearchParams();
  const selected = searchParams.get('department_id') ?? '';
  const [tree, setTree] = useState<DepartmentNode[]>([]);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(['root']));
  const [keyword, setKeyword] = useState('');
  const [inline, setInline] = useState<Inline>(null);
  /** 展开操作条的节点 id（跟着节点走，不再依赖选中态） */
  const [menuId, setMenuId] = useState('');
  const [moveId, setMoveId] = useState('');
  const [moveTarget, setMoveTarget] = useState('root');
  const [confirmId, setConfirmId] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const response = await fetch(adminApiPath('/api/admin/departments'));
      const data = await readApiJson<DepartmentNode[]>(response);
      if (!data.success || !data.data) throw new Error(data.message || t('loadFailed'));
      setTree(data.data);
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('loadFailed'));
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const selectedNode = useMemo(
    () => (selected ? findNode(tree, selected) : null),
    [selected, tree]
  );

  /** 深链进入或选中子节点时，把它的祖先链展开，否则选中项被折叠藏起来。 */
  useEffect(() => {
    if (!selected) return;
    const ancestors: string[] = [];
    const walk = (nodes: DepartmentNode[], trail: string[]): boolean => {
      for (const node of nodes) {
        if (node.id === selected) {
          ancestors.push(...trail);
          return true;
        }
        if (walk(node.children, [...trail, node.id])) return true;
      }
      return false;
    };
    if (walk(tree, []) && ancestors.length > 0) {
      setExpanded((prev) => {
        const next = new Set(prev);
        ancestors.forEach((id) => next.add(id));
        return next;
      });
    }
  }, [selected, tree]);

  const visibleTree = useMemo(() => filterTree(tree, keyword), [tree, keyword]);
  const searching = keyword.trim().length > 0;

  const closeTransient = useCallback(() => {
    setMenuId('');
    setMoveId('');
    setConfirmId('');
  }, []);

  /**
   * 节点操作条是就地浮层，点过按钮后焦点可能落回 body，
   * 只靠 aside 的 onKeyDown 会漏掉 Esc。仅在有浮层时接管全局 Esc，
   * 避免影响页面里其它弹窗的关闭逻辑。
   */
  const hasPopover = Boolean(inline || menuId || moveId || confirmId);
  useEffect(() => {
    if (!hasPopover) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setInline(null);
      closeTransient();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [hasPopover, closeTransient]);

  const go = (departmentId: string) => {
    closeTransient();
    setInline(null);
    const params = new URLSearchParams();
    if (departmentId) params.set('department_id', departmentId);
    // 选中部门固定含子部门，与右侧列表同一口径
    params.set('include_descendants', '1');
    router.push(`/gateway/users?${params.toString()}`, { scroll: false });
  };

  const mutate = async (method: 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown) => {
    setBusy(true);
    try {
      const response = await fetch(adminApiPath(`/api/admin/departments${path}`), {
        method,
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const data = await readApiJson<unknown>(response);
      if (!response.ok || !data.success) throw new Error(data.message || t('operationFailed'));
      await load();
      setError('');
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('operationFailed'));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const submitInline = async () => {
    if (!inline) return;
    const name = inline.value.trim();
    if (!name) return;

    if (inline.mode === 'add') {
      const parentId = inline.parentId;
      if (await mutate('POST', '', { parent_id: parentId, name })) {
        setExpanded((prev) => new Set(prev).add(parentId));
      }
    } else {
      await mutate('PATCH', `/${encodeURIComponent(inline.id)}`, { name });
    }
    setInline(null);
  };

  const moveExcluded = useMemo(() => {
    const moving = moveId ? findNode(tree, moveId) : null;
    return moving ? collectIds([moving]) : new Set<string>();
  }, [tree, moveId]);

  const moveOptions = useMemo(
    () => flatten(tree).filter((option) => !moveExcluded.has(option.id)),
    [tree, moveExcluded]
  );

  const openMove = (node: DepartmentNode) => {
    setMoveTarget(node.parentId ?? 'root');
    setMoveId(node.id);
    setMenuId('');
    setConfirmId('');
  };

  const submitMove = async (node: DepartmentNode) => {
    if (!moveTarget) return;
    if (await mutate('PATCH', `/${encodeURIComponent(node.id)}`, { parent_id: moveTarget })) {
      setMoveId('');
    }
  };

  const remove = async (node: DepartmentNode) => {
    if (node.id === 'root') return;
    if (await mutate('DELETE', `/${encodeURIComponent(node.id)}`)) {
      setConfirmId('');
      if (selected === node.id) go('');
    }
  };

  const renderActions = (node: DepartmentNode, depth: number) => {
    if (moveId === node.id) {
      return (
        <div className="mb-1 mt-0.5 space-y-1 rounded-md bg-gray-50 px-1.5 py-1" style={{ marginLeft: `${depth * 14 + 22}px` }}>
          <p className="text-xs text-gray-500">{t('moveTitle', { name: node.name })}</p>
          <select
            value={moveTarget}
            onChange={(event) => setMoveTarget(event.target.value)}
            aria-label={t('moveTarget')}
            className={INPUT_CLASS}
          >
            {moveOptions.map((option) => (
              <option key={option.id} value={option.id}>
                {'—'.repeat(option.depth)} {option.label}
              </option>
            ))}
          </select>
          <div className="flex justify-end gap-1">
            <button type="button" onClick={() => setMoveId('')} className={ACTION_CLASS}>
              {t('cancel')}
            </button>
            <button
              type="button"
              onClick={() => void submitMove(node)}
              disabled={busy || moveTarget === (node.parentId ?? 'root')}
              className="rounded bg-gray-900 px-2 py-0.5 text-xs text-white hover:bg-gray-800 disabled:opacity-50"
            >
              {t('submit')}
            </button>
          </div>
        </div>
      );
    }

    if (confirmId === node.id) {
      return (
        <div
          className="mb-1 mt-0.5 flex items-center gap-1.5 rounded-md bg-red-50 px-2 py-1 text-xs text-red-700"
          style={{ marginLeft: `${depth * 14 + 22}px` }}
        >
          <span className="min-w-0 flex-1 truncate">{t('confirmRemoveHint', { name: node.name })}</span>
          <button
            type="button"
            onClick={() => void remove(node)}
            disabled={busy}
            className="shrink-0 rounded bg-red-600 px-2 py-0.5 text-white hover:bg-red-700 disabled:opacity-50"
          >
            {t('remove')}
          </button>
          <button
            type="button"
            onClick={() => setConfirmId('')}
            className="shrink-0 rounded px-1.5 py-0.5 text-red-700 hover:bg-red-100"
          >
            {t('cancel')}
          </button>
        </div>
      );
    }

    if (menuId !== node.id) return null;

    return (
      <div
        className="mb-1 mt-0.5 flex items-center gap-0.5 rounded-md bg-gray-50 px-1 py-1"
        style={{ marginLeft: `${depth * 14 + 22}px` }}
        role="group"
      >
        {node.id === 'root' ? (
          <button
            type="button"
            onClick={() => setInline({ mode: 'add', parentId: node.id, value: '' })}
            className={ACTION_CLASS}
          >
            {t('newChild')}
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => setInline({ mode: 'rename', id: node.id, value: node.name })}
          className={ACTION_CLASS}
        >
          {t('rename')}
        </button>
        {node.id !== 'root' ? (
          <>
            <button type="button" onClick={() => openMove(node)} className={ACTION_CLASS}>
              {t('move')}
            </button>
            <button
              type="button"
              onClick={() => {
                setConfirmId(node.id);
                setMenuId('');
              }}
              className="rounded px-1.5 py-0.5 text-left text-xs text-red-600 hover:bg-white hover:text-red-700"
            >
              {t('remove')}
            </button>
          </>
        ) : null}
      </div>
    );
  };

  const renderInlineRow = (parentId: string, depth: number) => {
    if (inline?.mode !== 'add' || inline.parentId !== parentId) return null;
    return (
      <div className="mb-1 mt-0.5 flex items-center gap-1" style={{ paddingLeft: `${depth * 14 + 6}px` }}>
        <input
          autoFocus
          value={inline.value}
          onChange={(event) => setInline({ ...inline, value: event.target.value })}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void submitInline();
            if (event.key === 'Escape') setInline(null);
          }}
          aria-label={t('newChild')}
          placeholder={t('newChild')}
          className={INPUT_CLASS}
        />
        <button type="button" onClick={() => setInline(null)} className="shrink-0 rounded px-1.5 py-0.5 text-xs text-gray-500 hover:bg-gray-100">
          {t('cancel')}
        </button>
      </div>
    );
  };

  const renderNode = (node: DepartmentNode, depth: number) => {
    const isOpen = searching || expanded.has(node.id);
    const hasChildren = node.children.length > 0;
    const isSelected = selected === node.id;
    const renameDraft = inline?.mode === 'rename' && inline.id === node.id ? inline : null;

    return (
      <div key={node.id}>
        <div
          className={`group flex items-center gap-1 rounded-md px-1.5 py-1 text-sm ${
            isSelected ? 'bg-gray-100 font-medium text-gray-900' : 'text-gray-700 hover:bg-gray-50'
          }`}
          style={{ paddingLeft: `${depth * 14 + 6}px` }}
        >
          <button
            type="button"
            aria-label={isOpen ? t('collapse') : t('expand')}
            onClick={() => {
              setMenuId('');
              setExpanded((prev) => {
                const next = new Set(prev);
                if (next.has(node.id)) next.delete(node.id);
                else next.add(node.id);
                return next;
              });
            }}
            className={`h-4 w-4 shrink-0 text-gray-400 ${hasChildren ? '' : 'invisible'}`}
          >
            {isOpen ? <ChevronDownIcon /> : <ChevronRightIcon />}
          </button>

          {renameDraft ? (
            <input
              autoFocus
              value={renameDraft.value}
              onChange={(event) => setInline({ ...renameDraft, value: event.target.value })}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void submitInline();
                if (event.key === 'Escape') setInline(null);
              }}
              onBlur={() => setInline(null)}
              aria-label={t('renameTitle')}
              className={INPUT_CLASS}
            />
          ) : (
            <button
              type="button"
              onClick={() => go(node.id)}
              className="min-w-0 flex-1 truncate text-left"
              title={node.path || node.name}
            >
              {node.name}
            </button>
          )}

          {renameDraft ? null : (
            <>
              <span
                className={`shrink-0 text-xs text-gray-400 ${isSelected ? 'hidden' : 'group-hover:hidden'}`}
                title={t('countWithDescendants')}
              >
                {subtreeCount(node)}
              </span>
              {/* 悬停时直接给「加子部门」和「更多」，常用动作不用先进菜单 */}
              <button
                type="button"
                aria-label={t('newChild')}
                title={t('newChild')}
                onClick={() => {
                  closeTransient();
                  setInline({ mode: 'add', parentId: node.id, value: '' });
                  setExpanded((prev) => new Set(prev).add(node.id));
                }}
                className={`shrink-0 rounded p-0.5 text-gray-400 hover:bg-white hover:text-gray-700 ${
                  inline?.mode === 'add' && inline.parentId === node.id
                    ? 'bg-white opacity-100'
                    : isSelected
                      ? 'opacity-100'
                      : 'opacity-0 group-hover:opacity-100 focus:opacity-100'
                }`}
              >
                <PlusIcon className="h-4 w-4" />
              </button>
              <button
                type="button"
                aria-label={t('more')}
                aria-expanded={menuId === node.id}
                onClick={() => {
                  setInline(null);
                  setMoveId('');
                  setConfirmId('');
                  setMenuId(menuId === node.id ? '' : node.id);
                }}
                className={`shrink-0 rounded p-0.5 text-gray-400 hover:bg-white hover:text-gray-700 ${
                  menuId === node.id ? 'bg-white opacity-100' : isSelected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus:opacity-100'
                }`}
              >
                <EllipsisHorizontalIcon className="h-4 w-4" />
              </button>
            </>
          )}
        </div>

        {renderActions(node, depth)}
        {renderInlineRow(node.id, depth + 1)}

        {isOpen && hasChildren ? (
          <div>{node.children.map((child) => renderNode(child, depth + 1))}</div>
        ) : null}
      </div>
    );
  };

  return (
    <aside
      className="w-full shrink-0 rounded-xl border border-gray-200 bg-white p-3 lg:w-[260px]"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        setInline(null);
        closeTransient();
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => go('')}
          className={`text-sm font-medium ${selected ? 'text-gray-600' : 'text-gray-900'}`}
        >
          {t('allUsers')}
        </button>
        <button
          type="button"
          onClick={() => {
            closeTransient();
            setInline({ mode: 'add', parentId: 'root', value: '' });
            setExpanded((prev) => new Set(prev).add('root'));
          }}
          disabled={busy}
          className="flex h-6 items-center gap-0.5 rounded px-1.5 text-xs text-gray-600 hover:bg-gray-100 disabled:opacity-50"
          title={t('newAtRoot')}
        >
          <PlusIcon className="h-3.5 w-3.5" />
          {t('newAtRoot')}
        </button>
      </div>

      <input
        type="search"
        value={keyword}
        onChange={(event) => setKeyword(event.target.value)}
        aria-label={t('search')}
        placeholder={t('searchPlaceholder')}
        className="mt-2 h-8 w-full rounded-md border border-gray-200 bg-white px-2 text-xs outline-none focus:border-gray-400 focus:ring-2 focus:ring-gray-100"
      />

      <div className="mt-2 max-h-[calc(100dvh-320px)] overflow-y-auto">
        {visibleTree.map((node) => renderNode(node, 0))}
        {searching && visibleTree.length === 0 ? (
          <p className="px-1 py-2 text-xs text-gray-400">{t('noMatch')}</p>
        ) : null}
      </div>

      {error ? <p className="mt-2 text-xs text-red-600">{error}</p> : null}
    </aside>
  );
}

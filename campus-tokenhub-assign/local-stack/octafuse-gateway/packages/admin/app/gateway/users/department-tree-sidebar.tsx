'use client';

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useRouter, useSearchParams } from '@/ui/navigation';
import { useTranslations } from 'next-intl';
import { adminApiPath } from '@/lib/admin-browser-path';
import { readApiJson } from '@/lib/api-json';
import { AdminDialog } from '@/components/admin-dialog';
import {
  ArrowsRightLeftIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  EllipsisHorizontalIcon,
  PencilSquareIcon,
  PlusIcon,
  TrashIcon,
} from '@heroicons/react/24/outline';

type DepartmentNode = {
  id: string;
  parentId: string | null;
  name: string;
  path: string;
  userCount: number;
  children: DepartmentNode[];
};

/** 就地新增：始终挂在某个父节点下，回车或点保存提交 */
type Inline = { parentId: string; value: string } | null;

/** 节点操作弹窗：菜单里选中的子功能各自弹窗完成，不在树行里挤一排按钮 */
type DialogStep = 'rename' | 'move' | 'delete';

type NodeDialog = {
  node: DepartmentNode;
  step: DialogStep;
  value: string;
  targetId: string;
};

/** 「…」下拉菜单：锚在触发按钮上，portal 到 body 以免被树的滚动容器裁掉 */
type NodeMenu = {
  node: DepartmentNode;
  anchor: HTMLElement;
};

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

/** 就地新增框贴在紧凑的树行里：h-7 需要 !min-h-0 才能压过 globals.css 的全局 min-height:36px；
 *  焦点态用 focus:outline-none 覆盖全局 focus-visible 描边，改由浅灰 ring 表达。 */
const INPUT_CLASS =
  'h-7 !min-h-0 w-full min-w-0 rounded border border-gray-300 bg-white px-1.5 text-xs text-gray-900 focus:border-gray-400 focus:outline-none focus:ring-2 focus:ring-gray-100';

/** 就地新增行里的紧凑主按钮：h-7 与同排输入框等高 */
const INLINE_PRIMARY_CLASS =
  'flex h-7 shrink-0 items-center rounded bg-gray-900 px-2 text-xs text-white hover:bg-gray-800 disabled:opacity-40';

const INLINE_SECONDARY_CLASS =
  'flex h-7 shrink-0 items-center rounded px-1.5 text-xs text-gray-500 hover:bg-gray-100';

const DIALOG_INPUT_CLASS =
  'w-full rounded-md border border-gray-200 bg-white px-3 py-2 text-sm text-gray-900 placeholder:text-gray-400 focus:border-gray-500 focus:outline-none focus:ring-2 focus:ring-gray-100';

/** 下拉菜单项：与后台其它 kebab 菜单同一套视觉 */
const MENU_ITEM_CLASS =
  'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm text-gray-700 hover:bg-gray-50 focus-visible:bg-gray-100 focus-visible:outline-none';

const DIALOG_SECONDARY_CLASS =
  'rounded-lg border border-gray-200 bg-white px-4 py-2 text-sm text-gray-700 disabled:opacity-40';

const DIALOG_PRIMARY_CLASS =
  'rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800 disabled:opacity-40';

const DIALOG_DANGER_CLASS =
  'rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-40';

export function DepartmentTreeSidebar() {
  const t = useTranslations('users.departmentTree');
  const router = useRouter();
  const searchParams = useSearchParams();
  const selected = searchParams.get('department_id') ?? '';
  const [tree, setTree] = useState<DepartmentNode[]>([]);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(['root']));
  const [keyword, setKeyword] = useState('');
  const [inline, setInline] = useState<Inline>(null);
  /** 「…」下拉菜单（null = 关闭） */
  const [menu, setMenu] = useState<NodeMenu | null>(null);
  const [menuPosition, setMenuPosition] = useState<{ top: number; left: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const menuId = useId();
  /** 子功能弹窗（null = 关闭） */
  const [dialog, setDialog] = useState<NodeDialog | null>(null);
  const dialogBodyRef = useRef<HTMLDivElement>(null);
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

  const go = (departmentId: string) => {
    setInline(null);
    setDialog(null);
    setMenu(null);
    setMenuPosition(null);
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
    const parentId = inline.parentId;
    // 失败时保留输入框，错误信息显示在树下方，用户可以直接改完再提交
    if (await mutate('POST', '', { parent_id: parentId, name })) {
      setExpanded((prev) => new Set(prev).add(parentId));
      setInline(null);
    }
  };

  const dialogNode = dialog?.node ?? null;
  const dialogStep = dialog?.step ?? null;

  const openMenu = (node: DepartmentNode, anchor: HTMLElement) => {
    setInline(null);
    setDialog(null);
    setError('');
    setMenu({ node, anchor });
  };

  const closeMenu = (restoreFocus = false) => {
    const anchor = menu?.anchor ?? null;
    setMenu(null);
    setMenuPosition(null);
    if (restoreFocus) anchor?.focus();
  };

  /** 菜单项 → 对应的子功能弹窗 */
  const pickAction = (step: DialogStep) => {
    const node = menu?.node ?? null;
    if (!node) return;
    closeMenu();
    setError('');
    setDialog({ node, step, value: node.name, targetId: node.parentId ?? 'root' });
  };

  const closeDialog = () => {
    setError('');
    setDialog(null);
  };

  /** 菜单位置：贴在触发按钮下方右对齐，下方放不下就翻到上方 */
  useLayoutEffect(() => {
    if (!menu) {
      setMenuPosition(null);
      return;
    }
    const update = () => {
      const anchor = menu.anchor.getBoundingClientRect();
      const width = menuRef.current?.offsetWidth ?? 160;
      const height = menuRef.current?.offsetHeight ?? 132;
      const below = anchor.bottom + 6;
      const top = below + height <= window.innerHeight - 12 ? below : Math.max(12, anchor.top - height - 6);
      setMenuPosition({
        top,
        left: Math.max(12, Math.min(anchor.right - width, window.innerWidth - width - 12)),
      });
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [menu]);

  /** 打开后焦点进菜单，点外部关闭 */
  useEffect(() => {
    if (!menu) return;
    const frame = requestAnimationFrame(() => menuItemRefs.current[0]?.focus());
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      // 触发按钮自己处理开合，点它不算「点外部」
      if (menuRef.current?.contains(target) || menu.anchor.contains(target)) return;
      setMenu(null);
      setMenuPosition(null);
    };
    document.addEventListener('pointerdown', outside);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('pointerdown', outside);
    };
  }, [menu]);

  /** AdminDialog 打开后会把焦点放到面板上，这里把焦点补到表单控件。 */
  useEffect(() => {
    if (!dialogStep || dialogStep === 'delete') return;
    const frame = requestAnimationFrame(() => {
      dialogBodyRef.current?.querySelector<HTMLElement>('input, select')?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [dialogStep, dialogNode]);

  /** 移动目标排除自身及其子树，否则会成环 */
  const moveOptions = useMemo(() => {
    if (!dialogNode) return [];
    const excluded = collectIds([dialogNode]);
    return flatten(tree).filter((option) => !excluded.has(option.id));
  }, [tree, dialogNode]);

  const submitRename = async () => {
    if (!dialog) return;
    const name = dialog.value.trim();
    if (!name || name === dialog.node.name) return;
    if (await mutate('PATCH', `/${encodeURIComponent(dialog.node.id)}`, { name })) closeDialog();
  };

  const submitMove = async () => {
    if (!dialog) return;
    const { node, targetId } = dialog;
    if (!targetId || targetId === (node.parentId ?? 'root')) return;
    if (await mutate('PATCH', `/${encodeURIComponent(node.id)}`, { parent_id: targetId })) {
      // 展开新父节点，移动完能立刻看到结果
      setExpanded((prev) => new Set(prev).add(targetId));
      closeDialog();
    }
  };

  const submitRemove = async () => {
    if (!dialog || dialog.node.id === 'root') return;
    const removedId = dialog.node.id;
    if (await mutate('DELETE', `/${encodeURIComponent(removedId)}`)) {
      closeDialog();
      if (selected === removedId) go('');
    }
  };

  /** 子功能弹窗：改名 / 移动到 / 删除各自一个表单 */
  const renderDialog = () => {
    if (!dialog) return null;
    const node = dialog.node;
    const hint = node.path && node.path !== node.name ? node.path : undefined;
    const title =
      dialog.step === 'rename'
        ? t('renameTitle')
        : dialog.step === 'move'
          ? t('moveTitle', { name: node.name })
          : t('confirmRemove');
    const canSave =
      dialog.step === 'rename'
        ? dialog.value.trim().length > 0 && dialog.value.trim() !== node.name
        : dialog.targetId !== (node.parentId ?? 'root');

    const footer = (
      <div className="flex justify-end gap-2">
        <button type="button" onClick={closeDialog} disabled={busy} className={DIALOG_SECONDARY_CLASS}>
          {t('cancel')}
        </button>
        {dialog.step === 'delete' ? (
          <button type="button" onClick={() => void submitRemove()} disabled={busy} className={DIALOG_DANGER_CLASS}>
            {t('remove')}
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void (dialog.step === 'rename' ? submitRename() : submitMove())}
            disabled={busy || !canSave}
            className={DIALOG_PRIMARY_CLASS}
          >
            {t('submit')}
          </button>
        )}
      </div>
    );

    return (
      <AdminDialog open title={title} hint={hint} busy={busy} size="md" onClose={closeDialog} footer={footer}>
        <div ref={dialogBodyRef}>
          {dialog.step === 'rename' ? (
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-gray-500">{t('nameLabel')}</span>
              <input
                value={dialog.value}
                onChange={(event) =>
                  setDialog((prev) => (prev ? { ...prev, value: event.target.value } : prev))
                }
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void submitRename();
                }}
                maxLength={80}
                aria-label={t('nameLabel')}
                className={DIALOG_INPUT_CLASS}
              />
            </label>
          ) : null}

          {dialog.step === 'move' ? (
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-gray-500">{t('moveTarget')}</span>
              <select
                value={dialog.targetId}
                onChange={(event) =>
                  setDialog((prev) => (prev ? { ...prev, targetId: event.target.value } : prev))
                }
                aria-label={t('moveTarget')}
                className={DIALOG_INPUT_CLASS}
              >
                {moveOptions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {'—'.repeat(option.depth)} {option.label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}

          {dialog.step === 'delete' ? (
            <div className="space-y-2">
              <p className="text-sm text-gray-800">{t('confirmRemoveHint', { name: node.name })}</p>
              <p className="text-xs leading-5 text-gray-500">{t('removeHint')}</p>
            </div>
          ) : null}

          {error ? <p className="mt-3 text-xs text-red-600">{error}</p> : null}
        </div>
      </AdminDialog>
    );
  };

  /** 「…」下拉菜单：只做动作入口，具体表单各自弹窗 */
  const renderMenu = () => {
    if (!menu) return null;
    const isRoot = menu.node.id === 'root';
    return createPortal(
      <div
        ref={menuRef}
        id={menuId}
        role="menu"
        aria-label={t('more')}
        style={{
          top: menuPosition?.top ?? 0,
          left: menuPosition?.left ?? 0,
          visibility: menuPosition ? 'visible' : 'hidden',
        }}
        className="fixed z-[80] w-36 rounded-xl border border-gray-200 bg-white p-1 shadow-panel"
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            closeMenu(true);
          }
          if (event.key === 'Tab') closeMenu();
        }}
      >
        <button
          ref={(element) => {
            menuItemRefs.current[0] = element;
          }}
          type="button"
          role="menuitem"
          tabIndex={-1}
          onClick={() => pickAction('rename')}
          className={MENU_ITEM_CLASS}
        >
          <PencilSquareIcon className="h-4 w-4 shrink-0 text-gray-400" aria-hidden="true" />
          {t('rename')}
        </button>
        {isRoot ? null : (
          <>
            <button
              ref={(element) => {
                menuItemRefs.current[1] = element;
              }}
              type="button"
              role="menuitem"
              tabIndex={-1}
              onClick={() => pickAction('move')}
              className={MENU_ITEM_CLASS}
            >
              <ArrowsRightLeftIcon className="h-4 w-4 shrink-0 text-gray-400" aria-hidden="true" />
              {t('move')}
            </button>
            <button
              ref={(element) => {
                menuItemRefs.current[2] = element;
              }}
              type="button"
              role="menuitem"
              tabIndex={-1}
              onClick={() => pickAction('delete')}
              className={`${MENU_ITEM_CLASS} text-red-600 hover:bg-red-50`}
            >
              <TrashIcon className="h-4 w-4 shrink-0 text-red-500" aria-hidden="true" />
              {t('remove')}
            </button>
          </>
        )}
      </div>,
      document.body
    );
  };

  const renderInlineRow = (parentId: string, depth: number) => {
    if (!inline || inline.parentId !== parentId) return null;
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
        <button
          type="button"
          onClick={() => void submitInline()}
          disabled={busy || inline.value.trim().length === 0}
          className={INLINE_PRIMARY_CLASS}
        >
          {t('submit')}
        </button>
        <button type="button" onClick={() => setInline(null)} className={INLINE_SECONDARY_CLASS}>
          {t('cancel')}
        </button>
      </div>
    );
  };

  const renderNode = (node: DepartmentNode, depth: number) => {
    const isOpen = searching || expanded.has(node.id);
    const hasChildren = node.children.length > 0;
    const isSelected = selected === node.id;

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

          <button
            type="button"
            onClick={() => go(node.id)}
            className="min-w-0 flex-1 truncate text-left"
            title={node.path || node.name}
          >
            {node.name}
          </button>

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
              closeMenu();
              setDialog(null);
              setInline({ parentId: node.id, value: '' });
              setExpanded((prev) => new Set(prev).add(node.id));
            }}
            className={`shrink-0 rounded p-0.5 text-gray-400 hover:bg-white hover:text-gray-700 ${
              inline?.parentId === node.id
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
            aria-haspopup="menu"
            aria-expanded={menu?.node.id === node.id}
            aria-controls={menu?.node.id === node.id ? menuId : undefined}
            onClick={(event) => {
              if (menu?.node.id === node.id) closeMenu(true);
              else openMenu(node, event.currentTarget);
            }}
            className={`shrink-0 rounded p-0.5 text-gray-400 hover:bg-white hover:text-gray-700 ${
              menu?.node.id === node.id
                ? 'bg-white opacity-100'
                : isSelected
                  ? 'opacity-100'
                  : 'opacity-0 group-hover:opacity-100 focus:opacity-100'
            }`}
          >
            <EllipsisHorizontalIcon className="h-4 w-4" />
          </button>
        </div>

        {renderInlineRow(node.id, depth + 1)}

        {isOpen && hasChildren ? (
          <div>{node.children.map((child) => renderNode(child, depth + 1))}</div>
        ) : null}
      </div>
    );
  };

  return (
    <>
      <aside
        className="w-full shrink-0 rounded-xl border border-gray-200 bg-white p-3 lg:w-[260px]"
        onKeyDown={(event) => {
          if (event.key === 'Escape') setInline(null);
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
              closeMenu();
              setDialog(null);
              setInline({ parentId: 'root', value: '' });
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
          className="mt-2 h-8 w-full rounded-md border border-gray-200 bg-white px-2 text-xs focus:border-gray-400 focus:outline-none focus:ring-2 focus:ring-gray-100"
        />

        <div className="mt-2 max-h-[calc(100dvh-320px)] overflow-y-auto">
          {visibleTree.map((node) => renderNode(node, 0))}
          {searching && visibleTree.length === 0 ? (
            <p className="px-1 py-2 text-xs text-gray-400">{t('noMatch')}</p>
          ) : null}
        </div>

        {error ? <p className="mt-2 text-xs text-red-600">{error}</p> : null}
      </aside>
      {renderMenu()}
      {renderDialog()}
    </>
  );
}

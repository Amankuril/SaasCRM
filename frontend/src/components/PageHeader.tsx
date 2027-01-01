import { ChevronRight, type LucideIcon } from 'lucide-react';
import { useContext, type CSSProperties, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router';
import { currentTool } from '../layouts/nav';
import { WorkspaceContext } from '../layouts/workspaceContext';
import { t } from '../lib/i18n';
import { cn } from './ui';

/**
 * The banner on top of every tool: icon, name, what it is for, where you are, and the main action.
 * The icon, purpose and first breadcrumbs come from the menu (layouts/nav.ts), so they always match it.
 */
export function PageHeader({
  title,
  description,
  actions,
  icon,
  crumbs = [],
  compact = false,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  icon?: LucideIcon;
  /** Steps between the tool and this page. */
  crumbs?: { label: string; to: string }[];
  /** One slim row, for tools that need the height (inbox). */
  compact?: boolean;
  className?: string;
}) {
  const { pathname } = useLocation();
  const workspace = useContext(WorkspaceContext)?.workspace;
  const tool = currentTool(pathname, workspace);
  const Icon = icon ?? tool?.icon;
  const home = /^\/w\/[^/]+/.exec(pathname)?.[0];
  const toolPath = tool ? `${home}${tool.to ? `/${tool.to}` : ''}` : '';
  // A title that is the tool's own name is ours to translate; others can be a customer's name.
  const heading = tool && title === tool.label ? t(tool.label) : title;
  const name = typeof title === 'string' ? title : null;
  const trail = home && pathname !== home ? [{ label: t('Home'), to: home }, ...(tool && pathname !== toolPath && tool.label !== name ? [{ label: t(tool.label), to: toolPath }] : []), ...crumbs] : crumbs;
  return (
    <header className={cn('zc-page-header relative flex flex-wrap items-center gap-x-4 gap-y-3 rounded-2xl border border-slate-200 bg-surface shadow-card', compact ? 'px-3 py-2' : 'zc-page-header-full mb-5 px-4 py-3.5 sm:px-5', className)}>
      {Icon && (
        <span className={cn('zc-page-icon flex shrink-0 items-center justify-center rounded-full bg-brand-600 text-white shadow-key', compact ? 'size-9' : 'size-11')} style={tool?.color ? ({ '--c': tool.color } as CSSProperties) : undefined} aria-hidden>
          <Icon className={compact ? 'size-4' : 'size-5'} strokeWidth={1.75} />
        </span>
      )}
      <div className="min-w-0 flex-1 basis-52">
        {trail.length > 0 && !compact && (
          <nav aria-label="Breadcrumb" className="mb-0.5">
            <ol className="flex flex-wrap items-center gap-1 text-xs text-slate-500">
              {trail.map((c) => (
                <li key={c.to + c.label} className="flex items-center gap-1">
                  <Link to={c.to} className="rounded hover:text-ink hover:underline">
                    {c.label}
                  </Link>
                  <ChevronRight className="size-3" aria-hidden />
                </li>
              ))}
              <li aria-current="page" className="truncate text-slate-700">
                {typeof heading === 'string' ? heading : tool && t(tool.label)}
              </li>
            </ol>
          </nav>
        )}
        <div className={cn(compact && 'flex flex-wrap items-baseline gap-x-3')}>
          <h1 className={cn('font-semibold text-ink', compact ? 'text-base leading-6' : 'text-xl leading-7')}>{heading}</h1>
          <div className={cn('text-sm text-slate-500', compact && 'hidden truncate md:block')}>{description ?? (tool && t(tool.purpose))}</div>
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

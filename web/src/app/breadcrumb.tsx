import { Link, useLocation } from 'react-router-dom';
import { breadcrumbFor } from './navigation';
import { usePluginPageLabel } from './plugin-page-label';

/** 顶栏面包屑：13px 单行，祖先可点，当前页 aria-current 且不可点；插件详情末级跟随显示名。 */
export function ShellBreadcrumb() {
  const { pathname, search } = useLocation();
  const pluginLabel = usePluginPageLabel(pathname);
  const items = breadcrumbFor(pathname, search, pluginLabel);
  return (
    <nav
      aria-label="面包屑"
      data-testid="shell-breadcrumb"
      className="flex min-w-0 items-center gap-2 text-meta text-muted"
    >
      {items.map((item, index) => {
        const last = index === items.length - 1;
        return (
          <span key={`${item.label}-${index}`} className="flex min-w-0 items-center gap-1.5">
            {index > 0 ? (
              <span aria-hidden className="shrink-0 text-hint text-dim">
                /
              </span>
            ) : null}
            {last || !item.to ? (
              <span
                aria-current={last ? 'page' : undefined}
                className="min-w-0 truncate text-text-soft"
                title={item.label}
              >
                {item.label}
              </span>
            ) : (
              <Link
                to={item.to}
                className="shrink-0 text-muted transition-colors hover:text-text"
                title={item.label}
              >
                {item.label}
              </Link>
            )}
          </span>
        );
      })}
    </nav>
  );
}

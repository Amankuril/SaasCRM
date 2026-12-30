import { Link, Navigate } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { PANEL_INFO } from '../config/panels';
import { AuthLayout } from '../layouts/AuthLayout';

/** Shown once to someone with several panels; after that the last used one opens. */
export function ChoosePanelPage() {
  const { workspaces } = useAuth();
  if (!workspaces.length) return <Navigate to="/" replace />;
  return (
    <AuthLayout title="Choose a panel" subtitle="You can switch at any time from the top left.">
      <ul className="space-y-3">
        {workspaces.map((w) => (
          <li key={w.id}>
            <Link to={`/w/${w.id}`} className="block rounded-xl border border-slate-200 bg-surface px-4 py-3 hover:border-brand-600">
              <span className="block text-sm font-semibold text-ink">{w.name}</span>
              <span className="block text-xs text-slate-500">
                {PANEL_INFO[w.panel].label}
                {w.plan && ` · ${w.plan.status === 'unpaid' ? 'Not paid yet' : w.plan.name}`}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </AuthLayout>
  );
}

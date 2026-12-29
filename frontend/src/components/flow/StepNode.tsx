import { Handle, Position, type NodeProps } from '@xyflow/react';
import { AlertTriangle } from 'lucide-react';
import { createContext, memo, useContext } from 'react';
import type { FlowGraphNode } from '../../lib/api';
import { cn } from '../ui';
import { NODE_META, NODE_TONE, nodeOutputs, nodeSummary } from './meta';

export interface BuilderContextValue {
  issues: Map<string, string[]>;
  tagName: (id: string) => string;
  templateName: (id: string) => string;
  formName: (id: string) => string;
  /** Node ids currently holding a live execution (from the runs list). */
  activeNodes: Set<string>;
}

export const BuilderContext = createContext<BuilderContextValue>({
  issues: new Map(),
  tagName: () => '',
  templateName: () => '',
  formName: () => '',
  activeNodes: new Set(),
});

/** One card on the canvas: icon, title, summary, an input on top and labelled outputs below. */
export const StepNode = memo(function StepNode({ id, type, data, selected }: NodeProps) {
  const ctx = useContext(BuilderContext);
  const node = { type, data } as Pick<FlowGraphNode, 'type' | 'data'>;
  const meta = NODE_META[node.type];
  const outputs = nodeOutputs(node);
  const issues = ctx.issues.get(id);
  const Icon = meta.icon;
  const tone = NODE_TONE[meta.tone];

  return (
    <div
      className={cn(
        'group/step w-64 rounded-2xl border bg-surface text-left shadow-card transition-[box-shadow,border-color] hover:shadow-card-lift',
        selected ? 'border-brand-600 ring-2 ring-brand-600' : 'border-slate-200',
        issues && 'border-red-500 ring-2 ring-red-500/60',
      )}
    >
      <span className={cn('absolute inset-x-5 top-0 h-1 rounded-b-full', tone.bar)} aria-hidden />
      {node.type !== 'trigger' && <Handle type="target" position={Position.Top} className="!size-3.5 !border-2 !border-surface !bg-slate-500" />}
      <div className="flex items-center gap-2 border-b border-slate-100 px-3 pt-3 pb-2">
        <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-full shadow-key', tone.solid)}>
          <Icon className="size-4" strokeWidth={1.75} />
        </span>
        <span className="min-w-0 truncate text-sm font-semibold text-ink">{meta.label}</span>
        {ctx.activeNodes.has(id) && <span className="ml-auto size-2 animate-pulse rounded-full bg-emerald-500" title="Contacts are here right now" />}
        {issues && <AlertTriangle className="ml-auto size-3.5 text-red-500" />}
      </div>
      {node.type === 'send_image' && typeof node.data.link === 'string' && node.data.link.startsWith('http') && (
        <img src={node.data.link} alt="" className="mx-3 mt-2 h-24 w-[calc(100%-1.5rem)] rounded-md bg-slate-100 object-cover" loading="lazy" />
      )}
      <p className="line-clamp-3 px-3 py-2 text-xs whitespace-pre-wrap text-slate-600">
        {nodeSummary(node, { tag: ctx.tagName, template: ctx.templateName, form: ctx.formName })}
      </p>
      {issues && <p className="px-3 pb-2 text-[11px] text-red-600">{issues[0]}</p>}

      {outputs.length > 4 ? (
        // Many branches (list options): one row each, connected from the right edge.
        <div className="border-t border-slate-100 py-1">
          {outputs.map((o) => (
            <div key={o.id} className="relative px-3 py-1 text-right">
              <span className="block truncate text-[11px] font-medium text-slate-500">{o.label}</span>
              <Handle type="source" id={o.id} position={Position.Right} className={cn('!size-3.5 !border-2 !border-surface transition-transform hover:!scale-125', o.id === 'no_reply' ? '!bg-slate-400' : '!bg-emerald-600')} />
            </div>
          ))}
        </div>
      ) : outputs.length > 0 ? (
        <div className={cn('flex border-t border-slate-100', outputs.length === 1 && 'justify-center')}>
          {outputs.map((o) => (
            <div key={o.id} className="relative flex-1 px-1 pt-1 pb-3 text-center">
              {o.label && <span className="block truncate text-[11px] font-medium text-slate-500">{o.label}</span>}
              <Handle
                type="source"
                id={o.id}
                position={Position.Bottom}
                className={cn('!size-3.5 !border-2 !border-surface transition-transform hover:!scale-125', o.id === 'no_reply' || o.id === 'false' || o.id === 'failed' ? '!bg-slate-400' : '!bg-emerald-600')}
              />
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
});

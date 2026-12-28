import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { Modal } from '../../components/crm';
import { Alert, Button, Field, Input, Spinner, errorMessage } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { ProductPicker, useCatalogSettings } from './shared';

/** From a chat: tick products, or send the whole catalog. */
export function SendProducts({ to, onClose, onSent }: { to: string; onClose: () => void; onSent: () => void }) {
  const { workspace, can } = useWorkspace();
  const settings = useCatalogSettings();
  const [skus, setSkus] = useState<string[]>([]);
  const [text, setText] = useState('');
  const send = useMutation({ mutationFn: (list: string[]) => api.post(`/workspaces/${workspace.id}/catalog/send`, { to, text, skus: list }), onSuccess: () => (onSent(), onClose()) });
  return (
    <Modal title="Send products" onClose={onClose}>
      {settings.isPending ? (
        <Spinner />
      ) : !settings.data?.catalog ? (
        <div className="space-y-4 text-sm text-slate-600">
          <p>Connect your catalog once, then you can send products here and customers can order them in WhatsApp.</p>
          {can('catalog:manage') ? <Link to={`/w/${workspace.id}/catalog`}><Button>Open Catalog</Button></Link> : <p>Ask an admin to set it up in Catalog.</p>}
        </div>
      ) : (
        <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), send.mutate(skus))}>
          <ProductPicker value={skus} onChange={setSkus} />
          <Field label="Message (optional)" htmlFor="sp-text"><Input id="sp-text" maxLength={1024} value={text} onChange={(e) => setText(e.target.value)} /></Field>
          {send.error && <Alert>{errorMessage(send.error)}</Alert>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="secondary" loading={send.isPending && !send.variables?.length} onClick={() => send.mutate([])}>Send whole catalog</Button>
            <Button type="submit" disabled={!skus.length} loading={send.isPending && !!send.variables?.length}>{skus.length > 1 ? `Send ${skus.length} products` : 'Send product'}</Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

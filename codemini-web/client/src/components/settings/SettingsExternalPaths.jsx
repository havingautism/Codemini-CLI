import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import * as api from '@/hooks/use-api.js';
import { t } from '../../../i18n/index.js';

export function SettingsExternalPaths({ active, sessionId }) {
  const [data, setData] = useState(null);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const update = useCallback(async (request, clearDraft = false) => {
    setBusy(true);
    setError('');
    try {
      const result = await request();
      if (result?.error) throw new Error(result.message);
      setData(result);
      if (clearDraft) setDraft('');
    } catch (failure) {
      setError(failure.message || t('externalDirectoriesFailed'));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (active) void update(() => api.fetchExternalDirectoryGrants(sessionId));
  }, [active, sessionId, update]);

  return (
    <section className="grid gap-2" aria-busy={busy}>
      <h3 className="text-sm font-medium">{t('externalDirectories')}</h3>
      <p className="text-xs text-(--text-muted)">{t('externalDirectoriesHelp')}</p>
      <form className="flex gap-2" onSubmit={(event) => {
        event.preventDefault();
        if (!busy && draft.trim()) void update(() => api.addExternalDirectoryGrant(sessionId, draft.trim()), true);
      }}>
        <Input aria-label={t('externalDirectoryPath')} placeholder={t('externalDirectoryPath')} value={draft} onChange={(event) => setDraft(event.target.value)} />
        <Button type="submit" variant="outline" disabled={busy || !draft.trim()}>{t('externalDirectoryAdd')}</Button>
      </form>
      {error && <p className="text-xs" role="alert">{error}</p>}
      {data?.paths?.map(({ path }) => (
        <div className="flex items-center justify-between gap-2" key={path}>
          <code className="min-w-0 break-all text-xs">{path}</code>
          <Button type="button" variant="ghost" size="sm" aria-label={`${t('delete')} ${path}`} disabled={busy}
            onClick={() => update(() => api.deleteExternalDirectoryGrant(sessionId, path))}>{t('delete')}</Button>
        </div>
      ))}
      {data?.configured?.map(({ resource }, index) => <code className="break-all text-xs" key={`${index}:${resource}`}>{resource}</code>)}
    </section>
  );
}

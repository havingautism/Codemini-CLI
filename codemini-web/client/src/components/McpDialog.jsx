import { useCallback, useEffect, useState, useRef, useImperativeHandle } from 'react';
import {
  ArrowClockwise,
  CheckCircle,
  Globe,
  PlugsConnected,
  Plus,
  Trash,
  WarningCircle,
} from '@/lib/icons';
import { ResourceLibraryDialog, ResourceLayout, ResourceNav } from '@/components/ResourceLibraryDialog.jsx';
import { ConfirmDialog } from '@/components/ConfirmDialog.jsx';
import { StringListField } from "@/components/settings/StringListField.jsx";
import { SettingsField } from '@/components/settings/SettingsField.jsx';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Empty, EmptyDescription } from '@/components/ui/empty';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';
import * as api from '@/hooks/use-api';
import { buildMcpToolDisplayLabels } from '../../../../src/core/mcp-tool-display.js';
import { setMcpToolDisplayLabels } from '../../../../src/core/tool-display.js';
import { applyMcpEditorPatch } from '@/lib/mcp-editor-state.js';
import { t } from '../../i18n/index.js';

function emptyServer() {
  return {
    id: '',
    name: '',
    enabled: true,
    transport: 'stdio',
    command: '',
    args: [],
    env: {},
    cwd: '',
    url: '',
    headers: {},
    timeoutMs: 30000,
    cachedTools: [],
    instructions: '',
    lastConnectedAt: '',
  };
}

function createEditor(server) {
  const source = server || emptyServer();
  return {
    ...emptyServer(),
    ...source,
    argsText: JSON.stringify(source.args || [], null, 2),
    envText: JSON.stringify(source.env || {}, null, 2),
    headersText: JSON.stringify(source.headers || {}, null, 2),
  };
}

function serializeEditor(editor) {
  if (!editor) return null;
  const parseJson = (text, fallback, label) => {
    try {
      return JSON.parse(String(text || '').trim() || JSON.stringify(fallback));
    } catch {
      throw new Error(t('mcpInvalidJson').replace('{{field}}', label));
    }
  };
  const args = parseJson(editor.argsText, [], t('mcpArguments'));
  const env = parseJson(editor.envText, {}, t('mcpEnvironment'));
  const headers = parseJson(editor.headersText, {}, t('mcpHeaders'));
  if (!Array.isArray(args)) throw new Error(t('mcpArgumentsArray'));
  if (!env || typeof env !== 'object' || Array.isArray(env)) throw new Error(t('mcpEnvironmentObject'));
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) throw new Error(t('mcpHeadersObject'));
  const { argsText, envText, headersText, ...server } = editor;
  return { ...server, args, env, headers, timeoutMs: Number(editor.timeoutMs || 30000) };
}

function serverSubtitle(server) {
  if (server.transport === 'http') return server.url || t('mcpHttp');
  return [server.command, ...(server.args || [])].filter(Boolean).join(' ') || t('mcpStdio');
}

function McpServerEditor({ server, guard, layout, onCancel, onSaved }) {
  const [editor, setEditor] = useState(() => createEditor(server));
  const [baseline] = useState(() => JSON.stringify(editor));
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState(null);
  const originalId = String(server?.id || '');

  const dirty = JSON.stringify(editor) !== baseline;
  const tools = editor.cachedTools || [];

  const update = (patch) => {
    setEditor((current) => applyMcpEditorPatch(current, patch));
    setError('');
    setNotice('');
  };

  useImperativeHandle(guard, () => (proceed) => {
    if (saving || testing) return;
    if (dirty) setPending(() => proceed);
    else proceed();
  });

  const testConnection = async () => {
    setTesting(true);
    setError('');
    setNotice('');
    try {
      const normalized = serializeEditor(editor);
      const result = await api.testMcpServer(normalized);
      const enabledByName = new Map(
        (editor.cachedTools || []).map((tool) => [tool.name, tool.enabled !== false]),
      );
      setEditor((current) => ({
        ...current,
        cachedTools: (result.tools || []).map((tool) => ({
          ...tool,
          enabled: enabledByName.get(tool.name) ?? true,
        })),
        instructions: result.instructions || '',
        lastConnectedAt: result.connectedAt || new Date().toISOString(),
      }));
      setNotice(t('mcpTestSucceeded').replace('{{count}}', String(result.tools?.length || 0)));
    } catch (err) {
      setError(err?.message || t('mcpTestFailed'));
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    setSaving(true);
    setError('');
    try {
      const normalized = serializeEditor(editor);
      const result = await api.saveMcpServer(normalized, originalId);
      onSaved(result?.server || normalized);
    } catch (err) {
      setError(err?.message || t('mcpSaveFailed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <ResourceLayout {...layout} footer={<>
            <Button variant="ghost" className="mr-auto" onClick={onCancel} disabled={saving || testing}>{t('cancel')}</Button>
            <Button variant="outline" onClick={testConnection} disabled={saving || testing}>
              {testing ? t('mcpTesting') : t('mcpTestConnection')}
            </Button>
            <Button onClick={save} disabled={saving || testing || !dirty}>
              {saving ? t('saving') : t('save')}
            </Button>
          </>}>
          <div className="resource-scroll">
            <h3 className="mb-3 text-[15px] font-medium">{originalId ? server.name : t('mcpNewServer')}</h3>
            <div className="grid gap-5">
              {error ? <Alert variant="destructive"><WarningCircle /><AlertDescription>{error}</AlertDescription></Alert> : null}
              {notice ? <Alert><CheckCircle /><AlertDescription>{notice}</AlertDescription></Alert> : null}
              <Alert><AlertDescription>{t('mcpSecurityHint')}</AlertDescription></Alert>

              <div className="flex items-center justify-between gap-4 rounded-xl border border-(--border-default) px-4 py-3">
                <div>
                  <div className="text-[13px] font-medium">{t('enabled')}</div>
                  <p className="text-[11px] text-(--text-muted)">{t('mcpEnableHint')}</p>
                </div>
                <Switch aria-label={t('enabled')} checked={editor.enabled} onCheckedChange={(enabled) => update({ enabled })} disabled={saving || testing} />
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <SettingsField id="mcp-name" label={t('name')}>
                  <Input id="mcp-name" value={editor.name} onChange={(event) => update({ name: event.target.value })} onBlur={() => {
                    if (!editor.id && editor.name) update({ id: editor.name.toLowerCase().replace(/[^a-z0-9_.-]+/g, '-').replace(/^-+|-+$/g, '') });
                  }} />
                </SettingsField>
                <SettingsField id="mcp-id" label={t('mcpServerId')} description={t('mcpServerIdHint')}>
                  <Input id="mcp-id" value={editor.id} className="font-mono" onChange={(event) => update({ id: event.target.value })} />
                </SettingsField>
                <SettingsField id="mcp-transport" label={t('mcpTransport')} className="sm:col-span-2">
                  <Select value={editor.transport} onValueChange={(transport) => update({ transport })}>
                    <SelectTrigger id="mcp-transport"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="stdio">{t('mcpStdio')} · {t('mcpStdioHint')}</SelectItem>
                      <SelectItem value="http">{t('mcpHttp')} · {t('mcpHttpHint')}</SelectItem>
                    </SelectContent>
                  </Select>
                </SettingsField>
              </div>

              {editor.transport === 'stdio' ? (
                <div className="grid gap-4 rounded-xl border border-(--border-default) bg-(--bg-subtle)/40 p-4">
                  <SettingsField id="mcp-command" label={t('mcpCommand')} description={t('mcpCommandHint')}>
                    <Input id="mcp-command" value={editor.command} className="font-mono" placeholder="npx" onChange={(event) => update({ command: event.target.value })} />
                  </SettingsField>
                  <SettingsField id="mcp-args" label={t('mcpArguments')} description={t('mcpJsonArrayHint')}>
                    <StringListField id="mcp-args" label={t('mcpArguments')} value={editor.argsText} disabled={saving || testing} onChange={argsText => update({ argsText })} />
                  </SettingsField>
                  <SettingsField id="mcp-cwd" label={t('mcpWorkingDirectory')}>
                    <Input id="mcp-cwd" value={editor.cwd} className="font-mono" onChange={(event) => update({ cwd: event.target.value })} />
                  </SettingsField>
                  <SettingsField id="mcp-env" label={t('mcpEnvironment')} description={t('mcpEnvHint')}>
                    <Textarea id="mcp-env" value={editor.envText} className="min-h-24 font-mono text-[12px]" onChange={(event) => update({ envText: event.target.value })} />
                  </SettingsField>
                </div>
              ) : (
                <div className="grid gap-4 rounded-xl border border-(--border-default) bg-(--bg-subtle)/40 p-4">
                  <SettingsField id="mcp-url" label={t('mcpUrl')} description={t('mcpUrlHint')}>
                    <Input id="mcp-url" value={editor.url} className="font-mono" placeholder="https://example.com/mcp" onChange={(event) => update({ url: event.target.value })} />
                  </SettingsField>
                  <SettingsField id="mcp-headers" label={t('mcpHeaders')} description={t('mcpHeadersHint')}>
                    <Textarea id="mcp-headers" value={editor.headersText} className="min-h-24 font-mono text-[12px]" onChange={(event) => update({ headersText: event.target.value })} />
                  </SettingsField>
                </div>
              )}

              <SettingsField id="mcp-timeout" label={t('mcpTimeout')} description={t('mcpTimeoutHint')}>
                <Input id="mcp-timeout" type="number" min="1000" step="1000" value={editor.timeoutMs} onChange={(event) => update({ timeoutMs: event.target.value })} />
              </SettingsField>

              <div className="rounded-xl border border-(--border-default) p-4">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <div>
                    <div className="text-[13px] font-medium">{t('mcpDiscoveredTools')}</div>
                    <p className="text-[11px] text-(--text-muted)">{t('mcpDiscoveredToolsHint')}</p>
                  </div>
                  <Badge variant="secondary">{tools.length}</Badge>
                </div>
                {tools.length ? (
                  <div className="grid gap-2 sm:grid-cols-2">
                    {tools.map((tool, index) => (
                      <div key={tool.name} className="flex items-start gap-3 rounded-lg bg-(--bg-subtle) px-3 py-2.5">
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-mono text-[12px] font-medium">{tool.name}</div>
                          <p className="mt-0.5 line-clamp-2 text-[11px] leading-4 text-(--text-muted)">{tool.description || t('mcpNoDescription')}</p>
                        </div>
                        <Switch
                          checked={tool.enabled !== false}
                          aria-label={tool.name}
                          onCheckedChange={(enabled) => update({
                            cachedTools: tools.map((item, toolIndex) => toolIndex === index ? { ...item, enabled } : item),
                          })}
                        />
                      </div>
                    ))}
                  </div>
                ) : <p className="text-[12px] text-(--text-muted)">{t('mcpTestToDiscover')}</p>}
              </div>
            </div>
          </div>

      </ResourceLayout>
      <ConfirmDialog
        open={!!pending}
        title={t('mcpDiscardChanges')}
        description={t('mcpDiscardChangesHint')}
        confirmLabel={t('discard')}
        cancelLabel={t('keepEditing')}
        confirmVariant="destructive"
        onOpenChange={open => { if (!open) setPending(null); }}
        onConfirm={() => { setPending(null); pending?.(); }}
      />
    </>
  );
}

function McpToolSyncDialog({ preview, selectedNames, applying, onSelectedNamesChange, onOpenChange, onApply }) {
  const tools = preview?.tools || [];
  const existingNames = new Set((preview?.server?.cachedTools || []).map((tool) => tool.name));

  const toggle = (toolName, selected) => {
    const next = new Set(selectedNames);
    if (selected) next.add(toolName);
    else next.delete(toolName);
    onSelectedNamesChange(next);
  };

  return (
    <Dialog open={!!preview} onOpenChange={(open) => !applying && onOpenChange(open)}>
      <DialogContent className="flex max-h-[82vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-[640px]">
          <DialogHeader className="border-b border-(--border-default) px-6">
          <DialogTitle>{t('mcpUpdateTools')}</DialogTitle>
          <DialogDescription>
            {t('mcpUpdateToolsHint').replace('{{name}}', preview?.server?.name || '')}
          </DialogDescription>
        </DialogHeader>
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-(--border-default) px-5 py-3 sm:px-6">
          <span className="text-[12px] text-(--text-muted)">
            {t('mcpSelectedToolCount').replace('{{selected}}', String(selectedNames.size)).replace('{{count}}', String(tools.length))}
          </span>
          <div className="flex gap-2">
            <Button variant="ghost" size="sm" onClick={() => onSelectedNamesChange(new Set(tools.map((tool) => tool.name)))}>{t('mcpSelectAll')}</Button>
            <Button variant="ghost" size="sm" onClick={() => onSelectedNamesChange(new Set())}>{t('mcpSelectNone')}</Button>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 sm:px-6">
          {tools.length ? (
            <div className="grid gap-2">
              {tools.map((tool) => {
                const existing = existingNames.has(tool.name);
                return (
                  <div key={tool.name} className="flex items-start gap-3 rounded-xl border border-(--border-default) px-3 py-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-mono text-[12px] font-medium">{tool.name}</span>
                        <Badge variant={existing ? 'outline' : 'secondary'} className="h-4 px-1.5 text-[10px]">
                          {existing ? t('mcpExistingTool') : t('mcpNewTool')}
                        </Badge>
                      </div>
                      <p className="mt-1 text-[11px] leading-4 text-(--text-muted)">{tool.description || t('mcpNoDescription')}</p>
                    </div>
                    <Switch checked={selectedNames.has(tool.name)} aria-label={tool.name} onCheckedChange={(selected) => toggle(tool.name, selected)} />
                  </div>
                );
              })}
            </div>
          ) : <Empty className="py-12"><EmptyDescription>{t('mcpNoRemoteTools')}</EmptyDescription></Empty>}
        </div>
        <DialogFooter className="shrink-0 border-t border-(--border-default) px-5 py-4 sm:px-6">
          <Button disabled={applying || selectedNames.size === 0} onClick={onApply}>
            {applying ? t('saving') : t('mcpApplySelectedUpdates')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function McpPanel({ guard }) {
  const [query, setQuery] = useState("");
  const [servers, setServers] = useState([]);
  const [selectedServerId, setSelectedServerId] = useState('');
  const [editorServer, setEditorServer] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pendingDelete, setPendingDelete] = useState(null);
  const [syncPreview, setSyncPreview] = useState(null);
  const [selectedSyncTools, setSelectedSyncTools] = useState(() => new Set());
  const [syncingServerId, setSyncingServerId] = useState('');
  const [applyingSync, setApplyingSync] = useState(false);

  const load = useCallback(async (preferredId = '') => {
    setLoading(true);
    setError('');
    try {
      const result = await api.fetchMcpServers();
      const next = Array.isArray(result?.servers) ? result.servers : [];
      setMcpToolDisplayLabels(buildMcpToolDisplayLabels(next));
      setServers(next);
      setSelectedServerId((current) => {
        if (preferredId && next.some((server) => server.id === preferredId)) return preferredId;
        if (next.some((server) => server.id === current)) return current;
        return next[0]?.id || '';
      });
    } catch (err) {
      setError(err?.message || t('mcpLoadFailed'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const remove = async () => {
    if (!pendingDelete) return;
    setSaving(true);
    setError('');
    try {
      await api.deleteMcpServer(pendingDelete.id);
      setPendingDelete(null);
      await load();
    } catch (err) {
      setError(err?.message || t('mcpDeleteFailed'));
    } finally {
      setSaving(false);
    }
  };

  const handleSaved = async (server) => {
    setEditorServer(null);
    await load(server.id);
    setNotice(t('mcpSaved'));
  };

  const saveServerPatch = async (server, patch) => {
    setSaving(true);
    const previous = servers;
    const updated = { ...server, ...patch };
    setServers((current) => current.map((item) => item.id === server.id ? updated : item));
    setError('');
    setNotice('');
    try {
      await api.saveMcpServer(updated, server.id);
    } catch (err) {
      setServers(previous);
      setError(err?.message || t('mcpSaveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const toggleTool = (server, toolName, enabled) => {
    saveServerPatch(server, {
      cachedTools: (server.cachedTools || []).map((tool) =>
        tool.name === toolName ? { ...tool, enabled } : tool,
      ),
    });
  };

  const testSavedConnection = async () => {
    setSaving(true);
    setNotice('');
    setError('');
    try {
      const result = await api.testMcpServer(selectedServer);
      setNotice(t('mcpSavedTestResult').replace('{{count}}', String(result.tools?.length || 0)));
    } catch (err) {
      setError(err?.message || t('mcpTestFailed'));
    } finally {
      setSaving(false);
    }
  };

  const previewToolUpdate = async (server) => {
    setSyncingServerId(server.id);
    setError('');
    setNotice('');
    try {
      const result = await api.testMcpServer(server);
      const tools = Array.isArray(result?.tools) ? result.tools : [];
      const existingNames = new Set((server.cachedTools || []).map((tool) => tool.name));
      setSelectedSyncTools(new Set(tools.filter((tool) => existingNames.has(tool.name)).map((tool) => tool.name)));
      setSyncPreview({ server, tools });
    } catch (err) {
      setError(err?.message || t('mcpTestFailed'));
    } finally {
      setSyncingServerId('');
    }
  };

  const applyToolUpdate = async () => {
    if (!syncPreview) return;
    setApplyingSync(true);
    const { server, tools } = syncPreview;
    const fetchedByName = new Map(tools.map((tool) => [tool.name, tool]));
    const existingNames = new Set((server.cachedTools || []).map((tool) => tool.name));
    const nextTools = (server.cachedTools || []).map((tool) => {
      if (!selectedSyncTools.has(tool.name)) return tool;
      return { ...fetchedByName.get(tool.name), enabled: tool.enabled !== false };
    });
    for (const toolName of selectedSyncTools) {
      if (!existingNames.has(toolName) && fetchedByName.has(toolName)) {
        nextTools.push({ ...fetchedByName.get(toolName), enabled: true });
      }
    }
    try {
      await api.saveMcpServer({
        ...server,
        cachedTools: nextTools,
        lastConnectedAt: new Date().toISOString(),
      }, server.id);
      setSyncPreview(null);
      await load(server.id);
      setNotice(t('mcpToolsUpdated').replace('{{count}}', String(selectedSyncTools.size)));
    } catch (err) {
      setError(err?.message || t('mcpSaveFailed'));
    } finally {
      setApplyingSync(false);
    }
  };

  const selectedServer = servers.find((server) => server.id === selectedServerId) || null;
  const selectedTools = selectedServer?.cachedTools || [];
  const selectedEnabledTools = selectedTools.filter((tool) => tool.enabled !== false).length;

  const navigate = action => guard.current ? guard.current(action) : action();
  const showTools = () => navigate(() => setEditorServer(null));
  const busy = loading || saving || !!syncingServerId;
  const layout = {
    tabs: [
      { id: 'tools', label: t('resourceTools') },
      { id: 'connection', label: t('resourceConnection'), disabled: !selectedServer && !editorServer },
    ],
    value: editorServer ? 'connection' : 'tools',
    onChange: tab => {
      if (tab === 'tools') showTools();
      else if (!editorServer && !busy) setEditorServer(selectedServer);
    },
    sidebar: servers.length > 0 && (
      <ResourceNav value={editorServer ? editorServer.id : selectedServerId}
        options={servers.map(server => ({
          id: server.id, label: server.name, title: serverSubtitle(server),
          icon: server.transport === 'http' ? Globe : PlugsConnected, disabled: busy,
        }))}
        onChange={id => {
          if (id === (editorServer ? editorServer.id : selectedServerId)) return;
          navigate(() => {
            setSelectedServerId(id);
            setQuery('');
            setNotice('');
            setError('');
            if (editorServer) setEditorServer(servers.find(server => server.id === id));
          });
        }} />
    ),
  };

  if (editorServer) return (
    <McpServerEditor key={editorServer.id} server={editorServer} guard={guard} layout={layout}
      onCancel={showTools} onSaved={handleSaved} />
  );

  const matches = selectedTools.filter(tool =>
    [tool.name, tool.description].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <>
      <ResourceLayout {...layout} query={query} onQueryChange={selectedServer ? setQuery : undefined}
        placeholder={t('searchMcpTools')}
        footer={<>
          {selectedServer && <Button variant="ghost" className="mr-auto" onClick={() => setEditorServer(emptyServer())} disabled={busy}>
            <Plus />{t('mcpAddServer')}
          </Button>}
          <Button variant="ghost" size="icon-sm" onClick={() => load()} disabled={busy} aria-label={t('refresh')} title={t('refresh')}>
            <ArrowClockwise className={cn(loading && 'animate-spin')} />
          </Button>
          {selectedServer && <Button variant="outline" onClick={testSavedConnection} disabled={busy}>{t('mcpTestConnection')}</Button>}
        </>}>
        <div className="resource-scroll" key={selectedServerId}>
          {error && <Alert variant="destructive"><WarningCircle /><AlertDescription>{error}</AlertDescription></Alert>}
          {notice && <Alert><CheckCircle /><AlertDescription>{notice}</AlertDescription></Alert>}
          {!selectedServer ? (
            <Empty className="h-full">
              <PlugsConnected size={28} className="text-(--text-muted)" />
              <EmptyDescription>{loading ? t('loading') : t('mcpNoServers')}</EmptyDescription>
              {!loading && <Button onClick={() => setEditorServer(emptyServer())}><Plus />{t('mcpAddServer')}</Button>}
            </Empty>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="min-w-0 truncate text-[17px] font-semibold">{selectedServer.name}</h3>
                <Badge className="hidden sm:inline-flex" variant="outline">{selectedServer.transport === 'http' ? t('mcpHttp') : t('mcpStdio')}</Badge>
                <Switch checked={selectedServer.enabled} aria-label={selectedServer.name} onCheckedChange={enabled => saveServerPatch(selectedServer, { enabled })} disabled={busy} />
                <Button className="ml-auto" size="sm" variant="outline" onClick={() => previewToolUpdate(selectedServer)} disabled={busy}>
                  <ArrowClockwise className={cn(syncingServerId && 'animate-spin')} />{t('mcpUpdateTools')}
                </Button>
                <Button variant="ghost" size="icon-sm" aria-label={t('delete')} title={t('delete')} onClick={() => setPendingDelete(selectedServer)} disabled={busy}><Trash /></Button>
              </div>
              <p className="my-2 resource-caption text-(--text-muted)" title={serverSubtitle(selectedServer)}>
                {!selectedServer.enabled && t('disabled') + ' · '}{t('mcpEnabledToolCount').replace('{{enabled}}', String(selectedEnabledTools)).replace('{{count}}', String(selectedTools.length))}
              </p>
              {matches.length ? matches.map(tool => (
                <div className="resource-row" key={tool.name}>
                  <div className="min-w-0 flex-1">
                    <div className="resource-name">{tool.name}</div>
                    <p className="resource-description line-clamp-2" title={tool.description}>{tool.description || t('mcpNoDescription')}</p>
                  </div>
                  <Switch checked={tool.enabled !== false} aria-label={tool.name} onCheckedChange={enabled => toggleTool(selectedServer, tool.name, enabled)} disabled={!selectedServer.enabled || busy} />
                </div>
              )) : <Empty><EmptyDescription>{selectedTools.length ? t('noMatches') : t('mcpTestToDiscover')}</EmptyDescription></Empty>}
            </>
          )}
        </div>
      </ResourceLayout>
      <McpToolSyncDialog
        preview={syncPreview}
        selectedNames={selectedSyncTools}
        applying={applyingSync}
        onSelectedNamesChange={setSelectedSyncTools}
        onOpenChange={(open) => { if (!open) setSyncPreview(null); }}
        onApply={applyToolUpdate}
      />
      <ConfirmDialog
        open={!!pendingDelete}
        title={t('mcpDeleteServer')}
        description={t('mcpDeleteServerHint').replace('{{name}}', pendingDelete?.name || '')}
        confirmLabel={t('delete')}
        confirmVariant="destructive"
        loading={saving}
        onOpenChange={(open) => !open && setPendingDelete(null)}
        onConfirm={remove}
      />
    </>
  );
}

export function McpDialog({ open, onOpenChange }) {
  const guard = useRef(null);
  return (
    <ResourceLibraryDialog
      open={open}
      onOpenChange={next => {
        if (!next && guard.current) guard.current(() => onOpenChange(false));
        else onOpenChange(next);
      }}
      title={t('mcp')}
      description={t('mcpDialogHint')}
    >
      <McpPanel guard={guard} />
    </ResourceLibraryDialog>
  );
}

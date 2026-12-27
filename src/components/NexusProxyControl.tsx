import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, ChevronDown, Network, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import './nexus-proxy.css';

interface ProxyState {
  settings?: NexusModelProxy;
  busy: boolean;
  toggle: () => void;
  edit: () => void;
}

const ProxyContext = createContext<ProxyState | null>(null);

export function useNexusProxy() {
  return useContext(ProxyContext)!;
}

function message(reason: unknown) {
  return String(reason instanceof Error ? reason.message : reason).replace(/^Error invoking remote method .*?Error: /, '');
}

// The composer stays mounted behind Settings. Both controls share the same
// confirmed value, including when an attempted change fails.
export function NexusProxyProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<NexusModelProxy>();
  const [busy, setBusy] = useState(true);
  const [draft, setDraft] = useState<NexusModelProxy>();
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    window.ccNexusDesktop?.getNexusModelProxy()
      .then(value => { if (active) setSettings(value); })
      .catch(reason => { if (active) setError(message(reason)); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, []);

  async function save(next: NexusModelProxy) {
    if (busy) return;
    setBusy(true);
    try {
      setSettings(await window.ccNexusDesktop!.saveNexusModelProxy(next));
      setError('');
      setDraft(undefined);
    } catch (reason) {
      setError(message(reason));
      setDraft(next);
    } finally {
      setBusy(false);
    }
  }

  function toggle() {
    if (settings?.address) void save({ ...settings, enabled: !settings.enabled });
    else setDraft({ enabled: true, address: '' });
  }

  return (
    <ProxyContext.Provider value={{ settings, busy, toggle,
      edit: () => setDraft(settings || { enabled: false, address: '' }) }}>
      {children}
      {draft && <ProxyDialog draft={draft} onChange={setDraft} onSave={() => void save(draft)}
        busy={busy} error={error} onClose={() => { setDraft(undefined); if (settings) setError(''); }} />}
    </ProxyContext.Provider>
  );
}

function ProxyDialog({ draft, onChange, busy, error, onSave, onClose }: {
  draft: NexusModelProxy;
  onChange: (value: NexusModelProxy) => void;
  busy: boolean;
  error: string;
  onSave: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const { t } = useTranslation();
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector('input')?.select();
    return () => dialog.close();
  }, []);

  return (
    <dialog className="nexus-dialog nexus-proxy-dialog" ref={ref} aria-labelledby="proxy-heading"
      onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
      <form onSubmit={event => { event.preventDefault(); onSave(); }}>
        <header>
          <Network size={19} /><h3 id="proxy-heading">{t('proxy.title')}</h3>
          <button type="button" aria-label={t('proxy.close')} onClick={onClose} disabled={busy}><X size={17} /></button>
        </header>
        <label>{t('proxy.address')}
          <input type="text" name="proxy-address" autoComplete="off" spellCheck={false} maxLength={320}
            placeholder={t('proxy.placeholder')} value={draft.address} disabled={busy} required={draft.enabled}
            onChange={event => onChange({ ...draft, address: event.target.value })} />
        </label>
        <p>{t('proxy.help')}</p>
        <label className="nexus-forget">
          <input type="checkbox" checked={draft.enabled} disabled={busy}
            onChange={event => onChange({ ...draft, enabled: event.target.checked })} />
          {t('proxy.enable')}
        </label>
        {error && <p role="alert">{error}</p>}
        <footer>
          <button type="button" disabled={busy} onClick={onClose}>{t('proxy.cancel')}</button>
          <button type="submit" disabled={busy}>{t(busy ? 'proxy.saving' : draft.enabled ? 'proxy.apply' : 'proxy.save')}</button>
        </footer>
      </form>
    </dialog>
  );
}

export default function NexusProxyControl({ inSettings = false }: { inSettings?: boolean }) {
  const { t } = useTranslation();
  const { settings, busy, toggle, edit } = useNexusProxy();
  const enabled = !!settings?.enabled;
  const failed = !busy && !settings;
  const title = failed ? t('proxy.unavailable') : enabled ? settings!.address : t('proxy.direct');
  return (
    <div className={'nexus-proxy' + (inSettings ? ' setting-group' : '')} data-enabled={enabled} aria-busy={busy}>
      {inSettings && <div className="nexus-proxy-detail">
        <strong>{t('proxy.title')}</strong>
        <p className="setting-help">{settings?.address || title}</p>
      </div>}
      <button type="button" className="nexus-proxy-toggle" role="switch" aria-checked={enabled}
        aria-label={t('proxy.title')} title={title} disabled={busy} onClick={failed ? edit : toggle}>
        {failed ? <AlertTriangle size={14} /> : <span className="nexus-proxy-track" />}
        {!inSettings && t('proxy.short')}
      </button>
      <button type="button" className="nexus-proxy-edit" aria-haspopup="dialog" aria-label={t('proxy.edit')}
        title={t('proxy.edit')} disabled={busy} onClick={edit}>
        {inSettings ? t('proxy.edit') : <ChevronDown size={13} />}
      </button>
    </div>
  );
}

import { useEffect, useState } from 'react';
import { BookOpen, BrainCircuit, FolderOpen, Workflow } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import './nexus-features.css';

type Feature = keyof NexusFeatureValues;

export default function NexusFeaturesSection() {
  const { t } = useTranslation();
  const [project, setProject] = useState<NexusFeatureSnapshot>();
  const [reload, setReload] = useState(0);
  const [status, setStatus] = useState<'loading' | 'saving' | 'saved' | ''>('loading');
  const [error, setError] = useState('');

  useEffect(() => {
    let disposed = false;
    setStatus('loading');
    setError('');
    window.ccNexusDesktop!.getNexusFeatures()
      .then(value => { if (!disposed) setProject(value); })
      .catch(reason => { if (!disposed) setError(String(reason.message || reason)); })
      .finally(() => { if (!disposed) setStatus(''); });
    return () => { disposed = true; };
  }, [reload]);

  const busy = status === 'loading' || status === 'saving';
  const values = project?.values;
  const save = async (changes?: Partial<NexusFeatureValues>) => {
    if (!project || busy) return;
    if (!changes && !window.confirm(t('settings.nexus.confirm'))) return;
    setStatus('saving');
    setError('');
    try {
      const updated = await window.ccNexusDesktop!.saveNexusFeatures({
        workspaceId: project.workspaceId, changes, reset: !changes,
      });
      setProject(updated);
      setStatus('saved');
    } catch (reason) {
      setStatus('');
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const change = (key: Feature, enabled: boolean) => {
    if (!values) return;
    const changes: Partial<NexusFeatureValues> = { [key]: enabled };
    if (key === 'evolution' && enabled && !values.learnSuccess && !values.learnFailure) {
      changes.learnSuccess = changes.learnFailure = true;
    }
    if ((!enabled && key === 'learnSuccess' && !values.learnFailure) ||
        (!enabled && key === 'learnFailure' && !values.learnSuccess)) changes.evolution = false;
    if (key === 'recallMemory' && !enabled) changes.trackUsage = false;
    void save(changes);
  };

  const row = (key: Feature, unavailable = false) => {
    const label = t('settings.nexus.' + key + '.0');
    const id = 'nexus-feature-' + key;
    return (
      <label className="nexus-feature-row" aria-disabled={unavailable}>
        <span>{label}<small id={id + '-description'}>{t('settings.nexus.' + key + '.1')}</small></span>
        <span className="toggle-switch">
          <input id={id} type="checkbox" role="switch" aria-label={label} aria-describedby={id + '-description'}
            checked={!unavailable && !!values?.[key]} disabled={busy || unavailable || !!project?.warning}
            onChange={event => change(key, event.target.checked)} />
          <span className="toggle-slider" />
        </span>
      </label>
    );
  };

  return (
    <div className="settings-section-content nexus-features" aria-busy={busy}>
      <div className="nexus-features-heading">
        <h3>{t('settings.sections.nexus')}</h3>
        <span role="status">{status && t('settings.nexus.' + status)}</span>
        {values && <button type="button" onClick={() => void save()}
          disabled={busy || (!project.warning && !Object.values(values).some(Boolean))}>
          {t(project.warning ? 'settings.nexus.reset' : 'settings.nexus.disable')}
        </button>}
      </div>
      {project && <div className="nexus-features-scope">
        <FolderOpen size={15} /><strong>{project.projectName}</strong>{t('settings.nexus.scope')}
      </div>}
      {(error || project?.warning) && <div role="alert">
        {error || project?.warning}
        <button type="button" disabled={busy} onClick={() => setReload(value => value + 1)}>
          {t('settings.nexus.retry')}
        </button>
      </div>}
      {values && <>
        <section>
          <h4><Workflow size={16} />{t('settings.nexus.execution')}</h4>
          {row('autoPlan')}
          {row('autoDelegate')}
          {row('retryBusy')}
        </section>
        <section>
          <h4><BookOpen size={16} />{t('settings.nexus.context')}</h4>
          {row('autoSummary')}
          {row('recallMemory')}
          {row('trackUsage', !values.recallMemory)}
          {row('rememberOpenWork')}
        </section>
        <section>
          <h4><BrainCircuit size={16} />{t('settings.nexus.learning')}</h4>
          {row('evolution')}
          {values.evolution && <div className="nexus-learning-options">
            {row('learnSuccess')}
            {row('learnFailure')}
          </div>}
        </section>
      </>}
    </div>
  );
}

import { useEffect, useRef, useState } from 'react';
import { GitCompareArrows, RefreshCw, Undo2, X } from 'lucide-react';
import './nexus.css';

type Changes = Awaited<ReturnType<CcNexusDesktopApi['getNexusChanges']>>;
interface Props {
  pending: string[];
  onClose: () => void;
  onUndo: (file: string) => void;
}

function errorText(error: unknown) {
  return String(error instanceof Error ? error.message : error).replace(/^Error invoking remote method .*?Error: /, '');
}

function lineClass(line: string) {
  if (line.startsWith('@@')) return 'hunk';
  if (line.startsWith('+') && !line.startsWith('+++ b/')) return 'added';
  if (line.startsWith('-') && !line.startsWith('--- a/')) return 'removed';
  return '';
}

export default function NexusChangesDialog({ pending, onClose, onUndo }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [changes, setChanges] = useState<Changes>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [staged, setStaged] = useState(false);
  const [selected, setSelected] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [preview, setPreview] = useState<{ text?: string; error?: string }>();
  const files = changes?.files ?? [];
  const unstaged = files.filter(file => file.worktree !== ' ');
  const indexed = files.filter(file => file.index !== ' ');
  const visible = staged ? indexed : unstaged;
  const filePath = visible.find(file => file.path === selected)?.path ?? visible[0]?.path;

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  useEffect(() => {
    let disposed = false;
    window.ccNexusDesktop!.getNexusChanges().then(data => {
      if (disposed) return;
      if (!data.files.some(file => file.worktree !== ' ')) setStaged(true);
      if (!data.files.some(file => file.index !== ' ')) setStaged(false);
      setChanges(data);
    }).catch(reason => { if (!disposed) setError(errorText(reason)); });
    return () => { disposed = true; };
  }, [revision]);

  useEffect(() => {
    if (!filePath || !changes) return;
    let disposed = false;
    window.ccNexusDesktop!.getNexusDiff({ workspaceId: changes.workspaceId, filePath, staged })
      .then(text => { if (!disposed) setPreview({ text }); })
      .catch(reason => { if (!disposed) setPreview({ error: errorText(reason) }); });
    return () => { disposed = true; };
  }, [changes, filePath, staged]);

  function select(file: string, index: boolean) {
    if ((!file || file === filePath) && index === staged) return;
    setConfirm(false);
    setPreview(undefined);
    setSelected(file);
    setStaged(index);
  }

  function refresh() {
    setError('');
    setConfirm(false);
    setPreview(undefined);
    setChanges(undefined);
    setRevision(value => value + 1);
  }

  return (
    <dialog className="nexus-dialog nexus-changes" ref={dialog} aria-labelledby="changes-heading"
      onCancel={event => { event.preventDefault(); onClose(); }}>
      <header>
        <GitCompareArrows size={19} />
        <h3 id="changes-heading">Git 变更{changes && ' · ' + changes.projectName}</h3>
        <button type="button" onClick={refresh} aria-label="刷新变更" disabled={!changes && !error}><RefreshCw size={16} /></button>
        <button type="button" onClick={onClose} aria-label="关闭"><X size={17} /></button>
      </header>
      {error ? <p role="alert">{error}</p> : !changes ? <p role="status">读取仓库中…</p>
        : !files.length ? <p>没有可见的 Git 变更</p> : <>
          <div className="nexus-git-tabs">
            <button type="button" aria-pressed={!staged} onClick={() => select('', false)} disabled={!unstaged.length}>未暂存 · {unstaged.length}</button>
            <button type="button" aria-pressed={staged} onClick={() => select('', true)} disabled={!indexed.length}>已暂存 · {indexed.length}</button>
            {changes.truncated && <span>仅显示前 500 个文件</span>}
          </div>
          <div className="nexus-git-browser">
            <nav aria-label="变更文件">
              {visible.map(file => {
                const code = staged ? file.index : file.worktree;
                return <button type="button" key={file.path} aria-pressed={filePath === file.path}
                  title={file.path} onClick={() => select(file.path, staged)}>
                  <b data-code={code}>{code}</b><span dir="auto">{file.path}</span>
                </button>;
              })}
            </nav>
            <section key={String(filePath) + String(staged)} aria-label="文件差异">
              {preview?.error ? <p role="alert">{preview.error}</p> : !preview ? <p role="status">加载差异中…</p>
                : <pre>{preview.text?.split('\n').map((line, index) =>
                  <span key={index} className={lineClass(line)}>{line}{'\n'}</span>)}</pre>}
            </section>
          </div>
          {filePath && !staged && pending.includes(filePath) && preview?.text && <footer>
            {confirm && <button type="button" onClick={() => setConfirm(false)}>取消</button>}
            <button type="button" className="nexus-revert" onClick={() => {
              if (!confirm) return setConfirm(true);
              onUndo(filePath);
              onClose();
            }}><Undo2 size={14} />{confirm ? '确认撤销此文件的会话修改' : '撤销本会话对该文件的修改'}</button>
          </footer>}
        </>}
    </dialog>
  );
}

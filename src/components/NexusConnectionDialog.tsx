import { useEffect, useRef, useState } from 'react';
import { Bot, X } from 'lucide-react';
import './nexus.css';

interface Props {
  connection: NexusConnection | null;
  onSave: (connection: NexusConnection) => void;
  onClose: () => void;
}

const models = ['sensenova-6.9-flash', 'deepseek-flash', 'glm-5.3', 'sensenova-6.8-flash-lite', 'sensenova-6.8-flash', 'kimi-k3'];
const roles = [['explorer', '探索'], ['reviewer', '审查'], ['developer', '开发'], ['tester', '测试']] as const;

export default function NexusConnectionDialog({ connection, onSave, onClose }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [model, setModel] = useState(connection?.model || models[0]);
  const [roleModels, setRoleModels] = useState(connection?.roleModels || {});
  const [key, setKey] = useState('');
  const [forget, setForget] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const result = await window.ccNexusDesktop!.saveNexusConnection({
        model: model.trim(), apiKey: key.trim() || undefined, clearKey: forget,
        roleModels: Object.fromEntries(roles.flatMap(([role]) => {
          const id = roleModels[role]?.trim();
          return id ? [[role, id]] : [];
        })),
      });
      onSave(result);
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
      setSaving(false);
    }
  }

  return (
    <dialog className="nexus-dialog" ref={ref} aria-labelledby="nexus-heading"
      onCancel={event => { event.preventDefault(); if (!saving) onClose(); }}>
      <form onSubmit={save}>
        <header>
          <Bot size={20} /><h3 id="nexus-heading">Nexus 模型连接</h3>
          <button type="button" aria-label="关闭" onClick={onClose} disabled={saving}><X size={17} /></button>
        </header>
          <label>SenseNova 主模型
            <input list="nexus-models" required maxLength={100} value={model} onChange={e => setModel(e.target.value)} />
            <datalist id="nexus-models">{models.map(id => <option key={id} value={id} />)}</datalist>
          </label>
          <details className="nexus-role-models" open={Boolean(connection?.roleModels)}>
            <summary>子代理模型</summary>
            {roles.map(([role, label]) => (
              <label key={role}>{label}
                <input list="nexus-models" name={role} spellCheck={false} maxLength={100}
                  value={roleModels[role] || ''} placeholder="跟随主模型"
                  onChange={e => setRoleModels({ ...roleModels, [role]: e.target.value })} />
              </label>
            ))}
          </details>
          <label>API Key
            <input type="password" autoComplete="off" spellCheck={false} maxLength={512} disabled={forget}
              required={!connection?.configured} placeholder={connection?.configured ? '已加密保存，留空保持不变' : '输入 SenseNova API Key'}
              value={key} onChange={e => setKey(e.target.value)} />
          </label>
          {connection?.configured && <label className="nexus-forget">
            <input type="checkbox" checked={forget} onChange={e => setForget(e.target.checked)} />移除已保存的密钥
          </label>}
          <p>对话、附件和工具结果将发送至 token.sensenova.cn。密钥由系统加密后保存在本机。</p>
        {error && <p role="alert">{error}</p>}
        <footer>
          <button type="button" onClick={onClose} disabled={saving}>取消</button>
          <button type="submit" disabled={saving}>{saving ? '保存中…' : '保存'}</button>
        </footer>
      </form>
    </dialog>
  );
}

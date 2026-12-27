import { Check, Clock, Shield, X } from 'lucide-react';
import type { PermissionRequest } from '../types';

interface Props {
  permission: PermissionRequest;
  onAllow: () => void;
  onDeny: () => void;
  onAlwaysAllow?: () => void;
}

export default function PermissionDialog({ permission, onAllow, onDeny, onAlwaysAllow }: Props) {
  const command = !onAlwaysAllow && permission.tool_name === 'shell_command' ? String(permission.input.command) : '';
  const readFiles = Array.isArray(permission.input.read_files) ? permission.input.read_files : [];
  const inputStr = Object.keys(permission.input).length > 0
    ? JSON.stringify(permission.input, null, 2)
    : '无参数';

  return (
    <div className="permission-overlay" onClick={onDeny}>
      <div className="permission-dialog" onClick={e => e.stopPropagation()}>
        <div className="permission-header">
          <Shield size={20} className="permission-icon" />
          <h3>{permission.title && <>{permission.title} · </>}{command ? '允许运行此命令？' : '权限请求'}</h3>
        </div>
        <div className="permission-body">
          {command ? <div className="permission-command">
            <div className="permission-input">
              <pre>{command}</pre>
              {readFiles.length > 0 && <><p>额外只读文件</p><pre>{readFiles.join('\n')}</pre></>}
            </div>
            <p>仅本次 · 超时 {Number(permission.input.timeout_ms ?? 45000) / 1000} 秒</p>
            <p>Node 限制文件读取、禁止写入和启动子进程。网络仍可用，请只运行可信代码。输出会发给模型。</p>
          </div> : <>
            <p className="permission-tool">工具：<strong>{permission.tool_name}</strong></p>
            <div className="permission-input"><pre>{inputStr}</pre></div>
          </>}
        </div>
        <div className="permission-actions">
          <button className="perm-btn deny-btn" onClick={onDeny}>
            <X size={14} /> 拒绝
          </button>
          <button className="perm-btn allow-btn" onClick={onAllow}>
            <Check size={14} /> 允许
          </button>
          {onAlwaysAllow && <button className="perm-btn always-btn" onClick={onAlwaysAllow}>
            <Clock size={14} /> 始终允许
          </button>}
        </div>
      </div>
    </div>
  );
}

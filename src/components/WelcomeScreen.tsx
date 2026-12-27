import { Blocks, GitPullRequestArrow, Globe2, ListChecks } from 'lucide-react';

interface Props {
  onSuggestion: (text: string) => void;
  onResearch?: () => void;
}

const suggestions = [
  { icon: Blocks, label: '了解项目', text: '梳理这个项目的架构与关键调用链' },
  { icon: GitPullRequestArrow, label: '审查改动', text: '检查当前改动并给出下一步建议' },
  { icon: Globe2, label: '网页研究', text: '打开网页研究，检索并筛选可信来源', research: true },
  { icon: ListChecks, label: '拆解需求', text: '帮我把需求拆成可执行的计划' },
];

export function WelcomeBrand() {
  return (
    <div className="welcome-logo">
      <div className="logo-icon">
        <img className="welcome-brand-logo" src="./ccnexus-logo.png" alt="" draggable="false" />
      </div>
      <h1 className="welcome-title">ccNexus</h1>
    </div>
  );
}

export default function WelcomeScreen({ onSuggestion, onResearch }: Props) {
  return (
    <div className="suggestions" role="group" aria-label="快速开始">
      {suggestions.map(s => (
        <button key={s.label} type="button" className="suggestion-card" title={s.text}
          onClick={() => s.research && onResearch ? onResearch() : onSuggestion(s.text)}>
          <s.icon className="suggestion-icon" size={16} />
          <span className="suggestion-text">{s.label}</span>
        </button>
      ))}
    </div>
  );
}

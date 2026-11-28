import React from 'react';
import {
  FileText,
  Images,
  Layers,
  ScanLine,
  ShieldCheck,
  Table2,
} from 'lucide-react';
import type { ToolPlugin } from '../registry/types';

interface AppShellProps {
  plugins: ToolPlugin[];
  activeId: string;
  onSelect: (id: string) => void;
  children: React.ReactNode;
}

function renderIcon(id: string) {
  switch (id) {
    case 'logistics-reconcile':
      return <Table2 size={18} />;
    case 'invoice-pdf':
      return <FileText size={18} />;
    case 'image-to-pdf':
      return <Images size={18} />;
    case 'ocr-waybill':
      return <ScanLine size={18} />;
    default:
      return <Layers size={18} />;
  }
}

export function AppShell({ plugins, activeId, onSelect, children }: AppShellProps) {
  const activePlugin = plugins.find((p) => p.manifest.id === activeId) ?? plugins[0];
  const corePlugins = plugins.filter((p) => p.manifest.status !== 'planned');
  const plannedPlugins = plugins.filter((p) => p.manifest.status === 'planned');

  return (
    <div className="app-shell">
      <aside className="rail" aria-label="桌面功能导航">
        <div className="brand">
          <div className="brand-kicker">OPS TOOLBOX · v2.0</div>
          <div className="brand-title">
            <Layers size={20} color="#60A5FA" />
            轻舟办公台
          </div>
          <div className="brand-sub">免安装 · 本地算 · 发链接就能用</div>
        </div>

        <div className="nav-section-label">办公工具区</div>
        <nav className="nav-list">
          {corePlugins.map(({ manifest }) => (
            <button
              key={manifest.id}
              className={`nav-item${manifest.id === activeId ? ' active' : ''}`}
              onClick={() => onSelect(manifest.id)}
            >
              {renderIcon(manifest.id)}
              <span className="nav-text">
                <span className="nav-title">{manifest.name}</span>
                <span className="nav-desc">{manifest.shortDesc}</span>
              </span>
              {manifest.badge && <span className="nav-badge">{manifest.badge}</span>}
            </button>
          ))}
        </nav>

        {plannedPlugins.length > 0 && (
          <>
            <div className="nav-section-label" style={{ marginTop: 12 }}>
              二期扩展占位
            </div>
            <nav className="nav-list">
              {plannedPlugins.map(({ manifest }) => (
                <button
                  key={manifest.id}
                  className={`nav-item${manifest.id === activeId ? ' active' : ''}`}
                  onClick={() => onSelect(manifest.id)}
                >
                  {renderIcon(manifest.id)}
                  <span className="nav-text">
                    <span className="nav-title">{manifest.name}</span>
                    <span className="nav-desc">{manifest.shortDesc}</span>
                  </span>
                  <span className="nav-badge">{manifest.badge}</span>
                </button>
              ))}
            </nav>
          </>
        )}

        <div className="rail-spacer" />
        <div className="privacy-box">
          <div className="privacy-box-title">
            <ShieldCheck size={15} />
            100% 浏览器本地计算
          </div>
          <div>
            您的表格、订单号、发票与面单图片仅在本机浏览器内存中处理，<strong>绝不会上传或保存到 GitHub</strong>，关闭网页即彻底清除。
          </div>
        </div>
      </aside>

      <div className="main-area">
        <header className="topbar">
          <div className="topbar-left">
            <h1 className="topbar-title">{activePlugin?.manifest.name}</h1>
          </div>
          <div className="topbar-right">
            <span className="topbar-privacy-pill">
              <ShieldCheck size={13} />
              {activePlugin?.manifest.privacyBadge ?? '本地计算'}
            </span>
          </div>
        </header>

        <main className="content">{children}</main>
      </div>

      {/* Mobile Bottom Navigation */}
      <nav className="mobile-bottom-nav" aria-label="移动端底部导航">
        {plugins.map(({ manifest }) => (
          <button
            key={manifest.id}
            className={`mobile-nav-btn${manifest.id === activeId ? ' active' : ''}`}
            onClick={() => onSelect(manifest.id)}
          >
            {renderIcon(manifest.id)}
            <span>{manifest.mobileName}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}

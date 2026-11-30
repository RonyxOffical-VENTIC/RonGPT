import { useMemo, useState } from 'react';
import { NavLink, useNavigate, useParams, useLocation } from 'react-router-dom';
import { useApp } from '../lib/store.jsx';
import { api } from '../lib/api.js';
import { groupByDate } from '../lib/format.js';
import { Icon } from './icons.jsx';
import { Menu, useDialog, useToast, cx, Skeleton } from './ui.jsx';
import { t } from '../i18n/index.js';

// 'New chat' is the stored placeholder title; show it in the interface language.
export const chatTitle = (title) => (!title || title === 'New chat' ? t('New chat') : title);
export function useConversationActions() {
  const { upsertConversation, removeConversation } = useApp();
  const dialog = useDialog();
  const toast = useToast();
  const navigate = useNavigate();
  const location = useLocation();

  return {
    rename: async (c) => {
      const title = await dialog.prompt({ title: t('Rename chat'), label: t('Title'), defaultValue: c.title });
      if (title == null) return;
      try {
        upsertConversation(await api.patch(`/api/conversations/${c.id}`, { title: title.trim() }));
      } catch (e) {
        toast.error(e);
      }
    },
    pin: async (c) => {
      try {
        upsertConversation(await api.patch(`/api/conversations/${c.id}`, { pinned: !c.pinned }));
      } catch (e) {
        toast.error(e);
      }
    },
    archive: async (c) => {
      try {
        const next = await api.patch(`/api/conversations/${c.id}`, { archived: !c.archived });
        if (next.archived) {
          removeConversation(c.id);
          toast.show({
            message: t('Chat archived.'),
            action: {
              label: t('Undo'),
              onClick: async () => upsertConversation(await api.patch(`/api/conversations/${c.id}`, { archived: false })),
            },
          });
          if (location.pathname === `/chat/${c.id}`) navigate('/');
        } else upsertConversation(next);
      } catch (e) {
        toast.error(e);
      }
    },
    remove: async (c) => {
      const ok = await dialog.confirm({
        title: t('Delete chat?'), message: t('"{title}" and all of its messages will be permanently deleted.', { title: c.title }), confirmLabel: t('Delete'), danger: true,
      });
      if (!ok) return;
      try {
        await api.del(`/api/conversations/${c.id}`);
        removeConversation(c.id);
        if (location.pathname === `/chat/${c.id}`) navigate('/');
        toast.success(t('Chat deleted.'));
      } catch (e) {
        toast.error(e);
      }
    },
  };
}

function ConversationItem({ c, active }) {
  const actions = useConversationActions();
  return (
    <div className={cx('conv-item', active && 'is-active')}>
      <NavLink to={`/chat/${c.id}`} className="conv-link" title={chatTitle(c.title)}>
        {c.pinned && <Icon name="pin" size={12} className="conv-pin" />}
        <span className="conv-title">{chatTitle(c.title)}</span>
      </NavLink>
      <Menu align="end" className="conv-menu" trigger={<button type="button" className="icon-btn sm" aria-label={t('Options for {title}', { title: c.title })}><Icon name="dots" size={16} /></button>}
        items={[
          { label: c.pinned ? t('Unpin') : t('Pin'), icon: 'pin', onClick: () => actions.pin(c) },
          { label: t('Rename'), icon: 'edit', onClick: () => actions.rename(c) },
          { label: t('Archive'), icon: 'archive', onClick: () => actions.archive(c) },
          '-',
          { label: t('Delete'), icon: 'trash', danger: true, onClick: () => actions.remove(c) },
        ]} />
    </div>
  );
}

export default function Sidebar({ collapsed, mobileOpen, onCloseMobile, onToggle, onOpenPalette }) {
  const { user, conversations, conversationsLoaded, can, appInfo } = useApp();
  const params = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const [filter, setFilter] = useState('');
  const activeId = location.pathname.startsWith('/chat/') ? location.pathname.split('/')[2] : params.id;

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? conversations.filter((c) => c.title.toLowerCase().includes(q)) : conversations;
  }, [conversations, filter]);
  const pinned = filtered.filter((c) => c.pinned);
  const recent = filtered.filter((c) => !c.pinned);

  const nav = [
    can('projects.use') && { to: '/projects', icon: 'folder', label: t('Projects') },
    can('documents.use') && { to: '/documents', icon: 'doc', label: t('Documents') },
    can('tables.use') && { to: '/tables', icon: 'table', label: t('Tables') },
    can('artifacts.use') && { to: '/artifacts', icon: 'code', label: t('Artifacts') },
    can('files.use') && { to: '/files', icon: 'file', label: t('Files') },
  ].filter(Boolean);

  const initials = (user?.name || '?').split(/\s+/).map((s) => s[0]).join('').slice(0, 2).toUpperCase();

  return (
    <aside className={cx('sidebar', mobileOpen && 'is-mobile-open')} aria-label={t('Primary')}>
      <div className="sidebar-top">
        {!collapsed && <NavLink to="/" className="brand-word" title={appInfo?.name || 'RonGPT'}>RonGPT</NavLink>}
        <button type="button" className="icon-btn desktop-only" onClick={onToggle} aria-label={collapsed ? t('Expand sidebar') : t('Collapse sidebar')}
          title={collapsed ? t('Expand sidebar (Ctrl+.)') : t('Collapse sidebar (Ctrl+.)')}>
          <Icon name="sidebar" size={18} />
        </button>
        <button type="button" className="icon-btn mobile-only" onClick={onCloseMobile} aria-label={t('Close navigation')}><Icon name="close" size={18} /></button>
      </div>

      <div className="sidebar-actions">
        {can('chat.use') && (
          <button type="button" className="side-btn side-btn-primary" onClick={() => navigate('/')} title={t('New chat (Ctrl+Shift+O)')}>
            <span className="side-btn-icon"><Icon name="plus" size={16} /></span>
            {!collapsed && <span>{t('New chat')}</span>}
          </button>
        )}
        <button type="button" className="side-btn" onClick={onOpenPalette} title={t('Search (Ctrl+K)')}>
          <span className="side-btn-icon"><Icon name="search" size={16} /></span>
          {!collapsed && <><span>{t('Search')}</span><kbd className="side-kbd">Ctrl K</kbd></>}
        </button>
        {nav.map((n) => (
          <NavLink key={n.to} to={n.to} className={({ isActive }) => cx('side-btn', isActive && 'is-active')} title={n.label}>
            <span className="side-btn-icon"><Icon name={n.icon} size={16} /></span>
            {!collapsed && <span>{n.label}</span>}
          </NavLink>
        ))}
      </div>

      {!collapsed && can('chat.use') && (
        <div className="sidebar-history">
          <div className="history-filter">
            <Icon name="search" size={13} />
            <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t('Filter chats')} aria-label={t('Filter chats')} />
          </div>
          {!conversationsLoaded && <div className="history-skeleton">{[70, 55, 80, 60].map((w, i) => <Skeleton key={i} width={`${w}%`} />)}</div>}
          {conversationsLoaded && conversations.length === 0 && <p className="history-empty">{t('Your chats will appear here.')}</p>}
          {conversationsLoaded && conversations.length > 0 && filtered.length === 0 && <p className="history-empty">{t('No chats match "{filter}".', { filter })}</p>}
          {pinned.length > 0 && (
            <section>
              <h4 className="history-label">{t('Pinned')}</h4>
              {pinned.map((c) => <ConversationItem key={c.id} c={c} active={c.id === activeId} />)}
            </section>
          )}
          {groupByDate(recent).map(([label, items]) => (
            <section key={label}>
              <h4 className="history-label">{label}</h4>
              {items.map((c) => <ConversationItem key={c.id} c={c} active={c.id === activeId} />)}
            </section>
          ))}
        </div>
      )}
      {collapsed && <div className="sidebar-spacer" />}

      <div className="sidebar-foot">
        <Menu align="start" trigger={(
          <button type="button" className="account-btn" aria-label={t('Account menu')}>
            <span className="avatar">{initials}</span>
            {!collapsed && (
              <span className="account-meta">
                <span className="account-name">{user?.name}</span>
                <span className="account-role">{user?.role === 'admin' ? t('Administrator') : user?.email}</span>
              </span>
            )}
          </button>
        )}
        items={[
          { label: t('Settings'), icon: 'settings', onClick: () => navigate('/settings') },
          can('admin.access') && { label: t('Admin dashboard'), icon: 'shield', onClick: () => navigate('/admin') },
          { label: t('Archived chats'), icon: 'archive', onClick: () => navigate('/settings/chats') },
          { label: t('About RonGPT'), icon: 'info', onClick: () => navigate('/settings/about') },
          '-',
          {
            label: t('Sign out'), icon: 'logout', onClick: async () => {
              await api.post('/api/auth/logout').catch(() => {});
              window.location.href = '/login';
            },
          },
        ]} />
      </div>
    </aside>
  );
}

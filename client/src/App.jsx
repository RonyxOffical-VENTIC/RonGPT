import { lazy, Suspense, useEffect, useState } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { AppProvider, useApp } from './lib/store.jsx';
import { DialogProvider, ToastProvider, Spinner, Button, ErrorBoundary } from './components/ui.jsx';
import Sidebar from './components/Sidebar.jsx';
import CommandPalette from './components/CommandPalette.jsx';
import { Icon } from './components/icons.jsx';
import Installer from './pages/Installer.jsx';
import { Login, Register, ForgotPassword, ResetPassword } from './pages/Auth.jsx';
import ChatPage from './pages/Chat.jsx';
import { t, useLanguage } from './i18n/index.js';
const Documents = lazy(() => import('./pages/Documents.jsx'));
const DocumentEditor = lazy(() => import('./pages/DocumentEditor.jsx'));
const Tables = lazy(() => import('./pages/Tables.jsx'));
const TableEditor = lazy(() => import('./pages/TableEditor.jsx'));
const Artifacts = lazy(() => import('./pages/Artifacts.jsx'));
const ArtifactEditor = lazy(() => import('./pages/ArtifactEditor.jsx'));
const Projects = lazy(() => import('./pages/Projects.jsx'));
const ProjectView = lazy(() => import('./pages/ProjectView.jsx'));
const Files = lazy(() => import('./pages/Files.jsx'));
const SearchPage = lazy(() => import('./pages/Search.jsx'));
const Settings = lazy(() => import('./pages/Settings.jsx'));
const Admin = lazy(() => import('./pages/Admin.jsx'));
const Code = lazy(() => import('./pages/Code.jsx'));
const Runs = lazy(() => import('./pages/Runs.jsx'));

function FullScreenLoader() {
  return (
    <div className="fullscreen-center">
      <div className="brand-word brand-lg">RonGPT</div>
      <Spinner size={18} />
    </div>
  );
}

function RequirePerm({ perm, children }) {
  const { can } = useApp();
  if (!can(perm)) {
    return (
      <div className="page"><div className="page-inner narrow">
        <div className="empty-state"><div className="empty-icon"><Icon name="lock" size={22} /></div>
          <h3>{t('Access restricted')}</h3><p>{t('Your role does not include access to this area. Contact an administrator.')}</p></div>
      </div></div>
    );
  }
  return children;
}

function Shell() {
  const { user, settings, updateSettings } = useApp();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const collapsed = Boolean(settings.sidebar_collapsed);

  useEffect(() => setMobileOpen(false), [location.pathname]);

  useEffect(() => {
    const onKey = (e) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((o) => !o);
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        navigate('/');
      } else if (mod && e.key === '.') {
        e.preventDefault();
        updateSettings({ sidebar_collapsed: !collapsed }).catch(() => {});
      } else if (mod && e.key === '/') {
        e.preventDefault();
        navigate('/search');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [collapsed, navigate, updateSettings]);

  if (!user) return <Navigate to={`/login?next=${encodeURIComponent(location.pathname)}`} replace />;

  return (
    <div className={`shell ${collapsed ? 'is-collapsed' : ''}`}>
      <Sidebar collapsed={collapsed} mobileOpen={mobileOpen} onCloseMobile={() => setMobileOpen(false)}
        onToggle={() => updateSettings({ sidebar_collapsed: !collapsed }).catch(() => {})} onOpenPalette={() => setPaletteOpen(true)} />
      {mobileOpen && <div className="sidebar-scrim" onClick={() => setMobileOpen(false)} />}
      <main className="main">
        <div className="mobile-bar">
          <button type="button" className="icon-btn" aria-label={t('Open navigation')} onClick={() => setMobileOpen(true)}><Icon name="menu" size={18} /></button>
          <span className="brand-word">RonGPT</span>
          <button type="button" className="icon-btn" aria-label={t('New chat')} onClick={() => navigate('/')}><Icon name="plus" size={18} /></button>
        </div>
        <ErrorBoundary resetKey={location.pathname}>
        <Suspense fallback={<div className="page-loading"><Spinner /></div>}>
          <Routes>
            <Route path="/" element={<RequirePerm perm="chat.use"><ChatPage /></RequirePerm>} />
            <Route path="/chat/:id" element={<RequirePerm perm="chat.use"><ChatPage /></RequirePerm>} />
            <Route path="/projects" element={<RequirePerm perm="projects.use"><Projects /></RequirePerm>} />
            <Route path="/projects/:id" element={<RequirePerm perm="projects.use"><ProjectView /></RequirePerm>} />
            <Route path="/projects/:id/:tab" element={<RequirePerm perm="projects.use"><ProjectView /></RequirePerm>} />
            <Route path="/documents" element={<RequirePerm perm="documents.use"><Documents /></RequirePerm>} />
            <Route path="/documents/:id" element={<RequirePerm perm="documents.use"><DocumentEditor /></RequirePerm>} />
            <Route path="/tables" element={<RequirePerm perm="tables.use"><Tables /></RequirePerm>} />
            <Route path="/tables/:id" element={<RequirePerm perm="tables.use"><TableEditor /></RequirePerm>} />
            <Route path="/artifacts" element={<RequirePerm perm="artifacts.use"><Artifacts /></RequirePerm>} />
            <Route path="/artifacts/:id" element={<RequirePerm perm="artifacts.use"><ArtifactEditor /></RequirePerm>} />
            <Route path="/files" element={<RequirePerm perm="files.use"><Files /></RequirePerm>} />
            <Route path="/code" element={<RequirePerm perm="code.use"><Code /></RequirePerm>} />
            <Route path="/code/:id" element={<RequirePerm perm="code.use"><Code /></RequirePerm>} />
            <Route path="/runs" element={<RequirePerm perm="chat.use"><Runs /></RequirePerm>} />
            <Route path="/search" element={<SearchPage />} />
            <Route path="/settings" element={<Settings />} />
            <Route path="/settings/:section" element={<Settings />} />
            <Route path="/admin" element={<RequirePerm perm="admin.access"><Admin /></RequirePerm>} />
            <Route path="/admin/:section" element={<RequirePerm perm="admin.access"><Admin /></RequirePerm>} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </Suspense>
        </ErrorBoundary>
      </main>
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </div>
  );
}

function NotFound() {
  const navigate = useNavigate();
  return (
    <div className="page"><div className="page-inner narrow">
      <div className="empty-state"><h3>{t('Page not found')}</h3><p>{t('The page you are looking for does not exist or was moved.')}</p>
        <Button onClick={() => navigate('/')}>{t('Go to chat')}</Button></div>
    </div></div>
  );
}

function Root() {
  const { boot, bootError, reload, user } = useApp();
  if (bootError) {
    return (
      <div className="fullscreen-center">
        <div className="brand-word brand-lg">RonGPT</div>
        <p className="muted">{t('The server could not be reached:')} {bootError.message}</p>
        <Button onClick={reload} icon="refresh">{t('Retry')}</Button>
      </div>
    );
  }
  if (!boot) return <FullScreenLoader />;
  if (!boot.installed) return <Installer />;
  return (
    <Routes>
      <Route path="/login" element={user ? <Navigate to="/" replace /> : <Login />} />
      <Route path="/register" element={user ? <Navigate to="/" replace /> : <Register />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/reset-password/:token" element={<ResetPassword />} />
      <Route path="/*" element={<Shell />} />
    </Routes>
  );
}

export default function App() {
  // Re-mount on language change so every string is rendered again.
  const lang = useLanguage();
  return (
    <ToastProvider key={lang}>
      <DialogProvider>
        <AppProvider>
          <Root />
        </AppProvider>
      </DialogProvider>
    </ToastProvider>
  );
}

import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../lib/api.js';
import { useApp } from '../lib/store.jsx';
import { Alert, Button, Checkbox, Input, Spinner } from '../components/ui.jsx';
import { t } from '../i18n/index.js';
function AuthLayout({ title, subtitle, children, footer }) {
  const { appInfo } = useApp();
  return (
    <div className="auth">
      <div className="auth-panel">
        <div className="brand-word brand-lg auth-brand">{appInfo?.name && appInfo.name !== 'RonGPT' ? appInfo.name : 'RonGPT'}</div>
        <div className="auth-card">
          <h1>{title}</h1>
          {subtitle && <p className="auth-sub">{subtitle}</p>}
          {children}
        </div>
        {footer && <div className="auth-footer">{footer}</div>}
        <div className="auth-credit">{t('Developed by Ronyx · Powered by Magic Services')}</div>
      </div>
    </div>
  );
}

function safeNext(next) {
  return next && next.startsWith('/') && !next.startsWith('//') ? next : '/';
}

export function Login() {
  const { reload, appInfo } = useApp();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [form, setForm] = useState({ email: '', password: '', remember: false });
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await api.post('/api/auth/login', form);
      await reload();
      navigate(safeNext(params.get('next')), { replace: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout title={t('Welcome back')} subtitle={t('Sign in to continue to your workspace.')}
      footer={appInfo?.registrationEnabled && <span>{t('New here?')} <Link to="/register">{t('Create an account')}</Link></span>}>
      <form onSubmit={submit} className="auth-form">
        <Input label={t('Email')} type="email" autoComplete="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required autoFocus />
        <Input label={t('Password')} type="password" autoComplete="current-password" value={form.password}
          onChange={(e) => setForm({ ...form, password: e.target.value })} required />
        <div className="auth-row">
          <Checkbox label={t('Remember me')} checked={form.remember} onChange={(v) => setForm({ ...form, remember: v })} />
          <Link to="/forgot-password" className="subtle-link">{t('Forgot password?')}</Link>
        </div>
        {error && <Alert tone="error">{error}</Alert>}
        <Button variant="primary" size="lg" type="submit" loading={loading} className="w-full">{t('Sign in')}</Button>
      </form>
    </AuthLayout>
  );
}

export function Register() {
  const { reload, appInfo } = useApp();
  const navigate = useNavigate();
  const [form, setForm] = useState({ name: '', email: '', password: '', confirm: '' });
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const min = appInfo?.passwordMinLength || 10;

  if (!appInfo?.registrationEnabled) {
    return (
      <AuthLayout title={t('Registration is closed')} subtitle={t('Accounts on this workspace are created by an administrator.')}
        footer={<Link to="/login">{t('Back to sign in')}</Link>} />
    );
  }

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    if (form.password !== form.confirm) return setError(t('Passwords do not match.'));
    setLoading(true);
    try {
      await api.post('/api/auth/register', { name: form.name, email: form.email, password: form.password });
      await reload();
      navigate('/', { replace: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout title={t('Create your account')} footer={<span>{t('Already have an account?')} <Link to="/login">{t('Sign in')}</Link></span>}>
      <form onSubmit={submit} className="auth-form">
        <Input label={t('Name')} autoComplete="name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required autoFocus />
        <Input label={t('Email')} type="email" autoComplete="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required />
        <Input label={t('Password')} type="password" autoComplete="new-password" value={form.password}
          hint={t('At least {min} characters with upper- and lowercase letters and a number.', { min })}
          onChange={(e) => setForm({ ...form, password: e.target.value })} required />
        <Input label={t('Confirm password')} type="password" autoComplete="new-password" value={form.confirm}
          onChange={(e) => setForm({ ...form, confirm: e.target.value })} required />
        {error && <Alert tone="error">{error}</Alert>}
        <Button variant="primary" size="lg" type="submit" loading={loading} className="w-full">{t('Create account')}</Button>
      </form>
    </AuthLayout>
  );
}

export function ForgotPassword() {
  const [email, setEmail] = useState('');
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      setResult(await api.post('/api/auth/password/forgot', { email }));
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };
  return (
    <AuthLayout title={t('Reset your password')} subtitle={t('Enter the email address of your account.')} footer={<Link to="/login">{t('Back to sign in')}</Link>}>
      {result ? (
        <Alert tone="info" title={t('Request recorded')}>{result.message}</Alert>
      ) : (
        <form onSubmit={submit} className="auth-form">
          <Input label={t('Email')} type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
          {error && <Alert tone="error">{error}</Alert>}
          <Button variant="primary" size="lg" type="submit" loading={loading} className="w-full">{t('Request reset')}</Button>
        </form>
      )}
    </AuthLayout>
  );
}

export function ResetPassword() {
  const { token } = useParams();
  const navigate = useNavigate();
  const [info, setInfo] = useState(null);
  const [error, setError] = useState('');
  const [form, setForm] = useState({ password: '', confirm: '' });
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    api.get(`/api/auth/password/reset/${encodeURIComponent(token)}`).then(setInfo).catch((e) => setError(e.message));
  }, [token]);

  const submit = async (e) => {
    e.preventDefault();
    if (form.password !== form.confirm) return setError(t('Passwords do not match.'));
    setLoading(true);
    setError('');
    try {
      await api.post('/api/auth/password/reset', { token, password: form.password });
      setDone(true);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout title={t('Choose a new password')} subtitle={info?.email} footer={<Link to="/login">{t('Back to sign in')}</Link>}>
      {!info && !error && <div className="center-pad"><Spinner /></div>}
      {done ? (
        <>
          <Alert tone="info" title={t('Password updated')}>{t('All existing sessions were signed out.')}</Alert>
          <Button variant="primary" size="lg" className="w-full" onClick={() => navigate('/login')}>{t('Sign in')}</Button>
        </>
      ) : info && (
        <form onSubmit={submit} className="auth-form">
          <Input label={t('New password')} type="password" autoComplete="new-password" value={form.password}
            hint={t('At least {minLength} characters with upper- and lowercase letters and a number.', { minLength: info.minLength })}
            onChange={(e) => setForm({ ...form, password: e.target.value })} required autoFocus />
          <Input label={t('Confirm password')} type="password" autoComplete="new-password" value={form.confirm}
            onChange={(e) => setForm({ ...form, confirm: e.target.value })} required />
          {error && <Alert tone="error">{error}</Alert>}
          <Button variant="primary" size="lg" type="submit" loading={loading} className="w-full">{t('Update password')}</Button>
        </form>
      )}
      {!info && error && <Alert tone="error">{error}</Alert>}
    </AuthLayout>
  );
}

// Installation wizard. Every check, connection test and installation step is
// executed by the server; this UI only reports actual results.
import { useEffect, useMemo, useState } from 'react';
import { api, setSetupKey, streamNdjson } from '../lib/api.js';
import { Alert, Badge, Button, Input, Select, Spinner, StatusDot, Switch, cx } from '../components/ui.jsx';
import { Icon } from '../components/icons.jsx';

const STEPS = ['Welcome', 'Requirements', 'Environment', 'Database', 'Administrator', 'Configuration', 'Installation', 'Complete'];
const LANG_LABELS = {
  en: 'English', de: 'Deutsch', fr: 'Français', es: 'Español', it: 'Italiano', nl: 'Nederlands', pt: 'Português',
  pl: 'Polski', tr: 'Türkçe', ja: '日本語', zh: '中文',
};

function passwordChecks(pw) {
  return [
    ['At least 10 characters', pw.length >= 10],
    ['A lowercase letter', /[a-z]/.test(pw)],
    ['An uppercase letter', /[A-Z]/.test(pw)],
    ['A number', /[0-9]/.test(pw)],
  ];
}

export default function Installer() {
  const [step, setStep] = useState(0);
  const [key, setKey] = useState('');
  const [keyError, setKeyError] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [defaults, setDefaults] = useState(null);

  const [req, setReq] = useState(null);
  const [reqLoading, setReqLoading] = useState(false);
  const [reqError, setReqError] = useState(null);

  const [env, setEnv] = useState(null);
  const [envError, setEnvError] = useState('');
  const [envChecking, setEnvChecking] = useState(false);

  const [dbCfg, setDbCfg] = useState({ type: 'sqlite', file: 'data/rongpt.sqlite', host: 'localhost', port: '', name: 'rongpt', user: '', password: '', ssl: false });
  const [dbTest, setDbTest] = useState(null);
  const [dbTesting, setDbTesting] = useState(false);
  const [dbCreating, setDbCreating] = useState(false);

  const [admin, setAdmin] = useState({ name: '', email: '', password: '', confirm: '' });
  const [adminTouched, setAdminTouched] = useState(false);

  const [config, setConfig] = useState({
    default_language: 'en', default_theme: 'system', timezone: 'UTC', registration_enabled: false,
    store_ip_addresses: true, activity_logging: true, max_upload_mb: 25, auto_title_chats: true,
  });

  const [progress, setProgress] = useState([]);
  const [logs, setLogs] = useState([]);
  const [installError, setInstallError] = useState(null);
  const [installing, setInstalling] = useState(false);
  const [summary, setSummary] = useState(null);

  const verifyKey = async (e) => {
    e?.preventDefault();
    setKeyError('');
    setVerifying(true);
    try {
      await api.post('/api/install/verify-key', { key: key.trim().toUpperCase() });
      setSetupKey(key.trim().toUpperCase());
      const d = await api.get('/api/install/defaults');
      setDefaults(d);
      setEnv({ ...d.environment, port: String(d.environment.port) });
      setConfig((c) => ({ ...c, timezone: d.timezone }));
      setDbCfg((c) => ({ ...c, file: d.environment.database_file || c.file }));
      setStep(1);
    } catch (err) {
      setKeyError(err.message);
    } finally {
      setVerifying(false);
    }
  };

  const runChecks = async () => {
    setReqLoading(true);
    setReqError(null);
    try {
      setReq(await api.get(`/api/install/requirements${env?.storage_path ? `?storage=${encodeURIComponent(env.storage_path)}` : ''}`));
    } catch (err) {
      setReqError(err);
    } finally {
      setReqLoading(false);
    }
  };

  useEffect(() => {
    if (step === 1 && !req) runChecks();
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps

  const submitEnv = async () => {
    setEnvError('');
    setEnvChecking(true);
    try {
      await api.post('/api/install/validate-environment', { ...env, port: Number(env.port) });
      setStep(3);
    } catch (err) {
      setEnvError(err.message);
    } finally {
      setEnvChecking(false);
    }
  };

  const dbPayload = () => ({
    type: dbCfg.type,
    ...(dbCfg.type === 'sqlite'
      ? { file: dbCfg.file }
      : { host: dbCfg.host, port: dbCfg.port ? Number(dbCfg.port) : undefined, name: dbCfg.name, user: dbCfg.user, password: dbCfg.password, ssl: dbCfg.ssl }),
  });

  const testDb = async () => {
    setDbTesting(true);
    setDbTest(null);
    try {
      setDbTest(await api.post('/api/install/test-database', dbPayload()));
    } catch (err) {
      setDbTest({ ok: false, error: err.message });
    } finally {
      setDbTesting(false);
    }
  };

  const createDb = async () => {
    setDbCreating(true);
    try {
      const r = await api.post('/api/install/create-database', dbPayload());
      if (r.ok) await testDb();
      else setDbTest({ ok: false, error: r.error });
    } catch (err) {
      setDbTest({ ok: false, error: err.message });
    } finally {
      setDbCreating(false);
    }
  };

  const pwChecks = passwordChecks(admin.password);
  const adminErrors = useMemo(() => {
    const e = {};
    if (!admin.name.trim()) e.name = 'Display name is required.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(admin.email.trim())) e.email = 'Enter a valid email address.';
    if (!pwChecks.every(([, ok]) => ok)) e.password = 'Password does not meet the requirements.';
    if (admin.confirm !== admin.password) e.confirm = 'Passwords do not match.';
    return e;
  }, [admin, pwChecks]);

  const install = async () => {
    setStep(6);
    setInstalling(true);
    setInstallError(null);
    setProgress([]);
    setLogs([]);
    try {
      for await (const evt of streamNdjson('/api/install/run', {
        environment: { ...env, port: Number(env.port) },
        database: dbPayload(),
        admin: { name: admin.name, email: admin.email, password: admin.password },
        configuration: { ...config, max_upload_mb: Number(config.max_upload_mb) },
      })) {
        if (evt.type === 'step') {
          setProgress((p) => {
            const rest = p.filter((s) => s.id !== evt.id);
            const idx = p.findIndex((s) => s.id === evt.id);
            if (idx >= 0) {
              const copy = [...p];
              copy[idx] = evt;
              return copy;
            }
            return [...rest, evt];
          });
        } else if (evt.type === 'log') setLogs((l) => [...l, evt.message]);
        else if (evt.type === 'complete') {
          setSummary(evt.summary);
          setStep(7);
        } else if (evt.type === 'failed') setInstallError(evt.error);
      }
    } catch (err) {
      setInstallError(err.message);
    } finally {
      setInstalling(false);
    }
  };

  const groups = useMemo(() => {
    const g = new Map();
    for (const c of req?.checks || []) {
      if (!g.has(c.group)) g.set(c.group, []);
      g.get(c.group).push(c);
    }
    return [...g.entries()];
  }, [req]);

  const totalSteps = STEPS.length - 1;
  const pct = Math.round((step / totalSteps) * 100);

  return (
    <div className="installer">
      <aside className="installer-rail">
        <div className="brand-word brand-md">RonGPT</div>
        <div className="installer-rail-sub">Installation</div>
        <ol className="installer-steps">
          {STEPS.map((s, i) => (
            <li key={s} className={cx(i === step && 'is-current', i < step && 'is-done')}>
              <span className="step-mark">{i < step ? <Icon name="check" size={12} strokeWidth={2.2} /> : i + 1}</span>
              {s}
            </li>
          ))}
        </ol>
        <div className="installer-credit">
          <div>Developed by Ronyx</div>
          <div>Powered by Magic Services</div>
        </div>
      </aside>

      <div className="installer-main">
        <div className="installer-progress" aria-label={`Step ${step + 1} of ${STEPS.length}`}>
          <div className="installer-progress-bar" style={{ width: `${pct}%` }} />
        </div>
        <div className="installer-mobile-step">Step {step + 1} of {STEPS.length} · {STEPS[step]}</div>

        <div className="installer-card">
          {step === 0 && (
            <form className="installer-welcome" onSubmit={verifyKey}>
              <div className="brand-word brand-xl">RonGPT</div>
              <p className="installer-lead">Welcome to the RonGPT installation.</p>
              <div className="installer-credit-inline">
                <span>Developed by Ronyx</span>
                <span className="sep" aria-hidden="true">·</span>
                <span>Powered by Magic Services</span>
              </div>
              <div className="setup-key">
                <Input label="Setup key" value={key} onChange={(e) => setKey(e.target.value)} placeholder="XXXX-XXXX-XXXX"
                  hint="Shown in the server console when RonGPT starts, and stored in data/setup-token.txt." error={keyError}
                  autoComplete="off" spellCheck={false} autoFocus />
              </div>
              <Button variant="primary" size="lg" type="submit" loading={verifying} disabled={!key.trim()}>Begin Installation</Button>
            </form>
          )}

          {step === 1 && (
            <>
              <StepHead title="System requirements" text="RonGPT checked this server. Critical requirements must pass before you can continue." />
              {reqLoading && <div className="center-pad"><Spinner /> <span className="muted">Running checks…</span></div>}
              {reqError && <Alert tone="error" title="Checks could not run">{reqError.message}</Alert>}
              {req && !reqLoading && (
                <div className="check-groups">
                  {groups.map(([group, checks]) => (
                    <section key={group} className="check-group">
                      <h3>{group}</h3>
                      {checks.map((c) => (
                        <div key={c.name} className="check-row">
                          <StatusDot status={c.status} />
                          <div className="check-text">
                            <div className="check-name">{c.name}{c.critical && <span className="check-crit">Required</span>}</div>
                            <div className="check-detail">{c.detail}</div>
                          </div>
                          <Badge tone={c.status === 'pass' ? 'success' : c.status === 'warn' ? 'warn' : 'error'}>
                            {c.status === 'pass' ? 'Passed' : c.status === 'warn' ? 'Warning' : 'Failed'}
                          </Badge>
                        </div>
                      ))}
                    </section>
                  ))}
                </div>
              )}
              {req && !req.canContinue && <Alert tone="error" title="Critical requirements failed">Resolve the failed checks and run them again.</Alert>}
              <StepNav onBack={() => setStep(0)} extra={<Button icon="refresh" variant="ghost" onClick={runChecks} loading={reqLoading}>Run again</Button>}
                onNext={() => setStep(2)} nextDisabled={!req?.canContinue || reqLoading} />
            </>
          )}

          {step === 2 && env && (
            <>
              <StepHead title="Environment" text="Basic application settings. These are written to the configuration file." />
              <div className="form-grid">
                <Input label="Application name" value={env.app_name} maxLength={60} onChange={(e) => setEnv({ ...env, app_name: e.target.value })} />
                <Select label="Environment" value={env.app_env} onChange={(e) => setEnv({ ...env, app_env: e.target.value })}
                  options={[{ value: 'production', label: 'Production' }, { value: 'development', label: 'Development' }]} />
                <Input label="Application URL" value={env.app_url} onChange={(e) => setEnv({ ...env, app_url: e.target.value })}
                  hint="Public address users will open. Used for links such as password resets." className="span-2" />
                <Input label="Port" type="number" min={1} max={65535} value={env.port} onChange={(e) => setEnv({ ...env, port: e.target.value })}
                  hint="Used on next start. The PORT environment variable overrides it." />
                <Input label="Storage location" value={env.storage_path} onChange={(e) => setEnv({ ...env, storage_path: e.target.value })}
                  hint="Uploaded files. Relative paths resolve from the installation directory." />
              </div>
              <div className="info-list">
                <div><span>Installation directory</span><code>{env.install_dir}</code></div>
                <div><span>Data directory</span><code>{env.data_dir}</code></div>
                <div>
                  <span>Environment variables detected</span>
                  <span>{env.detected_env?.length ? env.detected_env.map((v) => <code key={v.key} className="chip">{v.key}</code>) : <span className="muted">None (RONGPT_SECRET, RONGPT_DATA_DIR, PORT, HOST, NODE_ENV are supported)</span>}</span>
                </div>
              </div>
              {envError && <Alert tone="error">{envError}</Alert>}
              <StepNav onBack={() => setStep(1)} onNext={submitEnv} nextLoading={envChecking}
                nextDisabled={!env.app_name.trim() || !env.app_url.trim() || !env.storage_path.trim()} />
            </>
          )}

          {step === 3 && (
            <>
              <StepHead title="Database" text="Choose where RonGPT stores its data. Test the connection before continuing." />
              <div className="db-types" role="radiogroup" aria-label="Database type">
                {[
                  ['sqlite', 'SQLite', 'Single file. No server required. Best for single-server installs.'],
                  ['postgres', 'PostgreSQL', 'Recommended for production and multiple users.'],
                  ['mysql', 'MySQL / MariaDB', 'Supported for existing MySQL infrastructure.'],
                ].map(([value, label, desc]) => (
                  <button key={value} type="button" role="radio" aria-checked={dbCfg.type === value}
                    className={cx('db-type', dbCfg.type === value && 'is-selected')}
                    onClick={() => {
                      setDbCfg({ ...dbCfg, type: value, port: '' });
                      setDbTest(null);
                    }}>
                    <strong>{label}</strong><span>{desc}</span>
                  </button>
                ))}
              </div>
              {dbCfg.type === 'sqlite' ? (
                <Input label="Database file" value={dbCfg.file} onChange={(e) => {
                  setDbCfg({ ...dbCfg, file: e.target.value });
                  setDbTest(null);
                }} hint="Created automatically. Relative paths resolve from the installation directory." />
              ) : (
                <div className="form-grid">
                  <Input label="Host" value={dbCfg.host} onChange={(e) => setDbCfg({ ...dbCfg, host: e.target.value })} />
                  <Input label="Port" type="number" placeholder={dbCfg.type === 'postgres' ? '5432' : '3306'} value={dbCfg.port}
                    onChange={(e) => setDbCfg({ ...dbCfg, port: e.target.value })} />
                  <Input label="Database name" value={dbCfg.name} onChange={(e) => setDbCfg({ ...dbCfg, name: e.target.value })} />
                  <Input label="Username" value={dbCfg.user} autoComplete="off" onChange={(e) => setDbCfg({ ...dbCfg, user: e.target.value })} />
                  <Input label="Password" type="password" value={dbCfg.password} autoComplete="new-password"
                    onChange={(e) => setDbCfg({ ...dbCfg, password: e.target.value })} hint="Stored encrypted in the configuration file." />
                  <div className="switch-cell"><Switch label="Use SSL/TLS" checked={dbCfg.ssl} onChange={(v) => setDbCfg({ ...dbCfg, ssl: v })} /></div>
                </div>
              )}
              <div className="db-test">
                <Button icon="database" onClick={testDb} loading={dbTesting}>Test connection</Button>
                {!dbTest && !dbTesting && <span className="muted">Not tested yet.</span>}
                {dbTest?.ok && (
                  <span className="test-ok"><Icon name="check" size={14} /> Connected · {dbTest.version} · {dbTest.latencyMs} ms
                    {dbTest.existingData && ' · existing RonGPT data detected'}</span>
                )}
              </div>
              {dbTest && !dbTest.ok && (
                <Alert tone="error" title="Connection failed"
                  action={dbTest.missingDatabase && <Button size="sm" onClick={createDb} loading={dbCreating}>Create database</Button>}>
                  {dbTest.error}{dbTest.missingDatabase && ' The database does not exist yet. RonGPT can try to create it with these credentials.'}
                </Alert>
              )}
              {dbTest?.existingData && <Alert tone="warn">This database already contains RonGPT users. Installation will add the new administrator; existing data is kept.</Alert>}
              <StepNav onBack={() => setStep(2)} onNext={() => setStep(4)} nextDisabled={!dbTest?.ok} />
            </>
          )}

          {step === 4 && (
            <>
              <StepHead title="Administrator account" text="This account has full access, including AI provider configuration." />
              <form className="form-grid" onSubmit={(e) => e.preventDefault()}>
                <Input label="Display name" value={admin.name} autoComplete="name" onChange={(e) => setAdmin({ ...admin, name: e.target.value })}
                  error={adminTouched && adminErrors.name} />
                <Input label="Email" type="email" value={admin.email} autoComplete="email" onChange={(e) => setAdmin({ ...admin, email: e.target.value })}
                  error={adminTouched && adminErrors.email} />
                <Input label="Password" type="password" value={admin.password} autoComplete="new-password"
                  onChange={(e) => setAdmin({ ...admin, password: e.target.value })} error={adminTouched && adminErrors.password} />
                <Input label="Confirm password" type="password" value={admin.confirm} autoComplete="new-password"
                  onChange={(e) => setAdmin({ ...admin, confirm: e.target.value })} error={adminTouched && adminErrors.confirm} />
              </form>
              <ul className="pw-checks">
                {pwChecks.map(([label, ok]) => <li key={label} className={ok ? 'ok' : ''}><Icon name={ok ? 'check' : 'minus'} size={13} />{label}</li>)}
              </ul>
              <p className="muted small">Passwords are hashed with scrypt and never stored in plain text.</p>
              <StepNav onBack={() => setStep(3)} onNext={() => {
                setAdminTouched(true);
                if (!Object.keys(adminErrors).length) setStep(5);
              }} />
            </>
          )}

          {step === 5 && (
            <>
              <StepHead title="Application configuration" text="Defaults for all users. Everything can be changed later in the admin dashboard." />
              <div className="form-grid">
                <Select label="Default language" value={config.default_language} onChange={(e) => setConfig({ ...config, default_language: e.target.value })}
                  options={(defaults?.languages || ['en']).map((l) => ({ value: l, label: LANG_LABELS[l] || l }))}
                  hint="Default locale for date and number formatting. Users can change it." />
                <Select label="Default theme" value={config.default_theme} onChange={(e) => setConfig({ ...config, default_theme: e.target.value })}
                  options={[{ value: 'system', label: 'System' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]} />
                <Select label="Timezone" value={config.timezone} onChange={(e) => setConfig({ ...config, timezone: e.target.value })}
                  options={(defaults?.timezones || ['UTC']).map((t) => ({ value: t, label: t }))} />
                <Input label="Maximum upload size (MB)" type="number" min={1} max={1024} value={config.max_upload_mb}
                  onChange={(e) => setConfig({ ...config, max_upload_mb: e.target.value })} />
              </div>
              <div className="switch-list">
                <h3 className="sub-head">Application behavior</h3>
                <Switch label="Allow self-registration" description="Anyone who can reach this server can create a member account."
                  checked={config.registration_enabled} onChange={(v) => setConfig({ ...config, registration_enabled: v })} />
                <Switch label="Name chats from the first message" description="New chats are titled from the first prompt."
                  checked={config.auto_title_chats} onChange={(v) => setConfig({ ...config, auto_title_chats: v })} />
                <h3 className="sub-head">Privacy</h3>
                <Switch label="Store IP addresses" description="Recorded with sessions and audit events for security review."
                  checked={config.store_ip_addresses} onChange={(v) => setConfig({ ...config, store_ip_addresses: v })} />
                <Switch label="Activity logging (local analytics)"
                  description="Record workspace activity in the local audit log. Nothing is sent to external services. Security events are always recorded."
                  checked={config.activity_logging} onChange={(v) => setConfig({ ...config, activity_logging: v })} />
              </div>
              <div className="review">
                <h3 className="sub-head">Review</h3>
                <dl>
                  <dt>Application</dt><dd>{env?.app_name} · {env?.app_url}</dd>
                  <dt>Database</dt><dd>{dbCfg.type === 'sqlite' ? `SQLite · ${dbCfg.file}` : `${dbCfg.type} · ${dbCfg.user}@${dbCfg.host}/${dbCfg.name}`}</dd>
                  <dt>Administrator</dt><dd>{admin.name} · {admin.email}</dd>
                  <dt>Storage</dt><dd>{env?.storage_path}</dd>
                </dl>
              </div>
              <StepNav onBack={() => setStep(4)} onNext={install} nextLabel="Install RonGPT" />
            </>
          )}

          {step === 6 && (
            <>
              <StepHead title={installError ? 'Installation failed' : 'Installing RonGPT'}
                text={installError ? 'No configuration was saved for the failed step. Fix the issue and try again.' : 'Each step runs on the server. Please keep this page open.'} />
              <ol className="install-progress">
                {progress.map((s) => (
                  <li key={s.id} className={`is-${s.status}`}>
                    <span className="ip-mark">
                      {s.status === 'running' && <Spinner size={14} />}
                      {s.status === 'done' && <Icon name="check" size={14} strokeWidth={2.2} />}
                      {s.status === 'error' && <Icon name="close" size={14} strokeWidth={2.2} />}
                    </span>
                    <div>
                      <div className="ip-label">{s.label}</div>
                      {s.detail && <div className="ip-detail">{s.detail}</div>}
                    </div>
                  </li>
                ))}
                {installing && progress.length === 0 && <li className="is-running"><span className="ip-mark"><Spinner size={14} /></span><div className="ip-label">Starting…</div></li>}
              </ol>
              {logs.length > 0 && <pre className="install-log">{logs.join('\n')}</pre>}
              {installError && <Alert tone="error">{installError}</Alert>}
              {installError && <StepNav onBack={() => setStep(5)} onNext={install} nextLabel="Retry installation" />}
            </>
          )}

          {step === 7 && summary && (
            <div className="install-done">
              <div className="done-mark"><Icon name="check" size={22} strokeWidth={2} /></div>
              <h2>RonGPT has been installed successfully.</h2>
              <p className="muted">The installer is now locked. Resetting it requires server access (<code>npm run installer:reset</code>).</p>
              <dl className="summary">
                <dt>Application URL</dt><dd><a href={summary.appUrl}>{summary.appUrl}</a></dd>
                <dt>Name</dt><dd>{summary.appName}</dd>
                <dt>Environment</dt><dd>{summary.environment}</dd>
                <dt>Database</dt><dd>{summary.database}</dd>
                <dt>Administrator</dt><dd>{summary.admin}</dd>
                <dt>Storage</dt><dd>{summary.storage}</dd>
                <dt>Language · Theme</dt><dd>{LANG_LABELS[summary.language] || summary.language} · {summary.theme}</dd>
                <dt>Timezone</dt><dd>{summary.timezone}</dd>
                <dt>Version</dt><dd>{summary.version}</dd>
              </dl>
              <Alert tone="info" title="Next step: connect an AI provider">Sign in, then open Settings → AI to add a provider and its models.</Alert>
              <div className="done-actions">
                <Button variant="primary" size="lg" onClick={() => { window.location.href = '/login'; }}>Sign in</Button>
                <Button size="lg" onClick={() => { window.location.href = '/login?next=/admin'; }}>Admin dashboard</Button>
              </div>
              <div className="installer-credit-inline"><span>Developed by Ronyx</span><span className="sep">·</span><span>Powered by Magic Services</span></div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function StepHead({ title, text }) {
  return (
    <div className="step-head">
      <h2>{title}</h2>
      {text && <p>{text}</p>}
    </div>
  );
}

function StepNav({ onBack, onNext, nextLabel = 'Continue', nextDisabled, nextLoading, extra }) {
  return (
    <div className="step-nav">
      {onBack ? <Button variant="ghost" icon="arrowLeft" onClick={onBack}>Back</Button> : <span />}
      <div className="step-nav-right">
        {extra}
        <Button variant="primary" onClick={onNext} disabled={nextDisabled} loading={nextLoading}>{nextLabel}</Button>
      </div>
    </div>
  );
}

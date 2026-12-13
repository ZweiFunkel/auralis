import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from './api.js';
import { useApp, useT, useToast } from './store.js';

const Field = (props) => <input {...props} />;

// ---- Settings > Account: own name, own password, e-mail for automatic reset ----
export function Account() {
  const t = useT();
  const toast = useToast((s) => s.show);
  const [params, setParams] = useSearchParams();
  const [acc, setAcc] = useState(null);
  const [name, setName] = useState('');
  const [pw, setPw] = useState({ current: '', next: '' });
  const [mail, setMail] = useState({ email: '', password: '' });
  const [namePw, setNamePw] = useState('');
  const load = () => api('/account').then((a) => { setAcc(a); setName(a.name); setMail((m) => ({ ...m, email: a.email || '' })); }).catch(() => {});
  useEffect(() => {
    load();
    if (params.get('emailVerified') === '1') { toast(t('emailConfirmedToast')); setParams({}, { replace: true }); }
  }, []);
  const run = async (fn, ok) => { try { await fn(); toast(ok); load(); } catch (e) { toast(e.message); } };
  if (!acc) return null;

  return (
    <>
      <div className="setting col">
        <b>{t('changeName')}</b>
        <Field value={name} onChange={(e) => setName(e.target.value)} autoComplete="username" />
        <Field type="password" placeholder={t('currentPw')} value={namePw} onChange={(e) => setNamePw(e.target.value)} autoComplete="current-password" />
        <button className="btn" disabled={!name || name === acc.name || !namePw} onClick={() => run(async () => { const r = await api('/account/username', { method: 'POST', body: { name, password: namePw } }); useApp.setState((s) => ({ user: { ...s.user, name: r.name } })); setNamePw(''); }, t('saved'))}>{t('save')}</button>
      </div>

      <div className="setting col">
        <b>{t('changePw')}</b>
        <Field type="password" placeholder={t('currentPw')} value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} autoComplete="current-password" />
        <Field type="password" placeholder={t('newPw')} value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} autoComplete="new-password" />
        <button className="btn" disabled={!pw.current || pw.next.length < 10} onClick={() => run(async () => { await api('/account/password', { method: 'POST', body: { current: pw.current, password: pw.next } }); setPw({ current: '', next: '' }); }, t('pwChanged'))}>{t('save')}</button>
      </div>

      <div className="setting col">
        <b>{t('emailTitle')}</b>
        <span className="muted">{t('emailHow')}</span>
        {acc.email && <span className={acc.emailVerified ? 'status requested' : 'status pending'}>{acc.email} · {acc.emailVerified ? t('emailVerified') : t('emailPending')}</span>}
        {!acc.mailReady && <span className="muted">{t('emailNoMail')}</span>}
        <Field type="email" placeholder="name@example.com" value={mail.email} onChange={(e) => setMail({ ...mail, email: e.target.value })} autoComplete="email" />
        <Field type="password" placeholder={t('currentPw')} value={mail.password} onChange={(e) => setMail({ ...mail, password: e.target.value })} autoComplete="current-password" />
        <div className="row-actions">
          <button className="btn primary" disabled={!mail.email || !mail.password} onClick={() => run(async () => { await api('/account/email', { method: 'POST', body: mail }); setMail((m) => ({ ...m, password: '' })); }, t('saved'))}>{t('emailAdd')}</button>
          {acc.email && <button className="btn" onClick={() => run(() => api('/account/email', { method: 'DELETE' }), t('saved'))}>{t('emailRemove')}</button>}
        </div>
      </div>
    </>
  );
}

// ---- Login page: "Forgot password?" ----
export function ForgotLink() {
  const t = useT();
  const [mailReady, setMailReady] = useState(false);
  const [open, setOpen] = useState(false);
  const [id, setId] = useState('');
  const [sent, setSent] = useState(false);
  useEffect(() => { api('/auth/status').then((s) => setMailReady(!!s.mailReady)).catch(() => {}); }, []);
  if (!mailReady) return null;
  if (!open) return <button type="button" className="linklike" onClick={() => setOpen(true)}>{t('forgot')}</button>;
  return (
    <div className="forgot">
      <span className="muted">{t('forgotHow')}</span>
      {sent ? <span className="status requested">{t('forgotSent')}</span> : (
        <>
          <input value={id} onChange={(e) => setId(e.target.value)} placeholder={`${t('username')} / E-Mail`} />
          <button type="button" className="btn" disabled={!id.trim()} onClick={async () => { await api('/auth/forgot', { method: 'POST', body: { identifier: id } }).catch(() => {}); setSent(true); }}>{t('send')}</button>
        </>
      )}
      <button type="button" className="linklike" onClick={() => { setOpen(false); setSent(false); }}>{t('back')}</button>
    </div>
  );
}

// ---- /reset?token=... (opened from the e-mail) ----
export function ResetPage() {
  const t = useT();
  const [params] = useSearchParams();
  const [pw, setPw] = useState('');
  const [state, setState] = useState({ done: false, err: '' });
  return (
    <div className="login">
      <div className="login-card">
        <img src="/icon.svg" width="64" height="64" alt="" />
        <h1>{t('resetTitle')}</h1>
        {state.done ? (
          <>
            <p className="muted">{t('resetDone')}</p>
            <a className="btn primary" href="/">{t('login')}</a>
          </>
        ) : (
          <>
            <input type="password" placeholder={t('newPw')} value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" autoFocus />
            {state.err && <div className="err">{state.err}</div>}
            <button className="btn primary" disabled={pw.length < 10} onClick={async () => {
              try { await api('/auth/reset', { method: 'POST', body: { token: params.get('token'), password: pw } }); setState({ done: true, err: '' }); } catch (e) { setState({ done: false, err: e.message }); }
            }}>{t('save')}</button>
          </>
        )}
      </div>
    </div>
  );
}

// ---- after an admin reset: block the app until a new password is set ----
export function MustChange() {
  const t = useT();
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  return (
    <div className="modal-back" role="dialog" aria-modal="true">
      <div className="login-card">
        <h1>{t('mustChangeTitle')}</h1>
        <p className="muted">{t('mustChangeHow')}</p>
        <input type="password" placeholder={t('newPw')} value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" autoFocus />
        {err && <div className="err">{err}</div>}
        <button className="btn primary" disabled={pw.length < 10} onClick={async () => {
          try { await api('/account/password', { method: 'POST', body: { current: '', password: pw } }); useApp.setState((s) => ({ user: { ...s.user, mustChange: false } })); } catch (e) { setErr(e.message); }
        }}>{t('save')}</button>
      </div>
    </div>
  );
}

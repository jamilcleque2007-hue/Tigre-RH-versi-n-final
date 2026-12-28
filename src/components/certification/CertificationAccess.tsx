import React, { useEffect, useState, type FormEvent } from 'react';
import { ShieldCheck } from 'lucide-react';
import { certificationTokenPattern } from '../../../backend/src/services/certificationPolicy';
import BrandLogo from '../BrandLogo';
import { loginWithUsername, logoutFirebase, subscribeToAuthChanges } from '../../services/firebase/authService';
import type { User } from '../../types';
import { certificationAccessRequest, type AccessGeneration } from './accessRequest';
import ExecutiveCertificationForms, { IdentitySheet, PreviewSheet, type PreviewContent } from './ExecutiveCertificationForms';
import { Action, Badge } from './CertificationUI';
import SupervisorCertificationForm from './SupervisorCertificationForm';

type AccessInfo = { generation: AccessGeneration; kind: 'exam' | 'conformity' | 'certification' };
const processName = { exam: 'Examen', conformity: 'Constancia de conformidad', certification: 'Certificación de role play' };

export default function CertificationAccess({ token }: { token: string }) {
  const [info, setInfo] = useState<AccessInfo>();
  const [profile, setProfile] = useState<User | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [loginError, setLoginError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let current = true;
    if (!certificationTokenPattern.test(token)) {
      setLoadError('El enlace está incompleto o no es válido. Copia la dirección completa desde Enlaces.');
      return;
    }
    certificationAccessRequest<AccessInfo>('/access/metadata', { token })
      .then((value) => { if (current) setInfo(value); })
      .catch((error: Error) => { if (current) setLoadError(error.message); });
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = subscribeToAuthChanges((user) => {
        if (!current) return;
        setProfile(user);
        setAuthChecked(true);
      });
    } catch {
      setAuthChecked(true);
      setLoginError('El inicio de sesión de Tigre RH está temporalmente indisponible.');
    }
    return () => { current = false; unsubscribe?.(); };
  }, [token]);

  const login = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setLoginError('');
    setBusy(true);
    try {
      setProfile(await loginWithUsername(String(form.get('username') || '').trim(), String(form.get('password') || '')));
    } catch (error) {
      setLoginError(error instanceof Error ? error.message : 'No se pudo iniciar sesión.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className={profile ? 'mx-auto max-w-6xl px-4 py-6 sm:px-8 sm:py-10' : 'mx-auto my-8 max-w-2xl rounded-2xl border border-slate-200 bg-white p-5 shadow-xl sm:my-16 sm:p-8'}>
      <AccessHeader onChangeAccount={profile ? () => void logoutFirebase().catch(() => setLoginError('No se pudo cerrar la sesión.')) : undefined} />
      {loadError ? (
        <section className="glass-card rounded-2xl p-5">
          <h1 className="font-bold text-slate-900">Centro de Certificación</h1>
          <p className="mt-2 text-sm text-rose-700" role="alert">{loadError}</p>
        </section>
      ) : !info ? <p role="status" className="text-slate-600">Verificando enlace…</p> : (
        <>
          <AccessDetails kind={info.kind} generation={info.generation} campaign={info.generation.campaign} />
          {loginError && <p role="alert" className="mb-4 rounded-xl bg-rose-50 p-3 text-sm text-rose-800">{loginError}</p>}
          {!authChecked ? <p role="status" className="text-sm text-slate-600">Verificando sesión…</p> : !profile ? (
            <AccessLogin onLogin={login} busy={busy} />
          ) : (
            <React.Fragment key={token + profile.id}>
              {info.kind === 'certification' ? <SupervisorCertificationForm token={token} />
                : <ExecutiveCertificationForms token={token} kind={info.kind} />}
            </React.Fragment>
          )}
        </>
      )}
      <a className="mt-6 block text-center text-xs font-semibold text-slate-500 underline" href="/">Volver al Panel Administrativo de FDR</a>
    </main>
  );
}

function AccessHeader({ onChangeAccount }: { onChangeAccount?: () => void }) {
  return (
    <header className="mb-6 flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-5">
      <BrandLogo />
      {!onChangeAccount && <span className="rounded-full bg-indigo-50 px-3 py-1 text-[10px] font-bold text-indigo-700">CALIDAD &amp; FDR</span>}
      {onChangeAccount && (
        <button type="button" className="rounded-lg border border-slate-200 px-3 py-2 text-sm font-semibold text-slate-700"
          onClick={onChangeAccount}>
          Cambiar de cuenta
        </button>
      )}
    </header>
  );
}

function AccessDetails({ kind, generation, campaign }: {
  kind: AccessInfo['kind']; generation?: AccessGeneration; campaign: string;
}) {
  return (
    <section className="mb-5">
      <div className="flex flex-col items-center gap-2 text-fuchsia-600"><ShieldCheck className="h-9 w-9" /><p className="text-sm font-semibold">Centro de Certificación</p></div>
      <h1 className="mt-2 text-center text-xl font-bold text-slate-900">{processName[kind]}</h1>
      <dl className="mt-5 grid gap-3 rounded-2xl border border-slate-100 bg-slate-50 p-4 text-xs sm:grid-cols-2">
        <div><dt className="text-slate-500">Campaña</dt><dd className="font-semibold">{campaign}</dd></div>
        {generation && <>
          <div><dt className="text-slate-500">Generación</dt><dd className="break-words font-semibold">{generation.code}</dd></div>
          <div><dt className="text-slate-500">Capacitación</dt><dd className="font-semibold">{generation.startDate} · {generation.endDate}</dd></div>
          <div><dt className="text-slate-500">Formador</dt><dd className="font-semibold">{generation.trainerName}</dd></div>
        </>}
      </dl>
    </section>
  );
}

function AccessLogin({ onLogin, busy }: { onLogin?: (event: FormEvent<HTMLFormElement>) => void; busy?: boolean }) {
  return (
    <form className="space-y-4" onSubmit={onLogin ?? ((event) => event.preventDefault())}>
      <h2 className="font-bold text-slate-900">Inicia sesión para continuar</h2>
      <p className="text-sm text-slate-600">Usa la cuenta de Tigre RH vinculada por Formación.</p>
      <label className="block text-sm font-semibold">Usuario<input disabled={!onLogin} name="username" autoComplete="username" className="field-input mt-1" required /></label>
      <label className="block text-sm font-semibold">Contraseña<input type="password" disabled={!onLogin} name="password" autoComplete="current-password" className="field-input mt-1" required /></label>
      <button type="submit" disabled={!onLogin || busy} className="w-full rounded-xl bg-gradient-to-r from-fuchsia-600 to-indigo-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">Ingresar</button>
    </form>
  );
}

export function SupervisorPreview({ generation }: { generation: AccessGeneration }) {
  const [login, setLogin] = useState(false);
  return <>
    <div className="flex flex-wrap items-center gap-2">
      <Badge color="violet">Vista previa</Badge>
      <span className="mr-auto text-xs text-slate-600">Supervisores y ejecutivos de prueba. Las evaluaciones no se guardan.</span>
      <Action primary={login} aria-pressed={login} onClick={() => setLogin(true)}>Ingreso</Action>
      <Action primary={!login} aria-pressed={!login} onClick={() => setLogin(false)}>Formulario</Action>
    </div>
    <section className={login ? 'mx-auto max-w-2xl rounded-2xl border border-slate-200 bg-white p-5 sm:p-8' : 'sm:px-3'}>
      <AccessHeader onChangeAccount={login ? undefined : () => setLogin(true)} />
      <AccessDetails kind="certification" generation={generation} campaign={generation.campaign} />
      {login ? <AccessLogin /> : <SupervisorCertificationForm preview />}
    </section>
  </>;
}

export function ExecutivePreview({ content, campaign, generation }: {
  content: PreviewContent; campaign: string; generation?: AccessGeneration;
}) {
  const [stage, setStage] = useState<'Ingreso' | 'DNI' | 'Formulario'>('Formulario');
  return <>
    <div className="flex flex-wrap items-center gap-2">
      <Badge color="violet">{content.version ? `Versión ${content.version}` : 'Borrador'}</Badge>
      <span className="mr-auto text-xs text-slate-600">Vista previa sin registro de respuestas ni intentos</span>
      {(['Ingreso', 'DNI', 'Formulario'] as const).map(step =>
        <Action key={step} primary={stage === step} aria-pressed={stage === step} onClick={() => setStage(step)}>{step}</Action>)}
    </div>
    {content.kind === 'exam' && !!content.blockers?.length && <details className="rounded-xl bg-amber-50 p-3 text-xs text-amber-900">
      <summary className="cursor-pointer font-semibold">Pendiente de publicación · {content.blockers.length} validaciones</summary>
      <ul className="ml-5 mt-2 list-disc">{content.blockers.map((item, index) => <li key={index}>{item}</li>)}</ul>
    </details>}
    <section className={stage === 'Ingreso' ? 'mx-auto max-w-2xl rounded-2xl border border-slate-200 bg-white p-5 sm:p-8' : 'sm:px-3'}>
      <AccessHeader onChangeAccount={stage !== 'Ingreso' ? () => setStage('Ingreso') : undefined} />
      <AccessDetails kind={content.kind} campaign={campaign} generation={generation} />
      {stage === 'Ingreso' ? <AccessLogin /> : stage === 'DNI' ? <IdentitySheet identify={() => setStage('Formulario')} />
        : <PreviewSheet content={content} />}
    </section>
  </>;
}

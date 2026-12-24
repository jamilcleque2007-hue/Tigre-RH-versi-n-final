import React, { useEffect, useRef, useState, type FormEvent } from 'react';
import type { AssessmentQuestion, ExamAnswers } from '../../../backend/src/services/certificationAssessmentPolicy';
import { certificationAccessRequest, type AccessParticipant } from './accessRequest';

type Question = Omit<AssessmentQuestion, 'key' | 'reviewGuide'>;
interface Attempt {
  id: string;
  version: number;
  number: number;
  questions: Question[];
  answers: ExamAnswers;
  deadlineAt?: string | null;
  submittedAt?: string | null;
  total: number | null;
  status: string;
}
interface Exam {
  participant: AccessParticipant;
  attempt: Attempt | null;
  canStart: boolean;
  settings?: { durationMinutes?: number | null };
  serverNow?: string;
}
interface ConformityResponse {
  coverage: number;
  declaration: string;
  acceptedAt: string;
}
interface Conformity {
  participant: AccessParticipant;
  declaration: { version: number; text: string; topics: string[] };
  response: ConformityResponse | null;
}
const primary = 'rounded-xl bg-indigo-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50';
const errorMessage = (error: unknown) => error instanceof Error ? error.message : 'No se pudo completar la solicitud.';
const serverOffset = (exam: Exam) => exam.serverNow ? Date.parse(exam.serverNow) - Date.now() : 0;

function QuestionInput({ question, value, onChange }: {
  question: Question;
  value: ExamAnswers[string] | undefined;
  onChange: (value: ExamAnswers[string]) => void;
}) {
  const choices = Array.isArray(value) ? value : [];
  if (question.type === 'text') {
    return <textarea className="field-input mt-2" rows={3} maxLength={4000} required={question.required}
      value={typeof value === 'string' ? value : ''} onChange={(event) => onChange(event.target.value)} />;
  }
  const alternatives = question.options.map((option, index) => <option key={index} value={index}>{option}</option>);
  if (question.type === 'dropdown') {
    return (
      <select className="field-input mt-2" required={question.required} value={choices[0] ?? ''}
        onChange={(event) => onChange(event.target.value === '' ? [] : [Number(event.target.value)])}>
        <option value="">Seleccionar</option>{alternatives}
      </select>
    );
  }
  if (question.type === 'grid') {
    return (
      <div className="mt-2 grid gap-2">
        {question.rows.map((row, index) => (
          <label key={index} className="block text-sm text-slate-700">
            {row}
            <select className="field-input mt-1" required={question.required} value={(choices[index] ?? -1) < 0 ? '' : choices[index]}
              onChange={(event) => onChange(question.rows.map((_, rowIndex) => rowIndex === index
                ? (event.target.value === '' ? -1 : Number(event.target.value)) : (choices[rowIndex] ?? -1)))}>
              <option value="">Seleccionar</option>{alternatives}
            </select>
          </label>
        ))}
      </div>
    );
  }
  return (
    <div className="mt-2 grid gap-2">
      {question.options.map((option, index) => (
        <label key={index} className="flex items-start gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm">
          <input className="mt-1" name={question.id} type={question.type === 'multiple' ? 'checkbox' : 'radio'}
            required={question.type === 'single' && question.required} checked={choices.includes(index)}
            onChange={(event) => onChange(question.type === 'single' ? [index] : event.target.checked
              ? [...choices, index] : choices.filter((choice) => choice !== index))} />
          {option}
        </label>
      ))}
    </div>
  );
}

function ExamForm({ initial, path, token, dni }: { initial: Exam; path: string; token: string; dni: string }) {
  const [exam, setExam] = useState(initial);
  const [answers, setAnswers] = useState<ExamAnswers>(initial.attempt?.answers ?? {});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [clock, setClock] = useState(() => Date.now() + serverOffset(initial));
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState(false);
  const expiryChecked = useRef(false);
  const clockOffset = useRef(serverOffset(initial));
  const saveQueue = useRef<Promise<unknown>>(Promise.resolve());
  const attempt = exam.attempt;
  const active = !!attempt && !attempt.submittedAt;
  const deadline = active && attempt.deadlineAt ? new Date(attempt.deadlineAt).getTime() : null;
  const remaining = deadline === null ? null : Math.max(0, Math.ceil((deadline - clock) / 1000));

  useEffect(() => {
    if (!active || deadline === null) return;
    const interval = window.setInterval(() => setClock(Date.now() + clockOffset.current), 1000);
    return () => window.clearInterval(interval);
  }, [active, deadline]);

  useEffect(() => {
    if (!active || remaining !== 0 || expiryChecked.current) return;
    expiryChecked.current = true;
    void saveQueue.current
      .catch(() => undefined)
      .then(() => certificationAccessRequest<Exam>(path, { token, dni }))
      .then((value) => {
        clockOffset.current = serverOffset(value);
        setClock(Date.now() + clockOffset.current);
        expiryChecked.current = Boolean(value.attempt?.submittedAt);
        setExam(value);
        setDirty(false);
      })
      .catch((error) => setError(errorMessage(error)));
  }, [active, dni, path, remaining, token]);

  useEffect(() => {
    if (!attempt || !active || !dirty || busy || remaining === 0) return;
    let current = true;
    const timer = window.setTimeout(() => {
      const pending = saveQueue.current.catch(() => undefined).then(() =>
        certificationAccessRequest(`${path}/attempts/${attempt.id}/draft`, { token, dni, method: 'PUT', body: { answers } }));
      saveQueue.current = pending;
      void pending.then(() => {
        if (current) { setSaved(true); setDirty(false); setError(''); }
      }).catch((error) => { if (current) setError(errorMessage(error)); });
    }, 700);
    return () => { current = false; window.clearTimeout(timer); };
  }, [active, answers, attempt, busy, dirty, dni, path, remaining === 0, token]);

  const start = async () => {
    setBusy(true);
    setError('');
    try {
      const value = await certificationAccessRequest<Exam>(`${path}/start`, { token, dni, method: 'POST' });
      expiryChecked.current = false;
      clockOffset.current = serverOffset(value);
      setClock(Date.now() + clockOffset.current);
      setExam(value);
      setAnswers(value.attempt?.answers ?? {});
      setDirty(false);
      setSaved(false);
    } catch (error) { setError(errorMessage(error)); }
    finally { setBusy(false); }
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!attempt || !active || busy || remaining === 0) return;
    setBusy(true);
    setError('');
    try {
      await saveQueue.current.catch(() => undefined);
      const result = await certificationAccessRequest<Attempt>(`${path}/attempts/${attempt.id}/submit`, { token, dni, method: 'POST', body: { answers } });
      setExam((previous) => ({ ...previous, attempt: result, canStart: false }));
      setDirty(false);
    } catch (error) { setError(errorMessage(error)); }
    finally { setBusy(false); }
  };

  return (
    <section className="glass-card space-y-4 rounded-2xl p-5 sm:p-6">
      <h2 className="text-lg font-bold text-slate-900">{exam.participant.name}</h2>
      {error && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
      {attempt?.submittedAt && (
        <p className="rounded-lg bg-indigo-50 p-3 text-sm font-semibold text-indigo-950">
          Intento {attempt.number} · {attempt.status}{attempt.total !== null && ` · ${attempt.total}/20`}
        </p>
      )}
      {!active && exam.canStart && (
        <>
          {exam.settings?.durationMinutes && <p className="text-sm text-slate-600">Duración de la evaluación · {exam.settings.durationMinutes} minutos.</p>}
          <button type="button" className={primary} disabled={busy} onClick={() => void start()}>
            {attempt ? 'Iniciar recuperación' : 'Iniciar evaluación'}
          </button>
        </>
      )}
      {!active && !exam.canStart && !attempt && <p className="text-sm text-slate-600">La evaluación todavía no está disponible para esta inscripción.</p>}
      {attempt && active && (
        <form className="space-y-4" onSubmit={submit}>
          <div className="flex flex-wrap justify-between gap-2 text-sm text-slate-600">
            <span>Intento {attempt.number} · Versión {attempt.version}</span>
            {remaining !== null && <span className="font-semibold tabular-nums">
              Tiempo restante · {Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, '0')}
            </span>}
          </div>
          {attempt.questions.map((question, index) => (
            <fieldset key={question.id} disabled={busy || remaining === 0} className="rounded-xl border border-slate-200 p-3">
              <legend className="px-1 font-semibold text-slate-900">{index + 1}. {question.prompt}{question.required ? ' *' : ''}</legend>
              <p className="text-xs text-slate-500">{question.points} {question.points === 1 ? 'punto' : 'puntos'}</p>
              <QuestionInput question={question} value={answers[question.id]} onChange={(value) => {
                setAnswers((previous) => ({ ...previous, [question.id]: value }));
                setDirty(true);
                setSaved(false);
              }} />
            </fieldset>
          ))}
          <p role="status" className="text-xs text-slate-600">{remaining === 0 ? 'Tiempo cumplido. Consultando el resultado…' : saved ? 'Borrador guardado.' : dirty ? 'Cambios pendientes de guardar.' : ''}</p>
          <button type="submit" className={primary} disabled={busy || remaining === 0}>Enviar evaluación</button>
        </form>
      )}
    </section>
  );
}

const receptionOptions = ['Completo', 'Parcial', 'No recibido'] as const;
const decisions = ['Conforme', 'Con observaciones', 'No conforme'] as const;

function ConformityForm({ initial, path, token, dni }: { initial: Conformity; path: string; token: string; dni: string }) {
  const [response, setResponse] = useState(initial.response);
  const [answers, setAnswers] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError('');
    setBusy(true);
    try {
      const value = await certificationAccessRequest<ConformityResponse>(path, { token, dni, method: 'POST', body: {
        version: initial.declaration.version, answers, declaration: form.get('declaration'), observations: form.get('observations'),
      } });
      setResponse(value);
    } catch (error) { setError(errorMessage(error)); }
    finally { setBusy(false); }
  };

  return (
    <section className="glass-card space-y-4 rounded-2xl p-5 sm:p-6">
      <h2 className="text-lg font-bold text-slate-900">{initial.participant.name}</h2>
      {error && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
      {response ? (
        <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm font-semibold text-emerald-900">
          Declaración registrada · {response.declaration} · {response.coverage} % de temas completos
        </p>
      ) : (
        <form className="space-y-4" onSubmit={submit}>
          <div className="grid gap-3">
            {initial.declaration.topics.map((topic, index) => (
              <label key={index} className="grid items-center gap-2 rounded-lg border border-slate-200 p-3 text-sm md:grid-cols-[1fr_12rem]">
                <span className="font-semibold">{topic}</span>
                <select className="field-input" required value={answers[index] ?? ''} onChange={(event) => {
                  const value = event.target.value;
                  setAnswers((previous) => initial.declaration.topics.map((_, item) => item === index ? value : previous[item] || ''));
                }}>
                  <option value="">Seleccionar</option>
                  {receptionOptions.map((value) => <option key={value}>{value}</option>)}
                </select>
              </label>
            ))}
          </div>
          <div className="rounded-xl bg-slate-50 p-4">
            <h3 className="font-bold text-slate-900">Declaración jurada de conformidad</h3>
            <p className="mt-2 whitespace-pre-wrap text-sm text-slate-700">{initial.declaration.text}</p>
          </div>
          <label className="block text-sm font-semibold">Declaración
            <select name="declaration" className="field-input mt-1" required>
              <option value="">Seleccionar</option>
              {decisions.map((value) => <option key={value}>{value}</option>)}
            </select>
          </label>
          <label className="block text-sm font-semibold">Observaciones
            <textarea name="observations" className="field-input mt-1" rows={4} maxLength={5000} />
          </label>
          <button type="submit" className={primary} disabled={busy}>Registrar declaración</button>
        </form>
      )}
    </section>
  );
}

export default function ExecutiveCertificationForms({ kind, token }: { kind: 'exam' | 'conformity'; token: string }) {
  const [dni, setDni] = useState('');
  const [identity, setIdentity] = useState<{ dni: string; form: Exam | Conformity }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const path = `/public/${kind}`;
  const identify = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      const document = dni.trim();
      const form = await certificationAccessRequest<Exam | Conformity>(path, { token, dni: document });
      setIdentity({ dni: document, form });
    } catch (error) { setError(errorMessage(error)); }
    finally { setBusy(false); }
  };
  if (identity) {
    return kind === 'exam' ? <ExamForm initial={identity.form as Exam} path={path} token={token} dni={identity.dni} />
      : <ConformityForm initial={identity.form as Conformity} path={path} token={token} dni={identity.dni} />;
  }
  return (
    <form onSubmit={identify} className="space-y-4">
      <h2 className="font-bold text-slate-900">Valida tu inscripción</h2>
      {error && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
      <label className="block text-sm font-semibold">Ingresa tu DNI <span className="text-rose-600">*</span>
        <input placeholder="Escribe tu número de documento de identidad…" name="dni" inputMode="numeric" autoComplete="off" pattern="[0-9]{1,8}" maxLength={8} className="field-input mt-1"
          value={dni} onChange={(event) => setDni(event.target.value)} required />
      </label>
      <button type="submit" className={primary + " w-full bg-gradient-to-r from-fuchsia-600 to-indigo-600"} disabled={busy}>Validar registro y continuar</button>
    </form>
  );
}

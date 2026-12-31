import React, { useEffect, useRef, useState, type FormEvent } from 'react';
import type { AssessmentQuestion, ExamAnswers } from '../../../backend/src/services/certificationAssessmentPolicy';
import { examLabel, type ExamDetails, type ExamOption } from '../../../backend/src/services/examTypes';
import { QuestionMaterial } from './QuestionMaterial';
import { input, Field } from './CertificationUI';
import { answerLabels, decisions } from './conformityOptions';
import { certificationAccessRequest, type AccessParticipant } from './accessRequest';

type Question = Omit<AssessmentQuestion, 'key' | 'reviewGuide' | 'reinforcement'>;
export type Declaration = { version: number | null; text: string; topics: string[]; commonCount: number };
export type PreviewContent =
  | { kind: 'exam'; details?: ExamDetails; exams?: ExamOption[]; version: number | null; questions: Question[]; settings?: Exam['settings']; blockers?: string[] }
  | ({ kind: 'conformity' } & Declaration);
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
  details: ExamDetails;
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
  declaration: Declaration;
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

export function ExamIntro({ details }: { details: ExamDetails }) {
  return <div className="space-y-2 break-words">
    <h3 className="text-base font-bold text-violet-800">{details.title}</h3>
    {details.description && <p className="whitespace-pre-wrap text-sm text-slate-700">{details.description}</p>}
    {details.image && <img className="mx-auto max-h-96 max-w-full rounded-xl object-contain" src={details.image} alt="Imagen del examen" />}
    {details.link && /^https?:\/\//i.test(details.link) && <a href={details.link} target="_blank" rel="noopener noreferrer"
      className="inline-block text-sm font-semibold text-indigo-700 underline">Abrir enlace adjunto</a>}
    <p className="text-xs text-slate-600">Nota mínima aprobatoria · 16/20</p>
  </div>;
}

function ExamChooser({ options, path, token, dni }: { options: ExamOption[]; path: string; token: string; dni: string }) {
  const [examId, setExamId] = useState('');
  const [exam, setExam] = useState<Exam>();
  const [locked, setLocked] = useState(false);
  const [error, setError] = useState('');
  const choose = async (id: string) => {
    setError('');
    setExamId(id);
    setExam(undefined);
    if (!id) return;
    setLocked(true);
    try {
      const selected = await certificationAccessRequest<Exam>(path + '?examId=' + id, { token, dni });
      setExam(selected);
      setLocked(!!selected.attempt && !selected.attempt.submittedAt);
    } catch (failure) {
      setExamId('');
      setLocked(false);
      setError(errorMessage(failure));
    }
  };
  if (!options.length) return <p>No hay exámenes publicados para esta campaña.</p>;
  return <div className="space-y-4">
    <Field label="Selecciona el examen que vas a rendir">
      <select className={input} value={examId} disabled={locked} onChange={event => void choose(event.target.value)}>
        <option value="">Selecciona un examen</option>
        {options.map(item => <option key={item.id} value={item.id}>{examLabel(item.id, item.title)}</option>)}
      </select>
    </Field>
    {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
    {locked && !exam && <p role="status">Cargando examen…</p>}
    {exam && <ExamForm initial={exam} path={path} token={token} dni={dni} examId={examId} onLock={setLocked} />}
  </div>;
}

function ExamForm({ initial, path, token, dni, examId, onLock }: {
  initial: Exam; path: string; token: string; dni: string; examId: string; onLock: (locked: boolean) => void;
}) {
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
  useEffect(() => onLock(active || busy), [active, busy, onLock]);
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
      .then(() => certificationAccessRequest<Exam>(path + '?examId=' + examId, { token, dni }))
      .then((value) => {
        clockOffset.current = serverOffset(value);
        setClock(Date.now() + clockOffset.current);
        expiryChecked.current = Boolean(value.attempt?.submittedAt);
        setExam(value);
        setDirty(false);
      })
      .catch((error) => setError(errorMessage(error)));
  }, [active, dni, examId, path, remaining, token]);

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
      const value = await certificationAccessRequest<Exam>(`${path}/start?examId=${examId}`, { token, dni, method: 'POST' });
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
      <ExamIntro details={exam.details} />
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
        <ExamSheet questions={attempt.questions} answers={answers} version={attempt.version} number={attempt.number}
          remaining={remaining} saved={saved} dirty={dirty} busy={busy} onSubmit={submit} onChange={(id, value) => {
            setAnswers((previous) => ({ ...previous, [id]: value }));
            setDirty(true);
            setSaved(false);
          }} />
      )}
    </section>
  );
}

function ExamSheet({ questions, answers, version, number = 1, remaining = null, saved, dirty, busy, onChange, onSubmit }: {
  questions: Question[]; answers: ExamAnswers; version: number | null; number?: number; remaining?: number | null;
  saved?: boolean; dirty?: boolean; busy?: boolean;
  onChange: (id: string, value: ExamAnswers[string]) => void;
  onSubmit?: (event: FormEvent<HTMLFormElement>) => void;
}) {
  return (
    <form className="space-y-4" onSubmit={onSubmit ?? ((event) => event.preventDefault())}>
      <div className="flex flex-wrap justify-between gap-2 text-sm text-slate-600">
        <span>Intento {number} · {version === null ? 'Borrador' : 'Versión ' + version}</span>
        {remaining !== null && <span className="font-semibold tabular-nums">
          Tiempo restante · {Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, '0')}
        </span>}
      </div>
      {questions.map((question, index) => (
        <fieldset key={question.id} disabled={busy || remaining === 0} className="rounded-xl border border-slate-200 p-3">
          <legend className="px-1 font-semibold text-slate-900">{index + 1}. {question.prompt.replace(/^\d+\.\s+(?=¿)/, '') || (question.image ? 'Pregunta con imagen' : 'Pregunta sin enunciado')}{question.required ? ' *' : ''}</legend>
          <p className="text-xs text-slate-500">{question.points} {question.points === 1 ? 'punto' : 'puntos'}</p>
          <QuestionMaterial image={question.image} link={question.link} />
          <QuestionInput question={question} value={answers[question.id]} onChange={(value) => onChange(question.id, value)} />
        </fieldset>
      ))}
      <p role="status" className="text-xs text-slate-600">{remaining === 0 ? 'Tiempo cumplido. Consultando el resultado…' : saved ? 'Borrador guardado.' : dirty ? 'Cambios pendientes de guardar.' : ''}</p>
      <button type="submit" className={primary} disabled={!onSubmit || busy || remaining === 0}>Enviar evaluación</button>
    </form>
  );
}

export function PreviewSheet({ content }: { content: PreviewContent }) {
  const [answers, setAnswers] = useState<ExamAnswers>({});
  return <section className="glass-card space-y-4 rounded-2xl p-5 sm:p-6">
    <h2 className="text-lg font-bold text-slate-900">Postulante de prueba</h2>
    {content.kind === 'exam' && content.details && <ExamIntro details={content.details} />}
    {content.kind === 'conformity' ? <DeclarationSheet declaration={content} />
      : content.questions.length ? <ExamSheet questions={content.questions} version={content.version} answers={answers}
        remaining={content.settings?.durationMinutes ? content.settings.durationMinutes * 60 : null}
        onChange={(id, value) => setAnswers(previous => ({ ...previous, [id]: value }))} />
      : <p>No hay preguntas configuradas.</p>}
  </section>;
}

function ConformityForm({ initial, path, token, dni }: { initial: Conformity; path: string; token: string; dni: string }) {
  const [response, setResponse] = useState(initial.response);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (form: FormData, answers: string[]) => {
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
        <DeclarationSheet declaration={initial.declaration} onSubmit={submit} busy={busy} />
      )}
    </section>
  );
}

function DeclarationSheet({ declaration, onSubmit, busy }: {
  declaration: Declaration; busy?: boolean; onSubmit?: (form: FormData, answers: string[]) => void;
}) {
  const [answers, setAnswers] = useState<string[]>([]);
  return (
    <form className="space-y-4" onSubmit={(event) => {
      event.preventDefault();
      onSubmit?.(new FormData(event.currentTarget), answers);
    }}>
      <div className="grid gap-3">
        {declaration.topics.map((topic, index) => (
          <React.Fragment key={index}>
            {index === 0 && declaration.commonCount > 0 && <h3 className="font-bold text-slate-900">Ítems laborales comunes</h3>}
            {index === declaration.commonCount && <h3 className="font-bold text-slate-900">Temario de la campaña</h3>}
            <label className="grid items-center gap-2 rounded-lg border border-slate-200 p-3 text-sm lg:grid-cols-[1fr_20rem]">
              <span className="font-semibold">{topic}</span>
              <select className="field-input" required value={answers[index] ?? ''} onChange={(event) => {
                const value = event.target.value;
                setAnswers((previous) => declaration.topics.map((_, item) => item === index ? value : previous[item] || ''));
              }}>
                <option value="">Seleccionar</option>
                {Object.entries(answerLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
          </React.Fragment>
        ))}
      </div>
      <div className="rounded-xl bg-slate-50 p-4">
        <h3 className="font-bold text-slate-900">Declaración jurada de conformidad</h3>
        <p className="mt-2 whitespace-pre-wrap text-sm text-slate-700">{declaration.text}</p>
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
      <button type="submit" className={primary} disabled={!onSubmit || busy}>Registrar declaración</button>
    </form>
  );
}

export default function ExecutiveCertificationForms({ kind, token }: { kind: 'exam' | 'conformity'; token: string }) {
  const [identity, setIdentity] = useState<{ dni: string; form: ExamOption[] | Conformity }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const path = `/public/${kind}`;
  const identify = async (document: string) => {
    setError('');
    setBusy(true);
    try {
      const form = await certificationAccessRequest<ExamOption[] | Conformity>(kind === 'exam' ? path + '/options' : path, { token, dni: document });
      setIdentity({ dni: document, form });
    } catch (error) { setError(errorMessage(error)); }
    finally { setBusy(false); }
  };
  if (identity) {
    return Array.isArray(identity.form) ? <ExamChooser options={identity.form} path={path} token={token} dni={identity.dni} />
      : <ConformityForm initial={identity.form} path={path} token={token} dni={identity.dni} />;
  }
  return <IdentitySheet identify={identify} busy={busy} error={error} />;
}

export function IdentitySheet({ identify, busy, error }: {
  identify: (document: string) => void; busy?: boolean; error?: string;
}) {
  const [dni, setDni] = useState('');
  return (
    <form onSubmit={(event) => { event.preventDefault(); identify(dni.trim()); }} className="space-y-4">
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

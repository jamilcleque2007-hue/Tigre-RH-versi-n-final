import { Fragment, useEffect, useState } from 'react';
import { certificationRubric } from '../../../backend/src/services/certificationPolicy';
import { certificationApi, type CertificationSummary, type Generation, type Participant, type Permissions } from './certificationApi';
import { Action, Badge, Empty, Field, formatTime, input, Modal, Notice } from './CertificationUI';
import type { Question } from './CertificationEvaluations';
import { QuestionMaterial } from './QuestionMaterial';
import { GenerationSummary } from './CertificationActions';

export const criterionNames = certificationRubric.map(({ item }) => item);

interface ExamAttempt {
  title: string;
  examId: string;
  id: string;
  version: number;
  number: number;
  questions: (Omit<Question, 'key'> & { earned?: number | null })[];
  answers: Record<string, string | number[]>;
  startedAt?: string;
  deadlineAt?: string;
  submittedAt?: string;
  total?: number | null;
  status?: string;
}
interface ConformityRecord {
  version: number; answers: Record<string, string> | string[]; declaration: string; observations?: string;
  coverage: number; acceptedAt?: string; text: string; topics: string[];
}
interface HistoricalRecord {
  origin: string; occurredOn: string; content: { score?: number; maxScore?: number; detail?: unknown };
  importedAt: string;
}
interface HistoryEntry {
  generation: Generation; participant: Participant;
  examAttempts?: ExamAttempt[]; attempts?: ExamAttempt[];
  conformities?: ConformityRecord[]; conformity?: ConformityRecord | null;
  certifications?: CertificationSummary[]; historical?: HistoricalRecord[];
}
const scoresLabel = (value?: number | null) => value == null ? 'Pendiente' : `${value} de 20`;

function readableAnswer(question: ExamAttempt['questions'][number], answer?: string | number[]) {
  if (typeof answer === 'string') return answer || 'Sin respuesta';
  if (!Array.isArray(answer) || !answer.length) return 'Sin respuesta';
  return answer.map((index, row) => {
    const selected = question.options[index] ?? 'Sin respuesta';
    return question.type === 'grid' && question.rows[row] ? `${question.rows[row]} · ${selected}` : selected;
  }).join(' / ');
}

function ManualReview({ attempt, onSubmit, busy }: {
  attempt: ExamAttempt; onSubmit: (scores: Record<string, number>, comment: string) => Promise<void>; busy: boolean;
}) {
  const [scores, setScores] = useState<Record<string, number>>({});
  const [comment, setComment] = useState('');
  const manualQuestions = (attempt.questions || []).filter((q) => q.earned === null);
  if (!manualQuestions.length || !attempt.submittedAt || attempt.total != null) return null;
  return <form className="space-y-2 rounded-lg bg-violet-50 p-3" onSubmit={(event) => { event.preventDefault(); void onSubmit(scores, comment.trim()); }}>
    <h4 className="text-sm font-semibold">Calificación manual</h4>
    {manualQuestions.map((q) => <Fragment key={q.id}><Field label={`${q.prompt || 'Pregunta con imagen'} · máximo ${q.points}`}>
      {q.reviewGuide && <span className="block text-xs text-slate-700">{q.reviewGuide}</span>}
      <input required className={input} min="0" max={q.points} step="0.01" type="number" value={scores[q.id] ?? ''} onChange={(event) => {
        const value = event.target.value;
        setScores((old) => {
          if (value === '') {
            const { [q.id]: _removed, ...remaining } = old;
            return remaining;
          }
          return { ...old, [q.id]: Number(value) };
        });
      }} />
    </Field></Fragment>)}
    <Field label="Comentario de la revisión"><textarea required className={input} value={comment} onChange={(event) => setComment(event.target.value)} /></Field>
    <Action type="submit" primary disabled={busy || !comment.trim() || Object.keys(scores).length !== manualQuestions.length}>Guardar calificación</Action>
  </form>;
}

function Recovery({ participant, busy, onSubmit }: {
  participant: Participant; busy: boolean; onSubmit: (participant: Participant, reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState('');
  return <details className="rounded-lg border border-slate-200 p-2.5">
    <summary className="cursor-pointer text-sm font-semibold text-violet-800">Autorizar recuperación</summary>
    <form className="mt-2 space-y-2" onSubmit={(event) => { event.preventDefault(); void onSubmit(participant, reason.trim()); }}>
      <Field label="Motivo"><textarea required className={input} value={reason} onChange={(event) => setReason(event.target.value)} /></Field>
      <Action type="submit" primary disabled={busy || !reason.trim()}>Confirmar recuperación</Action>
    </form>
  </details>;
}

export default function CertificationHistory({ person, permissions, onClose, onChange }: {
  person: Participant; permissions: Permissions; onClose: () => void; onChange: () => void;
}) {
  const [entries, setEntries] = useState<HistoryEntry[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const historyPath = `/participants/${encodeURIComponent(person.id)}/history?generationId=${encodeURIComponent(person.generationId)}`;
  useEffect(() => {
    let active = true;
    certificationApi<{ history: HistoryEntry[] }>(historyPath).then((result) => {
      if (active) setEntries(result.history);
    }).catch((failure: Error) => { if (active) setError(failure.message); });
    return () => { active = false; };
  }, [historyPath]);
  const update = async (path: string, body: unknown, done: string) => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await certificationApi(path, body);
      const refreshed = await certificationApi<{ history: HistoryEntry[] }>(historyPath);
      setEntries(refreshed.history);
      setMessage(done);
      onChange();
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'No se pudo guardar la actualización.'); }
    finally { setBusy(false); }
  };
  return <Modal title={`Ficha · ${person.name}`} wide onClose={onClose}>
    <p className="text-sm text-slate-600"><b>DNI {person.dni}</b>{[person.city, person.profile, person.phone, person.coordinator].filter(Boolean).map((value, index) => <span key={index}> · {value}</span>)}</p>
    <Notice error message={error} /><Notice message={message} />
    {!entries && !error && <p role="status" className="text-sm text-slate-600">Cargando historial…</p>}
    {entries?.length === 0 && <Empty>Sin historial disponible para esta inscripción.</Empty>}
    {entries?.map((entry) => {
      const attempts = entry.examAttempts || entry.attempts || [];
      const conformities = entry.conformities || (entry.conformity ? [entry.conformity] : []);
      const certifications = entry.certifications || (entry.participant.certification ? [entry.participant.certification] : []);
      const historic = entry.historical || [];
      return <article key={entry.generation.id + entry.participant.id} className="space-y-4 rounded-xl border border-slate-200 p-3 sm:p-4">
        <GenerationSummary generation={entry.generation} />
        {!entry.participant.current && <Badge>Inscripción histórica</Badge>}
        <section className="space-y-2">
          <h3 className="text-sm font-bold">Evaluaciones</h3>
          {!attempts.length && !historic.length && <p className="text-sm text-slate-500">Aún no se registra un examen.</p>}
          {attempts.map((attempt) => <details key={attempt.id} className="space-y-2 rounded-xl border border-slate-200 p-3">
            <summary className="cursor-pointer text-sm font-medium text-violet-900">
              {attempt.title} · Intento {attempt.number} · Versión {attempt.version} · {scoresLabel(attempt.total)} · {formatTime(attempt.submittedAt || attempt.startedAt)}
            </summary>
            {attempt.status && <p className="text-xs text-slate-600">{attempt.status}</p>}
            {attempt.submittedAt && (attempt.questions || []).map((question) => <div key={question.id} className="border-t border-slate-100 pt-2 text-xs">
              <p className="font-semibold">{question.prompt || 'Pregunta con imagen'}</p>
              <QuestionMaterial image={question.image} link={question.link} />
              <p className="mt-1">{readableAnswer(question, attempt.answers?.[question.id])}</p>
              <p className="text-slate-600">{question.earned == null ? 'Pendiente de calificación' : `${question.earned} de ${question.points} puntos`}</p>
              {question.earned != null && question.earned < question.points && question.reinforcement && <p className="font-medium text-amber-900">Reforzar {question.reinforcement}</p>}
            </div>)}
            {permissions.editExams && <ManualReview attempt={attempt} busy={busy} onSubmit={(scores, comment) =>
              update(`/attempts/${encodeURIComponent(attempt.id)}/review`, { scores, comment }, 'Calificación guardada.')} />}
            {permissions.manageLinks && entry.participant.current && attempt.total != null && !attempts.some(other => other.examId === attempt.examId && other.number > attempt.number) && <Recovery participant={entry.participant} busy={busy} onSubmit={(item, reason) =>
              update(`/enrollments/${encodeURIComponent(item.id)}/recovery?examId=${attempt.examId}`, { generationId: item.generationId, reason }, 'Recuperación autorizada.')} />}
          </details>)}
          {historic.map((record, index) => <div key={record.origin + index} className="rounded-xl border border-slate-200 p-2.5 text-sm">
            <p className="font-medium">{record.origin} · {record.occurredOn}</p>
            <p className="text-xs text-slate-600">{record.content.score ?? 'Sin nota'}{record.content.maxScore != null ? ` de ${record.content.maxScore}` : ''} · Importado {formatTime(record.importedAt)}</p>
            {record.content.detail != null && <p className="whitespace-pre-wrap break-words text-xs">{typeof record.content.detail === 'string' ? record.content.detail : JSON.stringify(record.content.detail)}</p>}
          </div>)}
        </section>
        <section className="space-y-2">
          <h3 className="text-sm font-bold">Conformidades</h3>
          {!conformities.length && <p className="text-sm text-slate-500">Pendiente de declaración.</p>}
          {conformities.map((record, index) => <div key={record.version + '-' + index} className="space-y-2 rounded-xl border border-slate-200 p-3 text-sm">
            <div className="flex flex-wrap items-center gap-2"><Badge color={record.declaration === 'Conforme' ? 'emerald' : 'amber'}>{record.declaration}</Badge>
              <span>{record.coverage} % de temas completos · {formatTime(record.acceptedAt)}</span></div>
            <ul className="divide-y divide-slate-100">{(record.topics || []).map((topic, i) => {
              const answer = Array.isArray(record.answers) ? record.answers[i] : record.answers?.[topic] ?? record.answers?.[String(i)];
              const complete = answer?.toLowerCase() === 'completa' || answer?.toLowerCase() === 'completo';
              return <li className={`flex flex-wrap justify-between gap-2 py-1.5 text-xs ${complete ? 'text-slate-600' : 'text-amber-950'}`} key={topic}><span>{topic}</span><b>{answer || 'Sin detalle'}</b></li>;
            })}</ul>
            {record.observations && <p className="whitespace-pre-wrap text-xs">Observaciones · {record.observations}</p>}
            {record.text && <details className="text-xs"><summary className="cursor-pointer text-violet-800">Declaración aceptada · versión {record.version}</summary><p className="mt-1 whitespace-pre-wrap">{record.text}</p></details>}
          </div>)}
        </section>
        <section className="space-y-2">
          <h3 className="text-sm font-bold">Certificaciones de role play</h3>
          {!certifications.length && <p className="text-sm text-slate-500">Pendiente de evaluación.</p>}
          {certifications.map((result, index) => <div key={result.completedAt + '-' + index} className="space-y-2 rounded-xl border border-slate-200 p-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <Badge color={result.status === 'Certificado' ? 'emerald' : 'amber'}>{result.status}</Badge><strong>{result.score} de 20 · {result.percent} %</strong>
            </div>
            <p className="text-xs text-slate-600">{result.supervisorName || 'Supervisor'} · {formatTime(result.completedAt)}</p>
            <ul className="divide-y divide-slate-100">{(result.scores || []).map((score, item) => <li key={item} className="flex justify-between gap-2 py-1 text-xs">
              <span>{criterionNames[item]}</span><b className="shrink-0">{score} de 5</b>
            </li>)}</ul>
            {result.feedback && <p className="whitespace-pre-wrap text-xs">Feedback · {result.feedback}</p>}
          </div>)}
        </section>
      </article>;
    })}
  </Modal>;
}

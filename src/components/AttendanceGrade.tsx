import { useState } from 'react';
import { examLabel, examResult, minimumExamScore, type ExamOption, type ExamGrade } from '../../backend/src/services/examTypes';
import { saveExamGrade, type GradeUpdate } from '../services/operationService';
import type { Participant } from '../types';

type GradeEdit = { score?: string; observation?: string };
type PendingGrade = GradeEdit & { participantId: string; examId: string };

function savedGrades(participant: Participant): Record<string, ExamGrade> {
  return participant.evaluaciones ?? {
    theory1: { score: participant.evaluacion_nota ?? null, observation: participant.observacion_evaluacion || '' },
  };
}

export function useGradeDrafts(onSaved: (id: string, update: GradeUpdate) => void) {
  const [pending, setPending] = useState<PendingGrade[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const edit = (participant: Participant, examId: string, changes: GradeEdit | null) => {
    setError('');
    setMessage('');
    setPending(current => {
      const other = current.filter(item => item.participantId !== participant.id || item.examId !== examId);
      if (!changes) return other;
      const previous = current.find(item => item.participantId === participant.id && item.examId === examId);
      const draft = { participantId: participant.id, examId, ...previous, ...changes };
      const saved = savedGrades(participant)[examId];
      if (draft.score === String(saved?.score ?? '')) delete draft.score;
      if (draft.observation === (saved?.observation ?? '')) delete draft.observation;
      return draft.score === undefined && draft.observation === undefined ? other : [...other, draft];
    });
  };

  const save = async (participants: Participant[], exams: ExamOption[], canEdit: (person: Participant) => boolean) => {
    if (busy || !pending.length) return;
    setBusy(true);
    setError('');
    let label = '';
    try {
      const people = new Map(participants.map(person => [person.id, person]));
      const entries = pending.map(draft => {
        const person = people.get(draft.participantId);
        const exam = exams.find(item => item.id === draft.examId);
        label = [person?.nombres, person?.apellidos, examLabel(draft.examId, exam?.title)].filter(Boolean).join(' ');
        if (!person || !exam || !canEdit(person)) throw new Error('Revisa la asistencia y los permisos para calificar.');
        if (draft.score !== undefined && savedGrades(person)[draft.examId]?.attemptId) {
          throw new Error('Ya hay una nota automática. Descarta el cambio manual.');
        }
        const raw = draft.score?.trim().replace(',', '.');
        const score = raw === undefined ? undefined : raw === '' ? null : Number(raw);
        if (raw && (!/^\d{1,2}(?:\.\d{1,2})?$/.test(raw) || Number(raw) > 20)) {
          throw new Error('Ingresa una nota de 0 a 20 con hasta dos decimales.');
        }
        return { person, draft, label, patch: { score, observation: draft.observation?.trim() } };
      });
      // Save in order so the latest server response includes all grades for the same person.
      for (const entry of entries) {
        label = entry.label;
        const result = await saveExamGrade(entry.person, entry.draft.examId, entry.patch);
        onSaved(entry.person.id, result);
        setPending(current => current.filter(item => item !== entry.draft));
      }
      setMessage(entries.length === 1 ? 'Nota de examen guardada.' : entries.length + ' notas de examen guardadas.');
    } catch (failure) {
      setError(label + ' · ' + (failure instanceof Error ? failure.message : 'No se pudo guardar la nota.'));
    } finally { setBusy(false); }
  };
  return { pending, busy, error, message, edit, save };
}

export default function AttendanceGrade({ participant, exams, editable, drafts }: {
  participant: Participant; exams: ExamOption[]; editable: boolean; drafts: ReturnType<typeof useGradeDrafts>;
}) {
  const [selected, setSelected] = useState('');
  const grades = savedGrades(participant);
  const { average, failed } = examResult(participant);
  const pending = drafts.pending.filter(item => item.participantId === participant.id);
  const examId = selected || pending[0]?.examId || exams.find(item => grades[item.id]?.score != null)?.id || '';
  const draft = pending.find(item => item.examId === examId);
  const grade = grades[examId];
  const score = grade?.score ?? null;
  const edit = (changes: GradeEdit | null) => drafts.edit(participant, examId, changes);

  return <div className="flex flex-col items-center gap-1.5 py-1">
    <select aria-label="Examen para calificar" disabled={drafts.busy} className="w-48 rounded-lg border border-slate-200 bg-white p-1.5 text-xs"
      value={examId} onChange={event => setSelected(event.target.value)}>
      <option value="" disabled>Selecciona un examen</option>
      {exams.map(item => <option key={item.id} value={item.id}>
        {examLabel(item.id, item.title)}{pending.some(change => change.examId === item.id) ? ' · Sin guardar'
          : grades[item.id]?.score != null ? ' · ' + grades[item.id].score + '/20' : ''}
      </option>)}
    </select>
    {examId && <>
      <input aria-label="Nota del examen" inputMode="decimal" type="text"
        value={grade?.attemptId ? score ?? '' : draft?.score ?? score ?? ''} disabled={!editable || !!grade?.attemptId || drafts.busy} placeholder="0-20"
        className="w-20 rounded-lg border border-slate-200 bg-white px-2 py-1 text-center text-xs font-black disabled:bg-slate-100"
        onChange={event => edit({ score: event.target.value })} />
      {score != null && draft?.score === undefined && <span className={'text-[10px] font-bold ' + (score >= minimumExamScore ? 'text-emerald-700' : 'text-rose-700')}>
        {score >= minimumExamScore ? 'Aprobado' : 'Desaprobado'}{grade?.attemptId && ' · Automática'}
      </span>}
      <textarea value={draft?.observation ?? grade?.observation ?? ''}
        aria-label="Observación del examen" maxLength={3000} disabled={!editable || drafts.busy} rows={2}
        onChange={event => edit({ observation: event.target.value })}
        className="w-44 resize-none rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] disabled:bg-slate-100" placeholder="Observación" />
      {draft && <span className="text-[10px] font-semibold text-amber-700">Sin guardar · <button type="button"
        disabled={drafts.busy} className="underline" onClick={() => edit(null)}>Descartar</button></span>}
    </>}
    <span className="text-[10px] text-slate-600">
      {failed ? <strong className="block text-rose-700">No puede continuar · Examen desaprobado</strong>
        : average != null && <strong>Promedio {average}/20 · </strong>}
      Mínimo {minimumExamScore} por examen
    </span>
  </div>;
}

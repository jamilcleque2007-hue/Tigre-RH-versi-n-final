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

  const approved = score != null && score >= minimumExamScore;
  return <div className="mx-auto grid max-w-sm gap-1.5 text-left">
    <div className="grid grid-cols-[minmax(0,1fr)_4.5rem] items-center gap-2">
      <select aria-label="Examen para calificar" disabled={drafts.busy}
        title={exams.find(item => item.id === examId)?.title}
        className="h-9 w-full min-w-0 truncate rounded-lg border border-slate-200 bg-white px-2 text-xs font-medium text-slate-800"
        value={examId} onChange={event => setSelected(event.target.value)}>
        <option value="" disabled>Elegir examen</option>
        {exams.map(item => <option key={item.id} value={item.id}>
          {examLabel(item.id, item.title)}{pending.some(change => change.examId === item.id) ? ' · Sin guardar'
            : item.id !== examId && grades[item.id]?.score != null ? ' · ' + grades[item.id].score + '/20' : ''}
        </option>)}
      </select>
      <label className="flex h-9 items-center rounded-lg border border-slate-200 bg-white px-1.5 text-xs focus-within:border-indigo-500">
        <input aria-label="Nota del examen" inputMode="decimal" type="text"
          value={grade?.attemptId ? score ?? '' : draft?.score ?? score ?? ''} disabled={!examId || !editable || !!grade?.attemptId || drafts.busy}
          placeholder="—" className="w-full min-w-0 bg-transparent p-0 text-center font-bold tabular-nums text-slate-900 focus-visible:shadow-none"
          onChange={event => edit({ score: event.target.value })} />
        <span className="text-slate-500">/20</span>
      </label>
    </div>
    {examId && <>
      <div className="flex flex-wrap items-center justify-between gap-1 text-[11px]">
        {draft ? <span className="font-semibold text-amber-700">Sin guardar · <button type="button"
          disabled={drafts.busy} className="underline" onClick={() => edit(null)}>Descartar</button></span>
          : score == null ? <span className="text-slate-500">Sin nota</span>
          : <span className={'rounded-md px-2 py-0.5 font-semibold ' + (approved ? 'bg-emerald-50 text-emerald-800' : 'bg-rose-50 text-rose-800')}>
            {approved ? 'Aprobado' : 'Desaprobado'}{grade?.attemptId && ' · Automática'}
          </span>}
        {failed ? <strong className="text-rose-700">No puede continuar</strong>
          : average != null && <span className="text-slate-600">Promedio <strong>{average}/20</strong></span>}
      </div>
      <textarea value={draft?.observation ?? grade?.observation ?? ''}
        aria-label="Observación del examen" maxLength={3000} disabled={!editable || drafts.busy} rows={1}
        onChange={event => edit({ observation: event.target.value })}
        className="w-full resize-y rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-600 focus:min-h-16 disabled:bg-slate-50"
        placeholder="Observación" />
    </>}
  </div>;
}

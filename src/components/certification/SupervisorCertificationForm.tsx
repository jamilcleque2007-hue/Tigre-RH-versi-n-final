import React, { useEffect, useState, type FormEvent } from 'react';
import { certificationRubric, certificationScore } from '../../../backend/src/services/certificationPolicy';
import { certificationAccessRequest, type AccessParticipant } from './accessRequest';

interface Supervisor { id: string; name: string }
interface Result { scores: number[]; score: number; status: string; feedback: string }
type Participant = AccessParticipant & { certification?: Result | null };

const previewSupervisors = [
  { id: 'demo-a', name: 'Supervisor de prueba A' },
  { id: 'demo-b', name: 'Supervisor de prueba B' },
];
const previewPeople: Record<string, Participant[]> = {
  'demo-a': [
    { id: 'demo-1', name: 'Ejecutivo de prueba 1', dni: '00000001', profile: 'Ejecutivo comercial' },
    { id: 'demo-2', name: 'Ejecutivo de prueba 2', dni: '00000002', profile: 'Ejecutivo comercial' },
  ],
  'demo-b': [
    { id: 'demo-3', name: 'Ejecutivo de prueba 3', dni: '00000003', profile: 'Ejecutivo comercial' },
  ],
};

type SupervisorFormProps = { token: string; preview?: false } | { preview: true; token?: never };

export default function SupervisorCertificationForm({ token, preview }: SupervisorFormProps) {
  const [supervisors, setSupervisors] = useState<Supervisor[] | undefined>(preview ? previewSupervisors : undefined);
  const [supervisorId, setSupervisorId] = useState(preview ? previewSupervisors[0].id : '');
  const [people, setPeople] = useState<Participant[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [scores, setScores] = useState<number[]>([]);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [loadingQueue, setLoadingQueue] = useState(false);

  useEffect(() => {
    if (preview) return;
    let current = true;
    certificationAccessRequest<{ supervisors: Supervisor[] }>('/access/supervisors', { token })
      .then(({ supervisors }) => {
        if (!current) return;
        setSupervisors(supervisors);
        if (supervisors.length === 1) setSupervisorId(supervisors[0].id);
      })
      .catch((error: Error) => { if (current) setError(error.message); });
    return () => { current = false; };
  }, [token, preview]);

  const selectParticipant = (participant?: Participant) => {
    setSelectedId(participant?.id ?? '');
    setScores(participant?.certification?.scores ?? []);
    setFeedback(participant?.certification?.feedback ?? '');
  };

  useEffect(() => {
    if (!supervisorId) return;
    if (preview) {
      const participants = previewPeople[supervisorId];
      setPeople(participants);
      selectParticipant(participants[0]);
      return;
    }
    let current = true;
    setError('');
    setNotice('');
    setPeople([]);
    setLoadingQueue(true);
    certificationAccessRequest<{ participants: Participant[] }>(`/access/supervisor?supervisorId=${encodeURIComponent(supervisorId)}`, { token })
      .then(({ participants }) => {
        if (!current) return;
        setPeople(participants);
        selectParticipant(participants.find((item) => !item.certification) ?? participants[0]);
      })
      .catch((error: Error) => { if (current) setError(error.message); })
      .finally(() => { if (current) setLoadingQueue(false); });
    return () => { current = false; };
  }, [supervisorId, token, preview]);

  const selected = people.find((item) => item.id === selectedId);
  const done = people.filter((item) => item.certification).length;
  const full = certificationRubric.every((_, index) => Number.isInteger(scores[index]) && scores[index] >= 1 && scores[index] <= 5);
  const total = scores.reduce((sum, value) => sum + (value || 0), 0);
  const result = full ? (total >= 16 ? 'Certificado' : total >= 12 ? 'Requiere refuerzo' : 'No certificado') : 'Sin completar';
  const scoreValid = full && certificationScore(scores, feedback) !== null;

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (preview || !selected || busy || !scoreValid || selected.certification) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const { certification } = await certificationAccessRequest<{ certification: Result }>('/access/supervisor/result', {
        token, method: 'POST', body: { supervisorId, participantId: selected.id, scores, feedback: feedback.trim() },
      });
      const updated = people.map((person) => person.id === selected.id ? { ...person, certification } : person);
      setPeople(updated);
      setNotice(`Evaluación guardada para ${selected.name}. ${certification.score}/20 · ${certification.status}.`);
      selectParticipant(updated.find((person) => !person.certification) ?? updated.find((person) => person.id === selected.id));
    } catch (error) {
      setError(error instanceof Error ? error.message : 'No se pudo guardar la evaluación.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {error && <p role="alert" className="mb-4 rounded-xl bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
      {supervisors && supervisors.length === 0 && <p className="text-sm text-slate-600">La cuenta no tiene una asignación vigente en esta campaña.</p>}
      {!!supervisors?.length && (
        <label className="glass-card mb-4 block rounded-2xl p-4 text-sm font-semibold">
          Supervisor evaluador
          <select className="field-input mt-1" value={supervisorId} onChange={(event) => setSupervisorId(event.target.value)} disabled={busy}>
            <option value="">Seleccionar supervisor</option>
            {supervisors.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
      )}
      {notice && <p role="status" className="mb-4 rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</p>}
      {loadingQueue && <p role="status" className="text-sm text-slate-600">Cargando ejecutivos asignados…</p>}
      {supervisorId && !loadingQueue && (
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(230px,1fr)_2fr]">
          <section className="glass-card rounded-2xl p-4">
            <h2 className="font-bold text-slate-900">Mis ejecutivos</h2>
            <p className="my-2 text-xs text-slate-600">{done} de {people.length} evaluados · {people.length - done} pendientes</p>
            {people.length > 0 && <progress className="mb-3 w-full accent-indigo-700" aria-label="Avance de evaluación" value={done} max={people.length} />}
            {people.length === 0 ? <p className="text-sm text-slate-500">No hay ejecutivos asignados.</p> : (
              <div className="grid gap-2">
                {people.map((person) => (
                  <button key={person.id} type="button" aria-pressed={person.id === selectedId} disabled={busy}
                    onClick={() => selectParticipant(person)}
                    className="rounded-lg border border-slate-200 p-3 text-left text-sm hover:bg-indigo-50 aria-pressed:border-indigo-300 aria-pressed:bg-indigo-50">
                    <span className="block font-semibold text-slate-900">{person.name}</span>
                    <span className="text-xs text-slate-600">{person.certification?.status || 'Pendiente'}{person.certification && ` · ${person.certification.score}/20`}</span>
                  </button>
                ))}
              </div>
            )}
          </section>
          {selected && (
            <form onSubmit={save} className="glass-card space-y-4 rounded-2xl p-4 sm:p-6">
              <h2 className="text-lg font-bold text-slate-900">{selected.name}</h2>
              <p className="text-xs text-slate-600">{[selected.dni, selected.city, selected.profile, selected.phone, selected.coordinator].filter(Boolean).join(' · ')}</p>
              <p className="text-xs text-slate-600">1 Crítico · 2 Bajo · 3 Aceptable · 4 Bueno · 5 Excelente</p>
              {certificationRubric.map((criterion, index) => (
                <fieldset key={criterion.item} className="rounded-xl border border-slate-200 p-3" disabled={busy || !!selected.certification}>
                  <legend className="px-1 text-sm font-semibold">{criterion.item}</legend>
                  <p className="text-sm text-slate-600">{criterion.description}</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {[1, 2, 3, 4, 5].map((value) => (
                      <label key={value} className="flex min-w-12 items-center justify-center gap-1 rounded-lg border border-slate-200 px-2 py-2 text-sm has-checked:border-indigo-300 has-checked:bg-indigo-50">
                        <input type="radio" name={`criterion-${index}`} value={value} checked={scores[index] === value}
                          required onChange={() => setScores((previous) => Array.from({ length: certificationRubric.length }, (_, item) => item === index ? value : previous[item] || 0))} />
                        {value}
                      </label>
                    ))}
                  </div>
                </fieldset>
              ))}
              <div aria-live="polite" className="rounded-xl bg-indigo-50 p-3 text-sm font-semibold text-indigo-900">
                {full ? `${total}/20 · ${total * 5} % · ${result}` : 'Califica los cuatro criterios para obtener el resultado.'}
              </div>
              <label className="block text-sm font-semibold">Retroalimentación{full && total < 16 ? ' · obligatoria' : ''}
                <textarea className="field-input mt-1" rows={3} value={feedback} onChange={(event) => setFeedback(event.target.value)}
                  readOnly={!!selected.certification} maxLength={4000} required={full && total < 16} />
                {full && total < 16 && !selected.certification && (
                  <span className="mt-1 block text-xs font-normal text-slate-600">Describe el punto a reforzar con al menos 5 letras o números.</span>
                )}
              </label>
              {!selected.certification && (
                <button type="submit" className="rounded-xl bg-indigo-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
                  disabled={preview || busy || !scoreValid}>
                  {busy ? 'Guardando…' : 'Guardar evaluación'}
                </button>
              )}
            </form>
          )}
        </div>
      )}
    </>
  );
}

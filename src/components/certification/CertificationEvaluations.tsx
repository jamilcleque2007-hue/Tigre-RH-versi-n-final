import { Fragment, useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Copy, Pencil, Plus, Trash2 } from 'lucide-react';
import { examLabel, type ExamDetails, type ExamOption } from '../../../backend/src/services/examTypes';
import { ImageField, QuestionMaterial } from './QuestionMaterial';
import { ExamIntro } from './ExecutiveCertificationForms';
import { ExecutivePreview } from './CertificationAccess';
import { certificationApi } from './certificationApi';
import { Action, Badge, card, Empty, Field, formatTime, input, Modal, Notice } from './CertificationUI';

export type QuestionType = 'single' | 'multiple' | 'dropdown' | 'grid' | 'text';
export interface Question {
  image?: string; link?: string;
  id: string; prompt: string; type: QuestionType; required: boolean; options: string[]; rows: string[];
  key: number[] | null; points: number; reinforcement: string; reviewGuide: string;
}
export interface Settings {
  confirmed: boolean; passingScore: number | null; durationMinutes: number | null;
  randomize: boolean; showScore: boolean; allowRecovery: boolean;
}
interface Draft extends ExamDetails { questions: Question[]; settings: Settings }
interface Bank {
  exams: ExamOption[];
  draft: Draft; revision: number; versions: { version: number; publishedAt: string }[];
  blockers: string[]; canEdit: boolean; canConfigure: boolean;
}

const kinds: Record<QuestionType, string> = {
  single: 'Opción única', multiple: 'Opción múltiple', dropdown: 'Desplegable', grid: 'Cuadrícula', text: 'Texto',
};
const newQuestion = (): Question => ({ id: crypto.randomUUID(), prompt: '', type: 'single', required: true,
  options: ['', ''], rows: [], key: null, points: 0, reinforcement: '', reviewGuide: '' });

function KeyFields({ question, onChange }: { question: Question; onChange: (key: number[] | null) => void }) {
  if (question.type === 'text') return null;
  if (question.type === 'multiple') return <fieldset className="space-y-1">
    <legend className="text-xs font-medium text-slate-600">Alternativas correctas</legend>
    {question.options.map((option, index) => <label key={index} className="flex items-start gap-2 text-sm">
      <input className="mt-1 accent-violet-700" type="checkbox" checked={question.key?.includes(index) || false}
        onChange={(event) => onChange(event.target.checked ? [...(question.key || []), index] : (question.key || []).filter((x) => x !== index))} />
      {option || `Alternativa ${index + 1}`}
    </label>)}
  </fieldset>;
  const items = question.type === 'grid' ? question.rows : ['Alternativa correcta'];
  return <div className="grid gap-2 sm:grid-cols-2">
    {items.map((label, row) => <Fragment key={row}><Field label={label || `Fila ${row + 1}`}>
      <select className={input} value={question.key?.[row] != null && question.key[row] >= 0 ? question.key[row] : ''}
        onChange={(event) => {
          const key = items.map((_, i) => question.key?.[i] ?? -1);
          key[row] = event.target.value === '' ? -1 : Number(event.target.value);
          onChange(key.every((item) => item === -1) ? null : key);
        }}>
        <option value="">Sin clave</option>
        {question.options.map((option, index) => <option value={index} key={index}>{option || `Alternativa ${index + 1}`}</option>)}
      </select>
    </Field></Fragment>)}
  </div>;
}

export function QuestionPreview({ question, index }: { question: Omit<Question, 'key' | 'reinforcement' | 'reviewGuide'>; index: number }) {
  return <fieldset className="space-y-2 rounded-xl border border-slate-200 p-3">
    <legend className="px-1 text-sm font-semibold">{index + 1}. {question.prompt || (question.image ? 'Pregunta con imagen' : 'Pregunta sin enunciado')}</legend>
    <p className="text-xs text-slate-500">{question.points} puntos{question.required ? ' · Obligatoria' : ''}</p>
    <QuestionMaterial image={question.image} link={question.link} />
    {question.type === 'text' ? <textarea aria-label="Respuesta de texto" className={input} rows={2} /> :
      question.type === 'dropdown' ? <select aria-label="Selecciona una alternativa" className={input}><option>Seleccionar</option>{question.options.map((o, i) => <option key={i}>{o}</option>)}</select> :
      (question.type === 'grid' ? question.rows : ['']).map((row, rowIndex) => <div key={rowIndex} className="space-y-1">
        {row && <p className="text-sm font-medium">{row}</p>}
        {question.options.map((option, i) => <label key={i} className="flex items-start gap-2 text-sm">
          <input name={`preview-${index}-${rowIndex}`} type={question.type === 'multiple' ? 'checkbox' : 'radio'} className="mt-1 accent-violet-700" />{option}
        </label>)}
      </div>)}
  </fieldset>;
}

export default function CertificationEvaluations({ campaigns, writable, canManage, onChange }: { campaigns: string[]; writable: boolean; canManage: boolean; onChange: () => void }) {
  const [campaign, setCampaign] = useState('');
  const [selection, setSelection] = useState<{ campaign: string; id: string }>();
  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [bank, setBank] = useState<Bank>();
  const [draft, setDraft] = useState<Draft>();
  const [selected, setSelected] = useState(0);
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const activeCampaign = campaigns.includes(campaign) ? campaign : campaigns[0];
  const examId = selection?.campaign === activeCampaign ? selection.id : 'theory1';
  const query = '?examId=' + encodeURIComponent(examId);
  const basePath = `/banks/${encodeURIComponent(activeCampaign || '')}`;
  const panelPath = basePath + query;
  useEffect(() => {
    if (!activeCampaign) return;
    let active = true;
    setBank(undefined);
    setDraft(undefined);
    setSelected(0);
    setCreating(false);
    setNewTitle('');
    setMessage('');
    setError('');
    certificationApi<Bank>(panelPath).then((result) => {
      if (active) { setBank(result); setDraft(result.draft); }
    }).catch((failure: Error) => { if (active) setError(failure.message); });
    return () => { active = false; };
  }, [activeCampaign, panelPath]);
  if (!activeCampaign) return <Empty>No hay bancos de evaluación en tu alcance.</Empty>;

  const canEdit = writable && bank?.canEdit;
  const canConfigure = canManage && bank?.canConfigure;
  const dirty = JSON.stringify(draft) !== JSON.stringify(bank?.draft);
  const question = draft?.questions[selected];
  const patchQuestion = (changes: Partial<Question>) => setDraft((current) => current && ({
    ...current,
    questions: current.questions.map((item, index) => index === selected ? { ...item, ...changes } : item),
  }));
  const editQuestions = (questions: Question[], next: number) => {
    setDraft((current) => current && ({ ...current, questions }));
    setSelected(next);
  };
  const changeOrder = (increment: number) => {
    if (!draft || !question) return;
    const next = selected + increment;
    const items = [...draft.questions];
    [items[selected], items[next]] = [items[next], items[selected]];
    editQuestions(items, next);
  };
  const patchSettings = (changes: Partial<Settings>) => setDraft((current) => current && ({
    ...current, settings: { ...current.settings, ...changes },
  }));
  const addExam = async () => {
    setBusy(true);
    setError('');
    try {
      const { id } = await certificationApi<{ id: string }>(basePath, { title: newTitle.trim() });
      setSelection({ campaign: activeCampaign, id });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'No se pudo crear el examen.');
    } finally { setBusy(false); }
  };
  const save = async (publish: boolean) => {
    if (!bank || !draft) return;
    const invalid = draft.questions.findIndex(item => item.link && !/^https?:\/\/\S+$/i.test(item.link));
    if (invalid >= 0) {
      setSelected(invalid);
      return setError('Revisa el enlace de la pregunta ' + (invalid + 1) + '. Usa http o https.');
    }
    if (draft.questions.reduce((sum, item) => sum + (item.image?.length ?? 0), draft.image?.length ?? 0) > 10000000) {
      return setError('Reduce el tamaño de las imágenes del examen antes de guardar.');
    }
    if (draft.title !== undefined && !draft.title.trim()) return setError('Escribe el título del examen.');
    setBusy(true);
    setError('');
    setMessage('');
    try {
      if (publish) {
        await certificationApi(basePath + '/publish' + query, { revision: bank.revision });
      }
      const result = publish ? await certificationApi<Bank>(panelPath)
        : await certificationApi<Bank>(panelPath, { revision: bank.revision, draft }, 'PUT');
      setBank(result);
      setDraft(result.draft);
      setMessage(publish ? 'Se publicó una nueva versión del examen.' : 'Se guardó el borrador.');
      if (publish) onChange();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'No se pudo guardar la evaluación.');
    } finally { setBusy(false); }
  };

  return <section className={`${card} space-y-4`}>
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div><h2 className="text-base font-bold">Bancos de preguntas</h2><p className="mt-1 text-xs text-slate-600">Contenido y versiones por campaña</p></div>
      <Field label="Campaña" className="w-full sm:w-72"><select value={activeCampaign} className={input} disabled={busy}
        onChange={(event) => {
          if (!dirty || window.confirm('¿Cambiar de campaña y descartar la edición sin guardar?')) setCampaign(event.target.value);
        }}>{campaigns.map((name) => <option key={name}>{name}</option>)}</select></Field>
    </div>
    <Notice message={error} error />
    <Notice message={message} />
    {!bank || !draft ? (error ? null : <p role="status" className="text-sm text-slate-600">Cargando evaluación…</p>) : <>
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Examen" className="min-w-52 flex-1">
          <select className={input} value={examId} disabled={busy} onChange={event => {
            if (!dirty || window.confirm('¿Cambiar de examen y descartar la edición sin guardar?')) {
              setSelection({ campaign: activeCampaign, id: event.target.value });
            }
          }}>
            {bank.exams.map(item => <option key={item.id} value={item.id}>{examLabel(item.id, item.title)}</option>)}
          </select>
        </Field>
        {canEdit && <Action disabled={busy || dirty} title={dirty ? 'Guarda el borrador primero' : undefined} onClick={() => setCreating(!creating)}>
          <Plus size={16} />Agregar examen
        </Action>}
      </div>
      {creating && canEdit && <div className="flex flex-wrap items-end gap-2 rounded-xl bg-slate-50 p-3">
        <Field className="flex-1" label="Título del nuevo examen"><input className={input} maxLength={160} value={newTitle} onChange={e => setNewTitle(e.target.value)} /></Field>
        <Action primary disabled={busy || dirty || !newTitle.trim()} onClick={() => void addExam()}>Crear examen</Action>
        <Action disabled={busy} onClick={() => setCreating(false)}>Cancelar</Action>
      </div>}
      <fieldset disabled={!canEdit || busy} className="space-y-3 rounded-xl border border-slate-200 p-3">
        <legend className="px-1 text-sm font-bold">Presentación del examen</legend>
        <p className="text-xs text-slate-600">El ejecutivo verá el título y la descripción antes de iniciar el examen.</p>
        <Field label="Título"><input className={input} maxLength={160} value={draft.title ?? examLabel(examId)}
          onChange={e => setDraft({ ...draft, title: e.target.value })} /></Field>
        <Field label="Descripción"><textarea className={input} maxLength={3000} rows={2} value={draft.description ?? ''}
          onChange={e => setDraft({ ...draft, description: e.target.value })} /></Field>
      </fieldset>
      <div className="flex flex-wrap items-center gap-2">
        <Badge color="amber">Borrador</Badge>
        <span className="text-sm">{draft.questions.length} preguntas · {draft.questions.reduce((sum, q) => sum + q.points, 0)} de 20 puntos</span>
        {bank.versions.length > 0 && <span className="text-xs text-slate-500">Versión {bank.versions[0].version} publicada {formatTime(bank.versions[0].publishedAt)}</span>}
      </div>
      {bank.blockers.length > 0 && <details open={bank.blockers.length <= 5} className="rounded-xl bg-amber-50 p-3 text-xs text-amber-950">
        <summary className="cursor-pointer font-semibold">Pendientes para publicar ({bank.blockers.length})</summary>
        <ul className="mt-2 list-inside list-disc space-y-1">{bank.blockers.map((item) => <li key={item}>{item}</li>)}</ul>
      </details>}
      <div className="grid items-start gap-4 xl:grid-cols-[16rem_1fr]">
        <nav aria-label="Preguntas del borrador" className="max-h-[38rem] space-y-1 overflow-y-auto rounded-xl border border-slate-200 p-2">
          {draft.questions.length === 0 && <Empty>Sin preguntas cargadas.</Empty>}
          {draft.questions.map((item, i) => <button type="button" key={item.id} disabled={busy} aria-current={selected === i ? 'true' : undefined}
            className={`block w-full rounded-lg px-3 py-2 text-left text-xs ${selected === i ? 'bg-violet-100 font-semibold text-violet-900' : 'hover:bg-slate-50'}`}
            title={canEdit ? `Editar pregunta ${i + 1} y su respuesta` : undefined}
            onClick={() => setSelected(i)}>
            {canEdit && <Pencil className="mr-1 inline-block h-3.5 w-3.5 text-violet-700" />}
            {i + 1}. {item.prompt || (item.image ? 'Pregunta con imagen' : 'Sin enunciado')}
          </button>)}
          {canEdit && <Action className="w-full" disabled={busy} onClick={() => editQuestions([...draft.questions, newQuestion()], draft.questions.length)}>
            <Plus className="h-4 w-4" /> Agregar pregunta
          </Action>}
        </nav>
        {question && <fieldset disabled={!canEdit || busy} className="min-w-0 space-y-3 rounded-xl border border-slate-200 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">Pregunta {selected + 1}</h3>
            {canEdit && <div className="flex flex-wrap gap-1">
              <Action aria-label="Mover arriba" disabled={selected === 0} onClick={() => changeOrder(-1)}><ArrowUp className="h-4 w-4" /></Action>
              <Action aria-label="Mover abajo" disabled={selected === draft.questions.length - 1} onClick={() => changeOrder(1)}><ArrowDown className="h-4 w-4" /></Action>
              <Action aria-label="Duplicar pregunta" onClick={() => editQuestions([...draft.questions, { ...structuredClone(question), id: crypto.randomUUID() }], draft.questions.length)}><Copy className="h-4 w-4" /></Action>
              <Action aria-label="Retirar pregunta" onClick={() => editQuestions(draft.questions.filter((_, i) => i !== selected), Math.max(0, selected - 1))}><Trash2 className="h-4 w-4" /></Action>
            </div>}
          </div>
          <div key={question.id} className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
            <Field label="Enunciado"><textarea className={input} rows={3} placeholder="Escribe la pregunta o agrega una imagen" value={question.prompt} onChange={(event) => patchQuestion({ prompt: event.target.value })} /></Field>
            {canEdit ? <ImageField label="Agregar imagen" value={question.image} onBusy={setBusy}
              onChange={image => patchQuestion({ image })} /> : <QuestionMaterial image={question.image} />}
            <Field label="Enlace del caso"><input type="url" maxLength={2048} className={input} placeholder="https://"
              value={question.link ?? ''} onChange={event => patchQuestion({ link: event.target.value.trim() })} /></Field>
            {question.link && <QuestionMaterial link={question.link} />}
          </div>
          {(draft.image || draft.link) && <div className="space-y-2 rounded-lg bg-slate-50 p-3 text-xs">
            <p>Material guardado en la versión anterior del examen</p>
            <QuestionMaterial image={draft.image} link={draft.link} />
            {canEdit && question && <Action disabled={!!((draft.image && question.image) || (draft.link && question.link))}
              onClick={() => setDraft({ ...draft, image: undefined, link: undefined, questions: draft.questions.map(item =>
                item.id === question.id ? { ...item, image: draft.image || item.image, link: draft.link || item.link } : item) })}>
              Mover a la pregunta {selected + 1}
            </Action>}
          </div>}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Tipo de respuesta"><select className={input} value={question.type} onChange={(event) => patchQuestion({ type: event.target.value as QuestionType, key: null })}>
              {Object.entries(kinds).map(([type, label]) => <option value={type} key={type}>{label}</option>)}
            </select></Field>
            <Field label="Puntos"><input className={input} type="number" min="0" max="20" step="0.01" value={question.points} onChange={(event) => patchQuestion({ points: Number(event.target.value) })} /></Field>
          </div>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-violet-700" checked={question.required} onChange={(event) => patchQuestion({ required: event.target.checked })} /> Respuesta obligatoria</label>
          <Field label="Tema de refuerzo"><input className={input} value={question.reinforcement} onChange={(event) => patchQuestion({ reinforcement: event.target.value })} /></Field>
          {question.type === 'text' ? <Field label="Guía de revisión manual"><textarea className={input} value={question.reviewGuide} onChange={(event) => patchQuestion({ reviewGuide: event.target.value })} /></Field> : <>
            {question.type === 'grid' && <Field label="Filas, una por línea"><textarea className={input} value={question.rows.join('\n')} onChange={(event) => patchQuestion({ rows: event.target.value.split('\n'), key: null })} /></Field>}
            <Field label="Alternativas, una por línea"><textarea className={input} rows={4} value={question.options.join('\n')} onChange={(event) => patchQuestion({ options: event.target.value.split('\n'), key: null })} /></Field>
            {canEdit && <KeyFields question={question} onChange={(key) => patchQuestion({ key })} />}
          </>}
        </fieldset>}
      </div>
      {canConfigure && <fieldset disabled={busy} className="space-y-3 rounded-xl border border-slate-200 p-3">
        <legend className="px-1 text-sm font-bold">Configuración del examen</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Puntaje mínimo de aprobación sobre 20"><input className={input} readOnly value={16} /></Field>
          <Field label="Duración en minutos, opcional"><input className={input} type="number" min="1" value={draft.settings.durationMinutes ?? ''} onChange={(event) => patchSettings({ durationMinutes: event.target.value === '' ? null : Number(event.target.value) })} /></Field>
        </div>
        <div className="flex flex-wrap gap-4">
          {([
            ['randomize', 'Orden aleatorio'], ['showScore', 'Mostrar nota al finalizar'],
            ['allowRecovery', 'Permitir recuperación autorizada'], ['confirmed', 'Confirmar la configuración'],
          ] as const).map(([key, label]) => <label key={key} className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="accent-violet-700" checked={draft.settings[key]} onChange={(event) => patchSettings({ [key]: event.target.checked })} /> {label}
          </label>)}
        </div>
      </fieldset>}
      <div className="flex flex-wrap gap-2">
        <Action disabled={!draft.questions.length} onClick={() => setPreview(true)}>Vista previa</Action>
        {(canEdit || canConfigure) && <Action primary disabled={busy || !dirty} onClick={() => void save(false)}>Guardar borrador</Action>}
        {canConfigure && <Action disabled={busy || dirty || bank.blockers.length > 0} onClick={() => void save(true)}>Publicar contenido</Action>}
      </div>
      {preview && <Modal title={`Vista previa · ${activeCampaign}`} onClose={() => setPreview(false)}>
        {canManage
          ? <ExecutivePreview campaign={activeCampaign} content={{ kind: 'exam', details: { ...draft, title: draft.title || examLabel(examId) }, version: null, questions: draft.questions, settings: draft.settings }} />
          : <>
            <ExamIntro details={{ ...draft, title: draft.title || examLabel(examId) }} />
            {draft.questions.map((q, index) => <Fragment key={q.id}><QuestionPreview question={q} index={index} /></Fragment>)}
          </>}
      </Modal>}
    </>}
  </section>;
}

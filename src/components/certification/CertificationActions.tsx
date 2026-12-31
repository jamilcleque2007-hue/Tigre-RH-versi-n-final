import { Fragment, useEffect, useState } from 'react';
import { ClipboardCheck, Copy, ExternalLink, Eye, Pencil, UserCheck } from 'lucide-react';
import { examLabel } from '../../../backend/src/services/examTypes';
import { certificationScore } from '../../../backend/src/services/certificationPolicy';
import { certificationApi } from './certificationApi';
import type { CertificationKind, Generation, Participant, Supervisor, Workspace } from './certificationApi';
import { certificationStatus, ratio, ResultBadge } from './CertificationDashboard';
import { QuestionPreview, type Question } from './CertificationEvaluations';
import { ExecutivePreview, SupervisorPreview } from './CertificationAccess';
import type { Declaration, PreviewContent } from './ExecutiveCertificationForms';
import { answerLabels } from './conformityOptions';
import { Action, Badge, card, Empty, Field, formatDay, formatTime, input, Modal, Notice } from './CertificationUI';

const processes: Record<CertificationKind, string> = { exam: 'Examen', conformity: 'Constancia', certification: 'Certificación' };
const hasResult = (person: Participant, process: CertificationKind) =>
  process === 'exam' ? Boolean(person.exam?.completedAt) : process === 'conformity' ? Boolean(person.conformity) : Boolean(person.certification);

export function GenerationSummary({ generation }: { generation: Generation }) {
  return <div className="min-w-0">
    <div className="flex flex-wrap items-center gap-2"><h3 className="font-semibold text-slate-900">{generation.campaign}</h3><Badge color="violet">{generation.code}</Badge></div>
    <p className="mt-1 text-xs text-slate-600">{formatDay(generation.startDate)} al {formatDay(generation.endDate)} · {generation.trainerName || 'Formador sin asignar'}</p>
    {generation.activeReplacement && <p className="mt-1 text-xs text-violet-800">Sustitución de {generation.activeReplacement.trainerName} hasta {formatTime(generation.activeReplacement.endsAt)}</p>}
  </div>;
}

type NoticeHandler = (text: string, error?: boolean) => void;
type Mutate = (path: string, body: unknown, message: string) => Promise<boolean>;
type MutationProps = { onClose: () => void; mutate: Mutate; busy: boolean; error: string };

type LinkPreviewContent = { version?: number | null; text?: string; topics?: string[];
  questions?: Omit<Question, 'key' | 'reinforcement' | 'reviewGuide'>[]; criteria?: Workspace['criteria'] };

function LinkPreview({ group, process }: { group: Generation; process: CertificationKind }) {
  const [content, setContent] = useState<LinkPreviewContent>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    certificationApi<LinkPreviewContent>(`/links/${encodeURIComponent(group.id)}/${process}/preview`).then((data) => {
      if (active) setContent(data);
    }).catch((failure: Error) => { if (active) setError(failure.message); });
    return () => { active = false; };
  }, [group.id, process]);
  return <div className="space-y-3">
    <Notice message={error} error />
    {!content && !error && <p role="status" className="text-sm text-slate-600">Cargando vista previa…</p>}
    {content && <>
      {process !== 'certification' && <Badge color="violet">{content.version ? `Versión ${content.version}` : 'Borrador'}</Badge>}
      {content.questions?.map((question, index) => <Fragment key={question.id}><QuestionPreview question={question} index={index} /></Fragment>)}
      {content.questions?.length === 0 && <Empty>No hay preguntas configuradas.</Empty>}
      {content.topics?.map((topic) => <div key={topic} className="rounded-xl border border-slate-200 p-3">
        <Field label={topic}><select defaultValue="" className={input}><option value="">Seleccionar</option>
          {Object.values(answerLabels).map(label => <option key={label}>{label}</option>)}
        </select></Field>
      </div>)}
      {content.topics && <p className="whitespace-pre-wrap text-sm text-slate-700">{content.text || 'Declaración pendiente de publicar.'}</p>}
      {content.criteria?.map(({ item, description }) => <div key={item} className="rounded-xl border border-slate-200 p-3">
        <p className="text-sm font-semibold">{item}</p><p className="text-xs text-slate-600">{description}</p>
        <Field label="Puntaje"><select defaultValue="" className={input}><option value="">Seleccionar</option>
          {[1, 2, 3, 4, 5].map((score) => <option key={score}>{score}</option>)}
        </select></Field>
      </div>)}
    </>}
  </div>;
}

function ApplicantLinkPreview({ group, process }: { group: Generation; process: 'exam' | 'conformity' }) {
  const [draft, setDraft] = useState(false);
  const [examId, setExamId] = useState('theory1');
  const [content, setContent] = useState<PreviewContent>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    setContent(undefined);
    setError('');
    const path = `/links/${encodeURIComponent(group.id)}/${process}/preview?examId=${examId}${draft ? '&draft=1' : ''}`;
    certificationApi<PreviewContent>(path).then(value => {
      if (active) setContent(value);
    }).catch((failure: Error) => { if (active) setError(failure.message); });
    return () => { active = false; };
  }, [group.id, process, draft, examId]);
  return <>
    {content?.kind === 'exam' && content.exams && <select className={input} aria-label="Examen de vista previa"
      value={examId} onChange={event => setExamId(event.target.value)}>
      {content.exams.map(item => <option key={item.id} value={item.id}>{examLabel(item.id, item.title)}</option>)}
    </select>}
    {process === 'exam' && (draft || content?.version) && <Action onClick={() => {
      setContent(undefined); setError(''); setDraft(!draft);
    }}>{draft ? 'Ver versión publicada' : 'Ver borrador guardado'}</Action>}
    <Notice message={error} error />
    {!content && !error && <p role="status">Cargando vista previa…</p>}
    {content && <ExecutivePreview generation={group} campaign={group.campaign} content={content} />}
  </>;
}

async function copyText(text: string, note: NoticeHandler, success: string) {
  try {
    await navigator.clipboard.writeText(text);
    note(success);
  } catch {
    note('El navegador no permitió copiar. Selecciona el texto del enlace para copiarlo.', true);
  }
}

export function CertificationLinks({ workspace, people, generations, mutate, notify, editExam, openReplacement, onHistory, busy }: {
  workspace: Workspace; people: Participant[]; generations: Generation[]; mutate: Mutate;
  editExam?: (group: Generation) => void;
  notify: NoticeHandler; openReplacement: (group: Generation) => void; onHistory: (person: Participant) => void; busy: boolean;
}) {
  const [process, setProcess] = useState<CertificationKind>('exam');
  const [configure, setConfigure] = useState(false);
  const [dialog, setDialog] = useState<{ group: Generation; kind: 'preview' | 'pending' | 'people' }>();
  const linkUrl = (token: string) => new URL(`/certificacion/#${encodeURIComponent(token)}`, window.location.origin).href;
  const links = new Map(workspace.links.map(link => [link.kind + ':' + link.generationId, link]));
  const linkFor = (group: Generation, kind = process) => links.get(kind + ':' + group.id);
  const groupPeople = (group: Generation) => people.filter((p) => p.generationId === group.id);
  const pending = (group: Generation) => groupPeople(group).filter((p) => !hasResult(p, process));
  const adminPreview = workspace.permissions.manageLinks && dialog?.kind === 'preview';
  const closeAndShowHistory = (person: Participant) => { setDialog(undefined); onHistory(person); };
  return <section className={`${card} space-y-4`}>
    <nav className="flex flex-wrap gap-2" aria-label="Tipos de enlace">
      {(Object.keys(processes) as CertificationKind[]).map((key) => <Action key={key} primary={!configure && key === process} aria-pressed={!configure && key === process} onClick={() => { setConfigure(false); setProcess(key); }}>{processes[key]}</Action>)}
      <Action primary={configure} aria-pressed={configure} onClick={() => setConfigure(true)}>Configuración de Enlaces</Action>
    </nav>
    {!generations.length && <Empty />}
    {configure && generations.length > 0 && <>
      <h3 className="flex items-center gap-2 text-sm font-extrabold text-slate-800">
        <ClipboardCheck className="h-4 w-4 text-indigo-500" /> Habilitar y administrar enlaces de certificación
      </h3>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead><tr className="border-b border-slate-200 bg-slate-50 font-extrabold text-slate-500">
            {['Generación', 'Campaña', 'Formador', 'Enlace de examen', 'Enlace de certificación', 'Enlace de constancia', 'Estado de encuesta'].map(title =>
              <th scope="col" className="p-3" key={title}>{title}</th>)}
          </tr></thead>
          <tbody className="divide-y divide-slate-100">
            {generations.map(group => <tr key={group.id} className="font-medium hover:bg-slate-50/40">
              <th scope="row" className="whitespace-nowrap p-3">{group.code}</th>
              <td className="p-3">{group.campaign}</td>
              <td className="p-3">{group.trainerName || 'Sin asignar'}{group.activeReplacement && <div>Sustituto: {group.activeReplacement.trainerName}</div>}</td>
              {(['exam', 'certification', 'conformity'] as const).map(kind => {
                const link = linkFor(group, kind);
                const url = link?.enabled && link.token && linkUrl(link.token);
                const label = processes[kind] + ' · ' + group.code;
                return <td key={kind} className="min-w-48 p-3">
                  {url && <div className="mb-2 flex items-center gap-1">
                    <input readOnly value={url} aria-label={label} onFocus={e => e.target.select()}
                      className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 p-2 font-mono text-[10px]" />
                    <button type="button" title={'Copiar ' + label} className="rounded-lg bg-slate-100 p-2 text-slate-600 hover:bg-slate-200"
                      onClick={() => void copyText(url, notify, 'Enlace copiado.')}><Copy size={14} /></button>
                    <a href={url} target="_blank" rel="noopener noreferrer" title={'Abrir ' + label}
                      className="rounded-lg bg-indigo-50 p-2 text-indigo-600 hover:bg-indigo-100"><ExternalLink size={14} /></a>
                  </div>}
                  {workspace.permissions.manageLinks && <button type="button" aria-label={'Vista previa ' + label}
                    className="mb-2 flex items-center gap-1 font-semibold text-violet-700 hover:underline"
                    onClick={() => { setProcess(kind); setDialog({ group, kind: 'preview' }); }}>
                    <Eye size={14} /> Vista previa
                  </button>}
                  {kind === 'exam' && editExam && <button type="button" aria-label={'Editar examen · ' + group.code}
                    className="mb-2 flex items-center gap-1 font-semibold text-violet-700 hover:underline"
                    onClick={() => editExam(group)}><Pencil size={14} /> Editar examen</button>}
                  {workspace.permissions.manageLinks && link
                    ? <button type="button" disabled={busy} aria-label={(link.enabled ? 'Deshabilitar ' : 'Habilitar ') + label}
                      className={`rounded-full border px-3 py-1 text-[10px] font-bold uppercase disabled:opacity-50 ${link.enabled ? 'border-amber-200 bg-amber-50 text-amber-800' : 'border-emerald-200 bg-emerald-50 text-emerald-800'}`}
                      onClick={() => void mutate(`/links/${encodeURIComponent(group.id)}/${kind}`, { enabled: !link.enabled }, label + (link.enabled ? ' deshabilitado.' : ' habilitado.'))}>
                      {link.enabled ? 'Deshabilitar' : 'Habilitar'}
                    </button>
                    : <Badge color={link?.enabled ? 'emerald' : 'slate'}>{link?.enabled ? 'Habilitado' : 'Cerrado'}</Badge>}
                </td>;
              })}
              <td className="p-3">{group.surveyStatus?.map(status => <div key={status} className="my-1 whitespace-nowrap">
                <Badge color={status.endsWith('Habilitada') ? 'emerald' : status.endsWith('Cerrada') ? 'rose' : 'slate'}>{status}</Badge>
              </div>) ?? 'Sin encuesta'}</td>
            </tr>)}
          </tbody>
        </table>
      </div>
    </>}
    {!configure && generations.map((group) => {
      const link = linkFor(group);
      const complete = groupPeople(group).length - pending(group).length;
      const total = groupPeople(group).length;
      return <article key={group.id} className="space-y-3 rounded-xl border border-slate-200 p-3 sm:p-4">
        <div className="flex flex-wrap items-start justify-between gap-2"><GenerationSummary generation={group} />
          <Badge color={link?.enabled ? 'emerald' : 'slate'}>{link?.enabled ? 'Habilitado' : 'Cerrado'}</Badge>
        </div>
        <div>
          <p className="mb-1 text-xs text-slate-600">{complete} de {total} completaron {processes[process].toLowerCase()} · {ratio(complete, total)}</p>
          <progress aria-label="Avance" max={Math.max(1, total)} value={complete} className="h-2 w-full accent-violet-700" />
        </div>
        <div className="flex flex-wrap gap-2">
          {link?.enabled && link.token && <Action onClick={() => void copyText(linkUrl(link.token!), notify, 'Enlace copiado.')}>
            <Copy className="h-3.5 w-3.5" /> Copiar enlace
          </Action>}
          <Action onClick={() => setDialog({ group, kind: 'preview' })}><Eye className="h-3.5 w-3.5" /> Vista previa</Action>
          {process === 'exam' && editExam && <Action onClick={() => editExam(group)}>
            <Pencil className="h-3.5 w-3.5" /> Editar examen
          </Action>}
          <Action onClick={() => setDialog({ group, kind: 'people' })}>Participantes</Action>
          <Action onClick={() => setDialog({ group, kind: 'pending' })}>Pendientes ({pending(group).length})</Action>
          {workspace.permissions.manageLinks && link && <Action primary disabled={busy} onClick={() => void mutate(
            `/links/${encodeURIComponent(group.id)}/${process}`, { enabled: !link?.enabled },
            link?.enabled ? 'Enlace cerrado.' : 'Enlace habilitado.',
          )}>{link?.enabled ? 'Deshabilitar' : 'Habilitar'}</Action>}
          {workspace.permissions.manageReplacements && link && <Action onClick={() => openReplacement(group)}>Asignar sustituto</Action>}
        </div>
      </article>;
    })}
    {dialog && <Modal wide={adminPreview} title={`${dialog.kind === 'preview' ? 'Vista previa' : dialog.kind === 'pending' ? 'Pendientes' : 'Participantes'} · ${processes[process]}`} onClose={() => setDialog(undefined)}>
      {!adminPreview && <GenerationSummary generation={dialog.group} />}
      {adminPreview ? (process === 'certification' ? <SupervisorPreview generation={dialog.group} />
        : <ApplicantLinkPreview group={dialog.group} process={process} />)
        : dialog.kind === 'preview' ? <div className="space-y-3 rounded-xl border border-slate-200 p-4">
        <h3 className="font-bold">Tigre RH · {processes[process]}</h3>
        <p className="text-sm text-slate-600">{process === 'certification' ? 'El supervisor verifica su cuenta y accede a sus ejecutivos asignados.' : 'El ejecutivo verifica su cuenta e ingresa su DNI para acceder a su inscripción.'}</p>
        {process === 'certification' ? <Field label="Supervisor de la campaña"><select defaultValue="" className={input}>
          <option value="">Seleccionar supervisor</option>{workspace.supervisors.filter((s) => s.campaigns.includes(dialog.group.campaign)).map((s) => <option key={s.id}>{s.name}</option>)}
        </select></Field> : <Field label="DNI"><input type="text" inputMode="numeric" className={input} maxLength={8} /></Field>}
        {linkFor(dialog.group)?.token && linkFor(dialog.group)?.enabled &&
          <Field label="Enlace activo"><input readOnly className={input} value={linkUrl(linkFor(dialog.group)!.token!)} onFocus={(event) => event.currentTarget.select()} /></Field>}
        <LinkPreview group={dialog.group} process={process} />
      </div> : <>
        {dialog.kind === 'pending' && <Action disabled={!pending(dialog.group).length} onClick={() => void copyText(
          pending(dialog.group).map((p) => `${p.name} · ${dialog.group.code}${process === 'certification' ? ` · ${certificationStatus(p)}` : ''}`).join('\n'),
          notify, 'Lista de pendientes copiada.',
        )}>Copiar pendientes</Action>}
        <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
          {(dialog.kind === 'pending' ? pending(dialog.group) : groupPeople(dialog.group)).map((person) => <li key={person.id} className="flex flex-wrap items-center gap-2 p-3">
            <span className="min-w-0 flex-1 text-sm font-medium">{person.name}</span>
            {process === 'certification' ? <ResultBadge person={person} /> : <Badge color={hasResult(person, process) ? 'emerald' : 'amber'}>{hasResult(person, process) ? 'Completado' : 'Pendiente'}</Badge>}
            <Action onClick={() => closeAndShowHistory(person)}>Ver ficha</Action>
          </li>)}
        </ul>
        {!(dialog.kind === 'pending' ? pending(dialog.group) : groupPeople(dialog.group)).length && <Empty />}
      </>}
    </Modal>}
  </section>;
}

export function AssignModal({ group, people, supervisors, onClose, mutate, busy, error }: MutationProps & {
  group: Generation; people: Participant[]; supervisors: Supervisor[];
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [supervisorId, setSupervisorId] = useState('');
  const options = supervisors.filter((supervisor) => supervisor.campaigns.includes(group.campaign));
  const eligible = new Set(people.filter(person => person.rolePlayBlock === null && !person.certification).map(person => person.id));
  const toggle = (id: string) => setSelected((old) => old.includes(id) ? old.filter((item) => item !== id) : [...old, id]);
  return <Modal title="Asignar ejecutivos a supervisor" onClose={onClose} error={error}>
    <GenerationSummary generation={group} />
    <Field label="Supervisor de la campaña"><select className={input} value={supervisorId} onChange={(event) => setSupervisorId(event.target.value)}>
      <option value="">Seleccionar supervisor</option>
      {options.map((supervisor) => <option key={supervisor.id} value={supervisor.id}>{supervisor.name}{supervisor.verified ? '' : ' · Identidad pendiente'}</option>)}
    </select></Field>
    {!options.length && <Empty>Sin supervisores configurados para esta campaña.</Empty>}
    {options.some(s => s.id === supervisorId && !s.verified) && <p className="text-xs text-slate-600">
      Puedes guardar la asignación. Un administrador debe vincular la cuenta del supervisor antes de que pueda evaluar.
    </p>}
    <label className="flex items-center gap-2 text-sm"><input className="accent-violet-700" type="checkbox" disabled={!eligible.size || busy} checked={!!eligible.size && selected.length === eligible.size}
      onChange={(event) => setSelected(event.target.checked ? [...eligible] : [])} /> Seleccionar pendientes</label>
    <div className="max-h-64 overflow-auto rounded-xl border border-slate-200">
      {people.map((person) => <label key={person.id} className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-2.5 text-sm last:border-b-0">
        <input className="accent-violet-700" type="checkbox" disabled={busy || !eligible.has(person.id)} checked={selected.includes(person.id)} onChange={() => toggle(person.id)} />
        <span className="min-w-0 flex-1">{person.name}
          {(person.certification || person.rolePlayBlock) && <span className="block text-xs text-amber-800">
            {person.certification ? 'Evaluación ya registrada.' : person.rolePlayBlock}
          </span>}
        </span>
        {person.supervisorId && <span className="text-xs text-slate-600">{supervisors.find((s) => s.id === person.supervisorId)?.name}</span>}
        <ResultBadge person={person} />
      </label>)}
    </div>
    <Action primary disabled={busy || !selected.length || !supervisorId} onClick={async () => {
      if (await mutate('/assignments', { generationId: group.id, participantIds: selected, supervisorId }, 'Asignación guardada.')) onClose();
    }}><UserCheck className="h-4 w-4" /> Guardar asignación ({selected.length})</Action>
  </Modal>;
}

export function ReplacementModal({ group, workspace, onClose, mutate, busy, error }: MutationProps & { group: Generation; workspace: Workspace }) {
  const [trainerId, trainer] = useState('');
  const [startsAt, start] = useState('');
  const [endsAt, end] = useState('');
  const [reason, setReason] = useState('');
  const replacements = workspace.replacements.filter((entry) => entry.generationId === group.id);
  return <Modal title="Asignar formador sustituto" onClose={onClose} error={error}>
    <GenerationSummary generation={group} />
    <form className="space-y-3" onSubmit={async (event) => {
      event.preventDefault();
      if (await mutate('/replacements', { generationId: group.id, trainerId, startsAt: new Date(startsAt + '-05:00').toISOString(),
        endsAt: new Date(endsAt + '-05:00').toISOString(), reason: reason.trim() }, 'Sustitución guardada.')) onClose();
    }}>
      <Field label="Formador sustituto"><select required className={input} value={trainerId} onChange={(e) => trainer(e.target.value)}>
        <option value="">Seleccionar</option>
        {(workspace.accounts || []).filter((entry) => entry.role === 'Formador' && !group.trainerIds.includes(entry.id))
          .map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
      </select></Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Inicio, hora de Lima"><input required type="datetime-local" className={input} value={startsAt} onChange={(e) => start(e.target.value)} /></Field>
        <Field label="Fin, hora de Lima"><input required type="datetime-local" className={input} value={endsAt} min={startsAt} onChange={(e) => end(e.target.value)} /></Field>
      </div>
      <Field label="Motivo"><textarea required className={input} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      <Action type="submit" primary disabled={busy || !trainerId || !reason.trim() || !startsAt || !endsAt || endsAt <= startsAt}>Guardar sustitución</Action>
    </form>
    {!!replacements.length && <section className="space-y-2 rounded-xl border border-slate-200 p-3 text-sm">
      <h3 className="font-semibold">Sustituciones registradas</h3>
      <ul className="divide-y divide-slate-100">
        {replacements.map((entry) => <li key={`${entry.trainerId}/${entry.startsAt}`} className="py-2">
          <p className="font-medium">{entry.trainerName}</p>
          <p className="text-xs text-slate-600">{formatTime(entry.startsAt)} al {formatTime(entry.endsAt)}</p>
          <p className="whitespace-pre-wrap text-xs text-slate-700">{entry.reason}</p>
        </li>)}
      </ul>
    </section>}
  </Modal>;
}

export function DeclarationEditor({ campaigns }: { campaigns: string[] }) {
  const [campaign, setCampaign] = useState(campaigns[0] || '');
  const [text, setText] = useState('');
  const [declaration, setDeclaration] = useState<Declaration>();
  const [preview, setPreview] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const activeCampaign = campaigns.includes(campaign) ? campaign : campaigns[0];
  const path = '/declaration/' + encodeURIComponent(activeCampaign || '');
  useEffect(() => {
    if (!activeCampaign) return;
    let active = true;
    setText(''); setDeclaration(undefined); setPreview(false); setError(''); setNotice('');
    certificationApi<Declaration>(path).then((response) => {
      if (active) { setText(response.text || ''); setDeclaration(response); }
    }).catch((failure: Error) => { if (active) setError(failure.message); });
    return () => { active = false; };
  }, [activeCampaign, path]);
  return <details className={card}>
    <summary className="cursor-pointer text-sm font-bold text-violet-800">Configurar declaración jurada</summary>
    <form className="mt-3 space-y-3" onSubmit={async (event) => {
      event.preventDefault(); setBusy(true); setError(''); setNotice('');
      try {
        const saved = await certificationApi<Declaration>(path, { text: text.trim() }, 'PUT');
        setDeclaration(saved);
        setText(saved.text);
        setNotice('Se publicó el texto de la declaración.');
      } catch (failure) { setError(failure instanceof Error ? failure.message : 'No se pudo guardar la declaración.'); }
      finally { setBusy(false); }
    }}>
      <Field label="Campaña"><select className={input} value={activeCampaign || ''} disabled={busy} onChange={(event) => setCampaign(event.target.value)}>
        {campaigns.map((name) => <option key={name}>{name}</option>)}
      </select></Field>
      {declaration?.version && <Badge color="violet">Versión {declaration.version}</Badge>}
      <Field label="Texto final de la declaración"><textarea className={input} rows={5} required value={text} disabled={busy} onChange={(event) => setText(event.target.value)} /></Field>
      <Notice message={error} error /><Notice message={notice} />
      <div className="flex flex-wrap gap-2">
        <Action disabled={busy || !declaration} onClick={() => setPreview(true)}>Vista previa</Action>
        <Action type="submit" primary disabled={busy || !text.trim() || !activeCampaign || !declaration}>Publicar texto</Action>
      </div>
    </form>
    {preview && declaration && <Modal wide title="Vista previa · Constancia" onClose={() => setPreview(false)}>
      <ExecutivePreview campaign={activeCampaign} content={{ ...declaration, kind: 'conformity', text,
        version: declaration.text === text ? declaration.version : null }} />
    </Modal>}
  </details>;
}

export function AccessModal({ workspace, group, onClose, mutate, busy, error }: MutationProps & { workspace: Workspace; group: Generation }) {
  const [kind, setKind] = useState<'participant' | 'supervisor'>('participant');
  const [personId, setPersonId] = useState('');
  const [uid, setUid] = useState('');
  const [reason, setReason] = useState('');
  const people = workspace.participants.filter((p) => p.generationId === group.id && p.current && !p.review);
  const supervisors = workspace.supervisors.filter((s) => s.campaigns.includes(group.campaign));
  return <Modal title="Vincular una identidad verificada" onClose={onClose} error={error}>
    <GenerationSummary generation={group} />
    <form className="space-y-3" onSubmit={async (event) => {
      event.preventDefault();
      const person = kind === 'participant' ? { participantId: personId } : { supervisorId: personId };
      if (await mutate('/identity', { generationId: group.id, ...person, uid, reason: reason.trim() }, 'Identidad vinculada.')) onClose();
    }}>
      <Field label="Tipo de identidad"><select className={input} value={kind} onChange={(event) => { setKind(event.target.value as typeof kind); setPersonId(''); }}>
        <option value="participant">Ejecutivo</option><option value="supervisor">Supervisor</option>
      </select></Field>
      <Field label={kind === 'participant' ? 'Inscripción del ejecutivo' : 'Supervisor de la campaña'}>
        <select required className={input} value={personId} onChange={(event) => setPersonId(event.target.value)}>
          <option value="">Seleccionar</option>
          {kind === 'participant' ? people.map((person) => <option key={person.id} value={person.id}>{person.name} · {person.dni}{person.identityVerified ? ' · Vinculada' : ''}</option>)
            : supervisors.map((person) => <option key={person.id} value={person.id}>{person.name}{person.verified ? ' · Vinculada' : ''}</option>)}
        </select>
      </Field>
      <Field label="Cuenta autenticada existente"><select required className={input} value={uid} onChange={(event) => setUid(event.target.value)}>
        <option value="">Seleccionar cuenta</option>{(workspace.accounts || []).map((account) => <option key={account.id} value={account.id}>{account.name} · {account.role}</option>)}
      </select></Field>
      <Field label="Motivo y verificación de identidad"><textarea required className={input} value={reason} onChange={(event) => setReason(event.target.value)} /></Field>
      <Action type="submit" primary disabled={busy || !uid || !personId || !reason.trim()}>Confirmar vínculo</Action>
    </form>
  </Modal>;
}

export function CoordinatorScopeModal({ workspace, onClose, mutate, busy, error }: MutationProps & { workspace: Workspace }) {
  const [uid, setUid] = useState('');
  const [scope, setScope] = useState<string[]>([]);
  const [reason, setReason] = useState('');
  return <Modal title="Alcance de coordinadores" onClose={onClose} error={error}>
    <form className="space-y-3" onSubmit={async (event) => {
      event.preventDefault();
      if (await mutate('/coordinators/scope', { uid, generationIds: scope, reason: reason.trim() }, 'Alcance del coordinador guardado.')) onClose();
    }}>
      <Field label="Coordinador"><select required className={input} value={uid} onChange={(event) => {
        setUid(event.target.value);
        setScope((workspace.coordinatorScopes || []).filter((row) => row.uid === event.target.value).map((row) => row.generationId));
      }}><option value="">Seleccionar</option>
        {(workspace.accounts || []).filter((account) => account.role === 'Coordinador')
          .map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
      </select></Field>
      {uid && <div className="max-h-64 space-y-2 overflow-auto rounded-xl border border-slate-200 p-3">
        {workspace.generations.map((group) => <label key={group.id} className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1 accent-violet-700" checked={scope.includes(group.id)}
            onChange={(event) => setScope(event.target.checked ? [...scope, group.id] : scope.filter((id) => id !== group.id))} />
          {group.campaign} · {group.code}
        </label>)}
      </div>}
      <Field label="Motivo"><textarea required className={input} value={reason} onChange={(event) => setReason(event.target.value)} /></Field>
      <Action type="submit" primary disabled={busy || !uid || !reason.trim()}>Guardar alcance</Action>
    </form>
  </Modal>;
}

export function CorrectionModal({ person, onClose, mutate, busy, criteria, error }: MutationProps & { person: Participant; criteria: string[] }) {
  const [scores, setScores] = useState<number[]>([...(person.certification?.scores || [])]);
  const [feedback, setFeedback] = useState(person.certification?.feedback || '');
  const [reason, setReason] = useState('');
  const total = scores.reduce((sum, score) => sum + score, 0);
  const validScores = scores.length === 4 && scores.every((score) => Number.isInteger(score) && score >= 1 && score <= 5);
  const status = total >= 16 ? 'Certificado' : total >= 12 ? 'Requiere refuerzo' : 'No certificado';
  return <Modal title={`Corregir certificación · ${person.name}`} onClose={onClose} error={error}>
    <form className="space-y-3" onSubmit={async (event) => {
      event.preventDefault();
      if (await mutate(`/results/${encodeURIComponent(person.id)}/correct`,
        { generationId: person.generationId, scores, feedback: feedback.trim(), reason: reason.trim() },
        'Corrección de certificación guardada.')) onClose();
    }}>
      {criteria.map((criterion, index) => <Fragment key={criterion}><Field label={criterion}>
        <select className={input} required value={scores[index] || ''} onChange={(event) => setScores((old) => Array.from({ length: 4 }, (_, i) => i === index ? Number(event.target.value) : old[i] || 0))}>
          <option value="">Seleccionar</option>{[1, 2, 3, 4, 5].map((score) => <option key={score}>{score}</option>)}
        </select>
      </Field></Fragment>)}
      {validScores && <Badge color={total >= 16 ? 'emerald' : 'amber'}>{total} de 20 · {total * 5} % · {status}</Badge>}
      <Field label="Retroalimentación"><textarea className={input} required={validScores && total < 16} value={feedback} onChange={(event) => setFeedback(event.target.value)} /></Field>
      {validScores && total < 16 && <p className="text-xs text-slate-600">Describe el punto a reforzar con al menos cinco caracteres alfanuméricos.</p>}
      <Field label="Motivo de la corrección"><textarea required className={input} value={reason} onChange={(event) => setReason(event.target.value)} /></Field>
      <Action primary type="submit" disabled={busy || !reason.trim() || !certificationScore(scores, feedback)}>Guardar corrección</Action>
    </form>
  </Modal>;
}

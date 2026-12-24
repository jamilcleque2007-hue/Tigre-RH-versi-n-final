import { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, RotateCcw, Search, Upload } from 'lucide-react';
import type { User } from '../../types';
import { normalizeCertificationDni } from '../../../backend/src/services/certificationPolicy';
import { certificationApi, exportCertification, type CertificationFilters, type Generation, type Participant, type Workspace } from './certificationApi';
import CertificationDashboard, { certificationStatus, ConformityBadge, ResultBadge } from './CertificationDashboard';
import CertificationEvaluations from './CertificationEvaluations';
import CertificationHistoricalImport from './CertificationHistoricalImport';
import CertificationHistory, { criterionNames } from './CertificationHistory';
import { AccessModal, AssignModal, CertificationLinks, CoordinatorScopeModal, CorrectionModal, DeclarationEditor, GenerationSummary, ReplacementModal } from './CertificationActions';
import { Action, Badge, card, Empty, Field, formatDay, input, localDate, Multiselect, Notice } from './CertificationUI';

const tabs = ['Dashboard', 'Enlaces', 'Evaluaciones', 'Conformidades', 'Certificaciones'] as const;
type Tab = typeof tabs[number];
type Dialog = { kind: 'assign' | 'replacement' | 'identity'; group: Generation }
  | { kind: 'history' | 'correction'; person: Participant }
  | { kind: 'historical' | 'scope' };
const initialFilters: CertificationFilters = { campaigns: [], trainerIds: [] };
const stateOptions = ['Certificado', 'Requiere refuerzo', 'No certificado', 'Pendiente', 'Sin asignar'];
const searchable = (query: string) => query.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const identitySearch = (person: Participant, query: string) => {
  const document = searchable(person.dni);
  if (person.isPeruvianDni === false) return document === query;
  const normalized = normalizeCertificationDni(query);
  return !!normalized && (document.includes(query) || normalizeCertificationDni(document) === normalized);
};

export default function CertificationCenter({ currentUser }: { currentUser: User }) {
  const [workspace, setWorkspace] = useState<Workspace>();
  const [filters, setFilters] = useState<CertificationFilters>(initialFilters);
  const [tab, setTab] = useState<Tab>('Dashboard');
  const [dialog, setDialog] = useState<Dialog>();
  const [notice, setNotice] = useState<{ text: string; error: boolean }>();
  const [dialogError, setDialogError] = useState('');
  const [busy, setBusy] = useState(false);

  const notify = useCallback((text: string, error = false) => setNotice({ text, error }), []);
  const reload = useCallback(async () => setWorkspace(await certificationApi<Workspace>('/workspace')), []);
  const refresh = () => { void reload().catch((error: Error) => notify(error.message, true)); };
  useEffect(() => {
    let active = true;
    setWorkspace(undefined);
    setNotice(undefined);
    certificationApi<Workspace>('/workspace').then((result) => {
      if (active) setWorkspace(result);
    }).catch((error: Error) => { if (active) notify(error.message, true); });
    return () => { active = false; };
  }, [currentUser.id, notify]);
  const patchFilter = (changes: Partial<CertificationFilters>) => setFilters((existing) => ({ ...existing, ...changes }));
  const generationMap = useMemo(() => new Map(workspace?.generations.map((group) => [group.id, group])), [workspace]);
  const linkGroups = useMemo(() => (workspace?.generations || []).filter(group => {
    const start = (group.startDate || group.endDate || '').slice(0, 10);
    const end = (group.endDate || start).slice(0, 10);
    const trainers = [...group.trainerIds, group.activeReplacement?.trainerId];
    return (!filters.campaigns.length || filters.campaigns.includes(group.campaign)) &&
      (!filters.trainerIds.length || filters.trainerIds.some(id => trainers.includes(id) ||
        (!group.trainerIds.length && id === 'name:' + group.trainerName))) &&
      (!filters.trainingFrom || end >= filters.trainingFrom) &&
      (!filters.trainingTo || (!!start && start <= filters.trainingTo));
  }), [workspace, filters]);
  const linkTrainers = useMemo(() => {
    const options = new Map<string, string>();
    const names = new Map(workspace?.trainers.map(t => [t.id, t.name]));
    for (const group of workspace?.generations || []) {
      for (const id of group.trainerIds) options.set(id, names.get(id) || group.trainerName || id);
      if (!group.trainerIds.length && group.trainerName) options.set('name:' + group.trainerName, group.trainerName);
      if (group.activeReplacement) options.set(group.activeReplacement.trainerId, group.activeReplacement.trainerName);
    }
    return Array.from(options, ([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  }, [workspace]);
  const visible = useMemo(() => {
    const groups = tab === 'Enlaces'
      ? linkGroups.filter(group => !filters.generationId || group.id === filters.generationId)
      : (workspace?.generations || []).filter((group) => (
      (!filters.campaigns.length || filters.campaigns.includes(group.campaign)) &&
      (!filters.trainerIds.length || group.trainerIds.some((id) => filters.trainerIds.includes(id)) ||
        !!group.activeReplacement && filters.trainerIds.includes(group.activeReplacement.trainerId)) &&
      (!filters.generationId || group.id === filters.generationId) &&
      (!filters.trainingFrom || (group.endDate || group.startDate) >= filters.trainingFrom) &&
      (!filters.trainingTo || group.startDate <= filters.trainingTo)
    ));
    const ids = new Set(groups.map((group) => group.id));
    const search = searchable(filters.query || '');
    const people = (workspace?.participants || []).filter((person) => {
      if (!ids.has(person.generationId)) return false;
      if (filters.supervisorId && (person.certification?.supervisorId || person.supervisorId) !== filters.supervisorId) return false;
      if (filters.status && certificationStatus(person) !== filters.status) return false;
      if (search && !searchable(person.name).includes(search) && !identitySearch(person, search)) return false;
      const completed = person.certification?.completedAt;
      const date = tab === 'Enlaces' && completed?.length === 10 ? completed : localDate(completed);
      if ((filters.certificationFrom || filters.certificationTo) && !date) return false;
      return (!filters.certificationFrom || date >= filters.certificationFrom) &&
        (!filters.certificationTo || date <= filters.certificationTo);
    });
    const matchingGroups = new Set(people.map((person) => person.generationId));
    const participantFiltered = filters.supervisorId || filters.status || search || filters.certificationFrom || filters.certificationTo;
    return { people, generations: participantFiltered ? groups.filter((group) => matchingGroups.has(group.id)) : groups };
  }, [workspace, filters, tab, linkGroups]);

  const mutate = async (path: string, body: unknown, message: string) => {
    setBusy(true);
    setNotice(undefined);
    setDialogError('');
    try {
      await certificationApi(path, body);
      notify(message);
      if (path.startsWith('/links/')) await reload();
      else refresh();
      return true;
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'No se pudo guardar el registro.';
      if (dialog) setDialogError(detail);
      else notify(detail, true);
      return false;
    } finally { setBusy(false); }
  };
  const download = async () => {
    setBusy(true);
    try { await exportCertification(visible.people); }
    catch (error) { notify(error instanceof Error ? error.message : 'No se pudo descargar el archivo.', true); }
    finally { setBusy(false); }
  };
  const openHistory = (person: Participant) => setDialog({ kind: 'history', person });
  const close = () => { setDialog(undefined); setDialogError(''); };

  return <div className="min-w-0 space-y-4 text-slate-800">
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div><p className="text-xs font-semibold tracking-wide text-violet-700">FORMACIÓN Y DESARROLLO</p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">Centro de Certificación</h1>
      </div>
      {workspace && <div className="flex flex-wrap items-center gap-2">
        {workspace.permissions.manageCoordinatorScopes && <Action onClick={() => setDialog({ kind: 'scope' })}>Alcance de coordinadores</Action>}
        {workspace.permissions.manageLinks && <Action onClick={() => setDialog({ kind: 'historical' })}><Upload className="h-4 w-4" /> Importar históricos</Action>}
        {workspace.permissions.export && <Action primary disabled={busy || !visible.people.length} onClick={() => void download()}><Download className="h-4 w-4" /> Exportar Excel</Action>}
      </div>}
    </header>
    <nav className="flex flex-wrap gap-1.5" aria-label="Centro de Certificación">
      {tabs.map((name) => <Action key={name} primary={tab === name} aria-current={tab === name ? 'page' : undefined} onClick={() => setTab(name)}>{name}</Action>)}
    </nav>
    <Notice message={notice?.text || ''} error={notice?.error} />
    {!workspace && !notice && <p role="status" className="py-4 text-sm text-slate-600">Cargando Centro de Certificación…</p>}
    {workspace && <>
      <section className={`${card} space-y-3`} aria-label="Filtros">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Multiselect label="Campaña" options={workspace.campaigns.map((campaign) => ({ id: campaign, name: campaign }))} values={filters.campaigns} onChange={(campaigns) => patchFilter({ campaigns })} />
          <Multiselect label="Formador" options={tab === 'Enlaces' ? linkTrainers : workspace.trainers} values={filters.trainerIds} onChange={(trainerIds) => patchFilter({ trainerIds })} />
          <Field label="Generación"><select className={input} value={filters.generationId || ''} onChange={(event) => patchFilter({ generationId: event.target.value })}>
            <option value="">Todas</option>{workspace.generations.filter(group => tab !== 'Enlaces' || group.id === filters.generationId || linkGroups.includes(group)).map((group) => <option key={group.id} value={group.id}>{group.code}</option>)}
          </select></Field>
          <Field label="Supervisor"><select className={input} value={filters.supervisorId || ''} onChange={(event) => patchFilter({ supervisorId: event.target.value })}>
            <option value="">Todos</option>{workspace.supervisors.map((supervisor) => <option key={supervisor.id} value={supervisor.id}>{supervisor.name}</option>)}
          </select></Field>
          <Field label="Estado de certificación"><select className={input} value={filters.status || ''} onChange={(event) => patchFilter({ status: event.target.value })}>
            <option value="">Todos</option>{stateOptions.map((status) => <option key={status}>{status}</option>)}
          </select></Field>
          <Field label="Buscar nombre o DNI" className="xl:col-span-2"><div className="relative">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" /><input type="search" value={filters.query || ''} className={`${input} pl-9`} onChange={(event) => patchFilter({ query: event.target.value })} />
          </div></Field>
          <Action className="self-end" onClick={() => setFilters(initialFilters)}><RotateCcw className="h-3.5 w-3.5" /> Limpiar filtros</Action>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <fieldset className="grid min-w-0 grid-cols-2 gap-2"><legend className="mb-1 text-xs font-semibold text-slate-700">Fechas de capacitación</legend>
            <Field label="Desde"><input className={input} type="date" value={filters.trainingFrom || ''} max={filters.trainingTo || undefined} onChange={(event) => patchFilter({ trainingFrom: event.target.value })} /></Field>
            <Field label="Hasta"><input className={input} type="date" value={filters.trainingTo || ''} min={filters.trainingFrom || undefined} onChange={(event) => patchFilter({ trainingTo: event.target.value })} /></Field>
          </fieldset>
          <fieldset className="grid min-w-0 grid-cols-2 gap-2"><legend className="mb-1 text-xs font-semibold text-slate-700">Fechas de certificación efectiva</legend>
            <Field label="Desde"><input className={input} type="date" value={filters.certificationFrom || ''} max={filters.certificationTo || undefined} onChange={(event) => patchFilter({ certificationFrom: event.target.value })} /></Field>
            <Field label="Hasta"><input className={input} type="date" value={filters.certificationTo || ''} min={filters.certificationFrom || undefined} onChange={(event) => patchFilter({ certificationTo: event.target.value })} /></Field>
          </fieldset>
        </div>
      </section>
      {tab === 'Dashboard' && <CertificationDashboard {...visible} onOpen={(generationId) => { patchFilter({ generationId }); setTab('Certificaciones'); }} />}
      {tab === 'Enlaces' && <CertificationLinks {...visible} workspace={workspace} busy={busy} mutate={mutate} notify={notify}
        openReplacement={(group) => setDialog({ kind: 'replacement', group })} onHistory={openHistory} />}
      {tab === 'Evaluaciones' && <CertificationEvaluations campaigns={filters.campaigns.length ? workspace.campaigns.filter((name) => filters.campaigns.includes(name)) : workspace.campaigns}
        writable={workspace.permissions.editExams} canManage={workspace.permissions.manageLinks} onChange={refresh} />}
      {tab === 'Conformidades' && <>
        {workspace.permissions.manageLinks && <DeclarationEditor campaigns={filters.campaigns.length ? filters.campaigns : workspace.campaigns} />}
        <PeopleTable title="Constancias por ejecutivo" people={visible.people} workspace={workspace} generations={generationMap} onHistory={openHistory} conformity />
      </>}
      {tab === 'Certificaciones' && <>
        {(workspace.permissions.assign || workspace.permissions.manageIdentities) && <section className={`${card} space-y-3`}>
          <h2 className="text-base font-bold">Asignación por generación</h2>
          {!visible.generations.length && <Empty />}
          {visible.generations.map((group) => <div key={group.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 p-3">
            <GenerationSummary generation={group} />
            <div className="flex flex-wrap gap-2">
              {workspace.permissions.assign && <Action onClick={() => setDialog({ kind: 'assign', group })}>Asignar ejecutivos</Action>}
              {workspace.permissions.manageIdentities && <Action onClick={() => setDialog({ kind: 'identity', group })}>Vincular identidad</Action>}
            </div>
          </div>)}
        </section>}
        <PeopleTable title="Certificación por ejecutivo" people={visible.people} workspace={workspace} generations={generationMap}
          onHistory={openHistory} onCorrect={(person) => setDialog({ kind: 'correction', person })} />
      </>}
      {dialog?.kind === 'assign' && <AssignModal group={dialog.group} people={visible.people.filter((p) => p.generationId === dialog.group.id)}
        supervisors={workspace.supervisors} onClose={close} mutate={mutate} busy={busy} error={dialogError} />}
      {dialog?.kind === 'replacement' && <ReplacementModal group={dialog.group} workspace={workspace} onClose={close} mutate={mutate} busy={busy} error={dialogError} />}
      {dialog?.kind === 'identity' && <AccessModal workspace={workspace} group={dialog.group} onClose={close} mutate={mutate} busy={busy} error={dialogError} />}
      {dialog?.kind === 'scope' && <CoordinatorScopeModal workspace={workspace} onClose={close} mutate={mutate} busy={busy} error={dialogError} />}
      {dialog?.kind === 'correction' && <CorrectionModal person={dialog.person} onClose={close} mutate={mutate} busy={busy} error={dialogError}
        criteria={workspace.criteria?.map((criterion) => criterion.item) || criterionNames} />}
      {dialog?.kind === 'history' && <CertificationHistory person={dialog.person} permissions={workspace.permissions} onClose={close} onChange={refresh} />}
      {dialog?.kind === 'historical' && <CertificationHistoricalImport onClose={close} onComplete={refresh} />}
    </>}
  </div>;
}

function PeopleTable({ title, people, workspace, generations, onHistory, onCorrect, conformity = false }: {
  title: string; people: Participant[]; workspace: Workspace; generations: Map<string, Generation>;
  onHistory: (person: Participant) => void; onCorrect?: (person: Participant) => void; conformity?: boolean;
}) {
  const supervisors = new Map(workspace.supervisors.map((person) => [person.id, person.name]));
  return <section className={card}>
    <h2 className="mb-3 text-base font-bold">{title}</h2>
    {!people.length ? <Empty /> : <div className="overflow-x-auto">
      <table className="w-full min-w-[40rem] text-left text-sm">
        <thead className="border-b border-slate-200 text-xs text-slate-600"><tr>
          {(conformity
            ? ['Ejecutivo y generación', 'Examen', 'Declaración', 'Temas completos', 'Brechas', 'Observaciones', '']
            : ['Ejecutivo y generación', 'Supervisor', 'Nota y fecha', 'Resultado', ''])
            .map((name) => <th key={name} scope="col" className="p-2">{name}</th>)}
        </tr></thead>
        <tbody>{people.map((person) => {
          const generation = generations.get(person.generationId);
          const { complete, total } = person.conformity || {};
          return <tr className="border-b border-slate-100 last:border-b-0" key={`${person.generationId}/${person.id}`}>
            <td className="max-w-60 p-2">
              <p className="font-semibold">{person.name}</p>
              <p className="text-xs text-slate-600">{person.dni} · {generation?.code} · {generation?.campaign}</p>
              {person.review && <Badge color="amber">Identidad en revisión</Badge>}
              {!person.current && !person.review && <span className="text-xs text-slate-600">Inscripción fuera de vigencia</span>}
            </td>
            {conformity ? <>
              <td className="p-2">{person.exam?.score == null ? person.exam?.status || 'Pendiente' : `${person.exam.score} de ${person.exam.maximum ?? 20}`}</td>
              <td className="p-2"><ConformityBadge person={person} /></td>
              <td className="p-2">{person.conformity?.coverage == null ? 'Pendiente' : <>
                {person.conformity.coverage} % {complete != null && total != null && <span className="text-xs text-slate-600">({complete} de {total})</span>}
              </>}</td>
              <td className="p-2">{complete == null || total == null ? '—' : total - complete}</td>
              <td className="max-w-52 whitespace-pre-wrap break-words p-2 text-xs">{person.conformity?.observations || '—'}</td>
            </> : <>
              <td className="p-2">{person.certification?.supervisorName || supervisors.get(person.supervisorId || '') || 'Sin asignar'}</td>
              <td className="p-2">{person.certification ? <><p>{person.certification.score} de 20</p>
                <p className="text-xs text-slate-600">{formatDay(localDate(person.certification.completedAt))}</p></> : '—'}</td>
              <td className="p-2"><ResultBadge person={person} /></td>
            </>}
            <td className="p-2"><div className="flex flex-wrap gap-2"><Action onClick={() => onHistory(person)}>Ver ficha</Action>
              {!conformity && workspace.permissions.manageLinks && person.certification && onCorrect &&
                <Action onClick={() => onCorrect(person)}>Corregir</Action>}
            </div></td>
          </tr>;
        })}</tbody>
      </table>
    </div>}
  </section>;
}

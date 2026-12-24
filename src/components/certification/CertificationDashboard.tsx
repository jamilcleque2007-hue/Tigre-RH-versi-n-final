import { BarChart, Bar, CartesianGrid, Cell, Legend, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { Generation, Participant } from './certificationApi';
import { Action, Badge, card, Empty } from './CertificationUI';

const outcomes = [
  { name: 'Certificado', color: '#0d9488', badge: 'emerald' },
  { name: 'Requiere refuerzo', color: '#f59e0b', badge: 'amber' },
  { name: 'No certificado', color: '#e11d48', badge: 'rose' },
  { name: 'Pendiente', color: '#a78bfa', badge: 'violet' },
  { name: 'Sin asignar', color: '#cbd5e1', badge: 'slate' },
] as const;

export const certificationStatus = (person: Participant) => person.certification?.status || (person.supervisorId ? 'Pendiente' : 'Sin asignar');
export const ConformityBadge = ({ person }: { person: Participant }) => <Badge color={person.conformity?.status === 'Conforme' ? 'emerald' : person.conformity ? 'amber' : 'slate'}>
  {person.conformity?.status || 'Pendiente'}
</Badge>;
export const ResultBadge = ({ person }: { person: Participant }) => {
  const status = certificationStatus(person);
  return <Badge color={outcomes.find((item) => item.name === status)?.badge}>{status}</Badge>;
};
export const ratio = (part: number, total: number) => total ? `${Math.round(part * 100 / total)} %` : '—';

export default function CertificationDashboard({ people, generations, onOpen }: {
  people: Participant[]; generations: Generation[]; onOpen: (id: string) => void;
}) {
  const total = people.length;
  const evaluated = people.filter((p) => p.certification).length;
  const certified = people.filter((p) => p.certification?.status === 'Certificado').length;
  const pending = people.filter((p) => certificationStatus(p) === 'Pendiente').length;
  const unassigned = total - evaluated - pending;
  const cards = [
    { label: 'Ejecutivos', value: total, text: `${generations.length} generaciones`, border: 'border-t-violet-600' },
    { label: 'Evaluados en role play', value: evaluated, text: `${evaluated} de ${total} · ${ratio(evaluated, total)}`, border: 'border-t-cyan-600' },
    { label: 'Certificados', value: certified, text: `${certified} de ${evaluated} evaluados · ${ratio(certified, evaluated)}`, border: 'border-t-teal-600' },
    { label: 'Pendientes de evaluación', value: pending, text: `${unassigned} sin asignar`, border: 'border-t-fuchsia-600' },
  ];
  const generationsById = new Map(generations.map((generation) => [generation.id, generation]));
  const campaignRows = [...new Set(generations.map((generation) => generation.campaign))].map((campaign) => {
    const group = people.filter((person) => generationsById.get(person.generationId)?.campaign === campaign);
    return { campaign, Examen: group.filter((p) => p.exam?.completedAt).length, Constancia: group.filter((p) => p.conformity).length, 'Role play': group.filter((p) => p.certification).length, total: group.length };
  });
  const pie = outcomes.map((outcome) => ({ ...outcome, value: people.filter((p) => certificationStatus(p) === outcome.name).length }));
  return <div className="space-y-4">
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {cards.map((stat) => <article className={`${card} min-w-0 border-t-4 ${stat.border}`} key={stat.label}>
        <p className="text-xs font-semibold text-slate-600 sm:text-sm">{stat.label}</p>
        <p className="my-1 text-3xl font-bold tabular-nums text-slate-900">{stat.value}</p>
        <p className="text-xs text-slate-500">{stat.text}</p>
      </article>)}
    </div>
    <div className="grid gap-4 xl:grid-cols-[1.15fr_1fr]">
      <section className={`${card} min-w-0`}>
        <h2 className="mb-3 text-base font-bold">Registros completados por campaña</h2>
        {total ? <>
          <div className="h-56 text-xs sm:h-60">
            <ResponsiveContainer width="100%" height="100%" minWidth={0}>
              <BarChart data={campaignRows} margin={{ left: -19, right: 8 }}>
                <CartesianGrid strokeDasharray="4 4" vertical={false} stroke="#e2e8f0" />
                <XAxis dataKey="campaign" hide />
                <YAxis allowDecimals={false} />
                <Tooltip formatter={(value, name, entry) => [`${value} de ${entry.payload.total}`, name]} />
                <Legend />
                <Bar dataKey="Examen" fill="#7c3aed" radius={[5, 5, 0, 0]} />
                <Bar dataKey="Constancia" fill="#0891b2" radius={[5, 5, 0, 0]} />
                <Bar dataKey="Role play" fill="#db2777" radius={[5, 5, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <ul className="grid gap-2 text-xs text-slate-600 sm:grid-cols-3">
            {campaignRows.map(({ campaign, total: count }) => <li key={campaign}>{campaign} · {count}</li>)}
          </ul>
        </> : <Empty />}
      </section>
      <section className={`${card} min-w-0`}>
        <h2 className="mb-3 text-base font-bold">Resultado de certificación</h2>
        {total ? <div className="grid items-center gap-2 sm:grid-cols-[1fr_1fr]">
          <div className="relative h-48">
            <ResponsiveContainer width="100%" height="100%" minWidth={0}>
              <PieChart><Pie data={pie} dataKey="value" nameKey="name" innerRadius="60%" outerRadius="88%" stroke="none">
                {pie.map((entry) => <Cell key={entry.name} fill={entry.color} />)}
              </Pie><Tooltip formatter={(value) => `${value} de ${total}`} /></PieChart>
            </ResponsiveContainer>
            <span className="pointer-events-none absolute inset-0 m-auto flex flex-col items-center justify-center text-center text-xs text-slate-600">
              <b className="text-2xl text-slate-900">{total}</b> inscritos
            </span>
          </div>
          <ul className="space-y-2 py-2 text-xs">
            {pie.map((p) => <li key={p.name} className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2"><span className="h-2 w-2 shrink-0 rounded-full" style={{ background: p.color }} />{p.name}</span>
              <strong className="shrink-0 tabular-nums">{p.value} · {ratio(p.value, total)}</strong>
            </li>)}
          </ul>
        </div> : <Empty />}
      </section>
    </div>
    <section className={card}>
      <h2 className="mb-4 text-base font-bold">Seguimiento por generación</h2>
      {generations.length ? <div className="overflow-x-auto"><table className="w-full min-w-[34rem] text-left text-sm">
        <thead className="border-b border-slate-200 text-xs text-slate-600"><tr>
          {['Campaña y generación', 'Formador', 'Evaluados', 'Pendientes', ''].map((heading) => <th className="p-2" scope="col" key={heading}>{heading}</th>)}
        </tr></thead>
        <tbody>{generations.map((group) => {
          const cohort = people.filter((p) => p.generationId === group.id);
          return <tr key={group.id} className="border-b border-slate-100">
            <td className="p-2"><span className="block font-semibold">{group.campaign}</span><span className="text-xs text-slate-600">{group.code}</span></td>
            <td className="p-2">{group.activeReplacement?.trainerName || group.trainerName}</td>
            <td className="p-2">{cohort.filter((p) => p.certification).length} de {cohort.length}</td>
            <td className="p-2">{cohort.filter((p) => certificationStatus(p) === 'Pendiente').length} · {cohort.filter((p) => certificationStatus(p) === 'Sin asignar').length} sin asignar</td>
            <td className="p-2"><Action onClick={() => onOpen(group.id)}>Ver certificaciones</Action></td>
          </tr>;
        })}</tbody>
      </table></div> : <Empty />}
    </section>
  </div>;
}

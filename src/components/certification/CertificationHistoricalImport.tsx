import { Fragment, useState } from 'react';
import * as XLSX from 'xlsx';
import { certificationApi } from './certificationApi';
import { Action, Badge, Field, input, Modal, Notice } from './CertificationUI';

const columns = [
  { key: 'dni', label: 'DNI', guesses: ['dni', 'documento'] },
  { key: 'campaign', label: 'Campaña', guesses: ['campana'] },
  { key: 'generation', label: 'Generación, si consta', guesses: ['generacion', 'codigodegeneracion', 'capacitacion'] },
  { key: 'occurredOn', label: 'Fecha de la respuesta', guesses: ['fechaderespuesta', 'fecha', 'marcatemporal', 'timestamp'] },
  { key: 'score', label: 'Nota original', guesses: ['nota', 'puntaje', 'calificacion'] },
  { key: 'maxScore', label: 'Máximo, si consta', guesses: ['maximo', 'puntajemaximo'] },
  { key: 'detail', label: 'Detalle de respuestas, si consta', guesses: ['detalle', 'respuestas', 'observaciones'] },
  { key: 'sourceId', label: 'Identificador de origen, si consta', guesses: ['idderespuesta', 'idrespuesta', 'sourceid'] },
] as const;

type Column = typeof columns[number]['key'];
type Headers = Partial<Record<Column, string>>;
type ImportRecord = { values: Record<string, unknown>; rowNumber: number };
interface HistoricalPreview {
  rows: { index: number; status: 'valid' | 'duplicate' | 'review'; reason: string }[];
  counts: { valid: number; duplicate: number; review: number };
  imported?: number;
}
const keyFor = (header: string) => header.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

// Preserve unrecognized inputs for the server's review report.
const historicalDate = (entry: string) => {
  const iso = /^(\d{4}-\d{2}-\d{2})(?:[ T]|$)/.exec(entry);
  if (iso) return iso[1];
  const local = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ ,T]|$)/.exec(entry);
  if (!local) return entry;
  const [, day, month, year] = local;
  return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
};
const historicalScore = (entry: string) => {
  if (!entry) return undefined;
  const number = Number(entry.replace(',', '.'));
  return Number.isFinite(number) ? number : entry;
};

export default function CertificationHistoricalImport({ onClose, onComplete }: { onClose: () => void; onComplete: () => void }) {
  const [records, setRecords] = useState<ImportRecord[]>([]);
  const [headers, setHeaders] = useState<string[]>([]);
  const [mapping, setMapping] = useState<Headers>({});
  const [origin, setOrigin] = useState('');
  const [preview, setPreview] = useState<HistoricalPreview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const readFile = async (file: File | undefined) => {
    if (!file) return;
    setPreview(undefined);
    setHeaders([]);
    setRecords([]);
    setError('');
    try {
      const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array', raw: true, cellDates: true });
      const first = workbook.Sheets[workbook.SheetNames[0]];
      const parsed = XLSX.utils.sheet_to_json<Record<string, unknown>>(first, { defval: '', raw: false, dateNF: 'yyyy-mm-dd' });
      if (!parsed.length) throw new Error('El archivo no tiene filas para importar.');
      if (parsed.length > 500) throw new Error('Cada archivo puede contener hasta 500 filas de datos.');
      const raw = XLSX.utils.sheet_to_json<Record<string, unknown>>(first, { defval: '', raw: true });
      const headerNames = Object.keys(parsed[0]);
      const normalized = new Map(headerNames.map((header) => [keyFor(header), header]));
      const resolved: Headers = {};
      for (const column of columns) resolved[column.key] = column.guesses.map((guess) => normalized.get(guess)).find(Boolean);
      setOrigin(file.name.slice(0, 200));
      setHeaders(headerNames);
      setMapping(resolved);
      setRecords(parsed.map((record, index) => ({
        rowNumber: typeof record.__rowNum__ === 'number' ? record.__rowNum__ + 1 : index + 2,
        values: Object.fromEntries(Object.entries(record).map(([field, value]) => {
          const typedValue = raw[index]?.[field];
          if (!(typedValue instanceof Date) || !Number.isFinite(typedValue.valueOf())) return [field, value];
          // Excel date cells store a wall-clock value without a timezone.
          const date = [typedValue.getFullYear(), typedValue.getMonth() + 1, typedValue.getDate()];
          return [field, date.map((part) => String(part).padStart(2, '0')).join('-')];
        })),
      })));
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'No se pudo leer el archivo.'); }
  };
  const send = async (confirm: boolean) => {
    setBusy(true);
    setError('');
    try {
      const rows = records.map((record) => {
        const value = (key: Column) => String(record.values[mapping[key] ?? ''] ?? '').trim();
        const score = value('score');
        const max = value('maxScore');
        return {
          dni: value('dni'), campaign: value('campaign'), generation: value('generation'),
          occurredOn: historicalDate(value('occurredOn')), score: historicalScore(score),
          maxScore: historicalScore(max), detail: value('detail') || undefined, sourceId: value('sourceId') || undefined,
        };
      });
      const response = await certificationApi<HistoricalPreview>(confirm ? '/historical/import' : '/historical/preview', { origin: origin.trim(), rows });
      setPreview(response);
      if (confirm) onComplete();
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'No se pudo procesar el archivo.'); }
    finally { setBusy(false); }
  };
  const downloadReview = () => {
    if (!preview) return;
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ['Fila de archivo', 'DNI', 'Campaña', 'Generación', 'Fecha', 'Motivo'],
      ...preview.rows.filter((row) => row.status === 'review').map((row) => {
        const record = records[row.index];
        const value = (key: Column) => String(record?.values[mapping[key] || ''] ?? '');
        return [record?.rowNumber ?? row.index + 2, value('dni'), value('campaign'), value('generation'), value('occurredOn'), row.reason];
      }),
    ]), 'Revisión');
    XLSX.writeFile(workbook, 'Historicos_revision.xlsx');
  };
  return <Modal title="Importar históricos de Forms" wide onClose={onClose}>
    <Field label="Archivo XLSX o CSV"><input type="file" accept=".xlsx,.csv" disabled={busy} className={input} onChange={(event) => void readFile(event.target.files?.[0])} /></Field>
    <Notice message={error} error />
    {!!headers.length && <>
      <Field label="Origen"><input className={input} disabled={busy} value={origin} maxLength={200} onChange={(event) => { setOrigin(event.target.value); setPreview(undefined); }} /></Field>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{columns.map((column) => <Fragment key={column.key}><Field label={column.label}>
        <select className={input} disabled={busy} value={mapping[column.key] || ''} onChange={(event) => {
          setMapping((old) => ({ ...old, [column.key]: event.target.value }));
          setPreview(undefined);
        }}>
          <option value="">Sin columna</option>{headers.map((header) => <option key={header}>{header}</option>)}
        </select>
      </Field></Fragment>)}</div>
      <p className="text-xs text-slate-600">{records.length} registros. Las filas sin coincidencia única se envían a revisión.</p>
      <div className="flex flex-wrap gap-2">
        <Action disabled={busy || !origin.trim()} onClick={() => void send(false)}>Revisar archivo</Action>
        <Action primary disabled={busy || !preview?.counts.valid || preview.imported !== undefined} onClick={() => void send(true)}>Importar válidos</Action>
        {!!preview?.counts.review && <Action onClick={downloadReview}>Descargar rechazados</Action>}
      </div>
    </>}
    {preview && <>
      <div className="flex flex-wrap gap-2">
        <Badge color="emerald">{preview.counts.valid} válidos</Badge><Badge>{preview.counts.duplicate} duplicados</Badge>
        <Badge color="amber">{preview.counts.review} en revisión</Badge>
        {preview.imported !== undefined && <Badge color="violet">{preview.imported} importados</Badge>}
      </div>
      <div className="max-h-56 overflow-auto rounded-xl border border-slate-200">
        <ul className="divide-y divide-slate-100 text-sm">{preview.rows.map((row) => <li key={row.index} className="p-2">
          <b>Fila {row.index + 1}</b> · {row.status === 'valid' ? 'Lista' : row.status === 'duplicate' ? 'Duplicada' : 'Revisión'}{row.reason && ` · ${row.reason}`}
        </li>)}</ul>
      </div>
    </>}
  </Modal>;
}

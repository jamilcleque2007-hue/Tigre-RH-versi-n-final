import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AuthenticatedUser } from '../utils/authMiddleware.js';
import { isCalendarDate } from './certificationAssessmentPolicy.js';
import {
  listCertificationRoster, normalizeCertificationDni, recordCertificationAudit, type CertificationClient,
} from './certificationStore.js';

const historicalRow = z.object({
  dni: z.string().trim().max(100),
  campaign: z.string().trim().max(100),
  generation: z.string().trim().max(100).optional(),
  occurredOn: z.string().trim().max(100),
  score: z.union([z.number().finite(), z.string().trim().max(200)]).optional(),
  maxScore: z.union([z.number().finite(), z.string().trim().max(200)]).optional(),
  detail: z.string().trim().max(12000).optional(),
  sourceId: z.string().trim().max(200).optional(),
});

export const historicalImportSchema = z.object({
  origin: z.string().trim().min(1).max(200),
  rows: z.array(historicalRow).min(1).max(500),
});

type HistoricalInput = z.infer<typeof historicalImportSchema>;
type ClassifiedRow = {
  index: number;
  status: 'valid' | 'duplicate' | 'review';
  reason: string;
  participantId?: string;
  generationId?: string;
  fingerprint?: string;
};

export const inspectHistoricalForms = async (
  client: CertificationClient, input: HistoricalInput, user: AuthenticatedUser, save: boolean,
) => {
  const originKey = input.origin.toLocaleLowerCase('es');
  if (save) await client.query('SELECT pg_advisory_xact_lock(741468, hashtext($1))', [originKey]);
  const { generations, participants } = await listCertificationRoster(client);
  const generationById = new Map(generations.map((generation) => [generation.id, generation]));
  const byDni = new Map<string, typeof participants>();
  for (const person of participants) {
    if (person.isPeruvianDni === false) continue;
    const dni = normalizeCertificationDni(person.dni);
    if (!dni) continue;
    const list = byDni.get(dni);
    if (list) list.push(person);
    else byDni.set(dni, [person]);
  }
  const classified: ClassifiedRow[] = input.rows.map((row, index): ClassifiedRow => {
    const review = (reason: string): ClassifiedRow => ({ index, status: 'review', reason });
    const dni = normalizeCertificationDni(row.dni);
    if (!dni) return review('Falta un DNI peruano válido.');
    if (!isCalendarDate(row.occurredOn)) return review('Falta una fecha histórica fiable en formato AAAA-MM-DD.');
    const matches = (byDni.get(dni) || []).filter((person) => {
      const generation = generationById.get(person.generationId);
      return generation && generation.campaign === row.campaign
        && (!row.generation || generation.code === row.generation || generation.id === row.generation)
        && isCalendarDate(generation.startDate) && isCalendarDate(generation.endDate)
        && generation.startDate <= row.occurredOn && row.occurredOn <= generation.endDate;
    });
    if (matches.length !== 1) return review(matches.length ? 'Hay más de una inscripción compatible.' : 'No existe una inscripción compatible con esa campaña, fecha y generación.');
    const person = matches[0];
    if (person.review) return review('La identidad del DNI requiere revisión.');
    const fingerprint = createHash('sha256').update(JSON.stringify([
      originKey, person.generationId, person.id, row.occurredOn,
      row.sourceId || [row.score ?? null, row.maxScore ?? null, row.detail ?? ''],
    ])).digest('hex');
    return { index, status: 'valid', reason: '', participantId: person.id, generationId: person.generationId, fingerprint };
  });
  const fingerprints = classified.flatMap((row) => row.fingerprint ? [row.fingerprint] : []);
  const stored = fingerprints.length ? await client.query(
    'SELECT fingerprint FROM tigre_rh.cert_historical_form WHERE fingerprint = ANY($1::text[])', [fingerprints],
  ) : { rows: [] };
  const seen = new Set<string>((stored.rows as { fingerprint: string }[]).map((row) => row.fingerprint));
  let imported = 0;

  for (const row of classified) {
    if (!row.fingerprint) continue;
    if (seen.has(row.fingerprint)) {
      row.status = 'duplicate';
      row.reason = 'Origen y registro ya identificados.';
      continue;
    }
    seen.add(row.fingerprint);
    if (!save) continue;
    const source = input.rows[row.index];
    const { rowCount } = await client.query(`
      INSERT INTO tigre_rh.cert_historical_form
        (id, generation_id, participant_id, campaign, occurred_on, origin, fingerprint, content, imported_by)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (fingerprint) DO NOTHING
    `, [randomUUID(), row.generationId, row.participantId, source.campaign, source.occurredOn, input.origin, row.fingerprint,
      JSON.stringify({ score: source.score, maxScore: source.maxScore, detail: source.detail, sourceId: source.sourceId }), user.uid]);
    if (rowCount) imported++;
    else {
      row.status = 'duplicate';
      row.reason = 'Origen y registro ya identificados.';
    }
  }
  const counts = { valid: 0, duplicate: 0, review: 0 };
  for (const row of classified) counts[row.status]++;
  if (imported) await recordCertificationAudit(client, user.uid, 'forms.import', input.origin, { ...counts, imported });
  return { rows: classified.map(({ fingerprint: _fingerprint, ...row }) => row), counts, ...(save ? { imported } : {}) };
};

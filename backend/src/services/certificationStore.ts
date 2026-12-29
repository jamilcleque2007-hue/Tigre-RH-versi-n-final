import type { NextFunction, Response } from 'express';
import type { AuthenticatedRequest, AuthenticatedUser } from '../utils/authMiddleware.js';
import { getPostgresPool } from '../postgres.js';
import { ensureCertificationSchema } from './certificationSchema.js';
import {
  certificationKey, certificationTokenPattern, latestCertificationEnrollment, limaCertificationDate, normalizeCertificationDni,
  resolveCertificationCampaign, type CertificationCampaign, type CertificationGeneration,
  type CertificationKind, type CertificationParticipant, type CertificationReplacement,
} from './certificationPolicy.js';

export { ensureCertificationSchema, normalizeCertificationDni };
export type { CertificationCampaign, CertificationGeneration, CertificationKind, CertificationParticipant };

export type CertificationClient = {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[]; rowCount: number | null }>;
};

export class CertificationError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export const certificationRoute = (handler: (req: AuthenticatedRequest, res: Response) => unknown) =>
  async (req: AuthenticatedRequest, res: Response, _next: NextFunction) => {
    try {
      await handler(req, res);
    } catch (error) {
      if (error instanceof CertificationError) {
        res.status(error.status).json({ message: error.message });
      } else {
        const code = (error as { code?: unknown })?.code;
        if (code === '23505') {
          res.status(409).json({ message: 'El registro entra en conflicto con uno existente.' });
          return;
        }
        console.error('Certification request failed', typeof code === 'string' ? code : 'internal');
        res.status(500).json({ message: 'No fue posible procesar la operación de certificación.' });
      }
    }
  };

export const withCertificationTransaction = async <T>(action: (client: CertificationClient) => Promise<T>): Promise<T> => {
  await ensureCertificationSchema();
  const client = await getPostgresPool().connect();
  try {
    await client.query('BEGIN');
    const data = await action(client);
    await client.query('COMMIT');
    return data;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

type SourceDoc = { document_id: string; payload: Record<string, unknown>; collection_name: string };
const text = (value: unknown) => String(value ?? '').trim();
const ids = (...fields: unknown[]) => [...new Set(fields.flatMap((field) =>
  Array.isArray(field) ? field.map(text) : [text(field)]).filter(Boolean))];
const isCancelled = (flag: unknown) => ['anulado', 'anulada', 'cancelado', 'cancelada', 'reprogramado', 'reprogramada'].includes(certificationKey(flag));
const isCancelledRecord = (source: Record<string, unknown>) =>
  source.anulado === true || source.cancelado === true ||
  [source.estado, source.estado_inscripcion, source.inscripcion_estado, source.estado_final].some(isCancelled);

const getSourceCoordinatorIds = (data: Record<string, unknown>) =>
  ids(data.coordinador_id, data.coordinador_ids, data.coordinador_uid);

// La capacitación se agenda por día civil. Un timestamp de medianoche no debe moverla al día anterior.
const sessionDay = (value: unknown) => {
  const raw = text(value);
  const local = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw);
  const iso = /^(\d{4}-\d{2}-\d{2})(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.exec(raw);
  const day = local ? [local[3], local[2].padStart(2, '0'), local[1].padStart(2, '0')].join('-') : iso?.[1];
  if (!day || (iso && !Number.isFinite(Date.parse(raw)))) return '';
  const parsed = new Date(day + 'T00:00:00Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day ? day : '';
};

const rosterGeneration = (id: string, data: Record<string, unknown>): CertificationGeneration | null => {
  const campaign = resolveCertificationCampaign(data.campaña || data.campana);
  if (!campaign || isCancelledRecord(data)) return null;
  return {
    id, campaign, code: text(data.generation_code || data.nombre_generacion || id),
    startDate: sessionDay(data.fecha_inicio), endDate: sessionDay(data.fecha_fin),
    trainerIds: ids(data.formador_id, data.formador_ids, data.formador_capacitacion_inicial_ids, data.formador_ojt_ids),
    trainerName: text(data.formador_nombre) || ids(data.formador_nombres, data.formador_capacitacion_inicial_nombres, data.formador_ojt_nombres).join(', '),
    coordinatorIds: getSourceCoordinatorIds(data),
  };
};

const isDniRecord = (data: Record<string, unknown>) => {
  const kind = certificationKey(data.tipo_documento || data.document_type);
  return !kind || ['dni', 'documento nacional de identidad'].includes(kind);
};

// El supervisor evalúa inscripciones de una campaña. Formación también guarda CE
// en el campo dni, a veces sin tipo de documento. Nunca truncar el CE a ocho cifras.
const rolePlayKey = (data: Record<string, unknown>, campaign?: CertificationCampaign) => {
  if (!campaign) return null;
  const number = text(data.dni);
  const dni = isDniRecord(data) && normalizeCertificationDni(number);
  if (dni) return `${campaign}:dni:${dni}`;
  const kind = certificationKey(data.tipo_documento || data.document_type).replace(/\./g, '');
  if ((!kind || ['ce', 'carne de extranjeria', 'carnet de extranjeria'].includes(kind)) && /^\d{8,15}$/.test(number)) {
    return `${campaign}:ce:${number}`;
  }
  return null;
};

export const listCertificationRoster = async (client: CertificationClient, document?: string) => {
  const sourceDni = "regexp_replace(payload->>'dni', '^[[:space:]  ]+|[[:space:]  ]+$', '', 'g')";
  const result = await client.query<SourceDoc>(
    `SELECT document_id, collection_name, payload
     FROM tigre_rh.current_documents
     WHERE NOT is_deleted AND (collection_name='sessions'
        OR (collection_name='participants' AND ($1::text IS NULL OR
            (${sourceDni} ~ '^[0-9]{1,8}$' AND lpad(${sourceDni},8,'0')=$1))))`, [document ?? null],
  );
  const sources = new Map(result.rows.filter(({ collection_name }) => collection_name === 'sessions')
    .map(({ document_id, payload }) => [document_id, payload]));
  const generations: CertificationGeneration[] = [];
  for (const [id, data] of sources) {
    const generation = rosterGeneration(id, data);
    if (generation) generations.push(generation);
  }
  const campaignByGeneration = new Map(generations.map(({ id, campaign }) => [id, campaign]));
  type RosterEntry = Omit<CertificationParticipant, 'current' | 'review' | 'rolePlayBlock'> & {
    startDate: string; cancelled: boolean; rolePlayKey: string | null;
  };
  const candidates: RosterEntry[] = [];
  for (const { collection_name, document_id, payload } of result.rows) {
    if (collection_name !== 'participants') continue;
    const generationId = text(payload.training_session_id);
    const source = sources.get(generationId);
    if (!source) continue;
    candidates.push({
      id: document_id, generationId,
      dni: String(payload.dni ?? ''),
      name: [text(payload.nombres), text(payload.apellidos)].filter(Boolean).join(' ') || text(payload.nombre),
      city: text(payload.ciudad), phone: text(payload.celular), profile: text(payload.puesto),
      coordinator: text(payload.coordinador || source.coordinador_nombre),
      coordinatorIds: getSourceCoordinatorIds(payload),
      sourcePersonId: text(payload.selection_applicant_id || payload.persona_id || payload.ejecutivo_id),
      isPeruvianDni: isDniRecord(payload),
      rolePlayKey: rolePlayKey(payload, campaignByGeneration.get(generationId)),
      startDate: sessionDay(source.fecha_inicio),
      cancelled: isCancelledRecord(payload) || isCancelledRecord(source),
    });
  }
  const today = limaCertificationDate();
  const enrollmentsBy = (keyOf: (candidate: RosterEntry) => string | null) => {
    const groups = new Map<string, RosterEntry[]>();
    for (const candidate of candidates) {
      const key = keyOf(candidate);
      if (!key) continue;
      const matching = groups.get(key) || [];
      matching.push(candidate);
      groups.set(key, matching);
    }
    return new Map([...groups].map(([key, matching]) => [key, latestCertificationEnrollment(matching, today)]));
  };
  const currentByDni = enrollmentsBy(row => row.isPeruvianDni ? normalizeCertificationDni(row.dni) : null);
  const rolePlayByCampaign = enrollmentsBy(row => row.rolePlayKey);
  const participants: CertificationParticipant[] = candidates
    .filter((candidate) => campaignByGeneration.has(candidate.generationId) && !candidate.cancelled)
    .map(({ startDate, cancelled: _cancelled, rolePlayKey: key, ...candidate }) => {
      const dni = candidate.isPeruvianDni && normalizeCertificationDni(candidate.dni);
      const decision = dni ? currentByDni.get(dni) : undefined;
      const rolePlay = key ? rolePlayByCampaign.get(key) : undefined;
      const rolePlayBlock = !key ? 'Revisa el DNI o CE en la ficha del ejecutivo.'
        : !startDate ? 'Fecha de inicio inválida.'
        : startDate > today ? 'La capacitación aún no ha comenzado.'
        : rolePlay?.review ? 'Identidad en revisión por inscripciones duplicadas o datos en conflicto.'
        : rolePlay?.current?.id !== candidate.id ? 'Hay una inscripción más reciente en esta campaña.'
        : null;
      return { ...candidate, rolePlayBlock, current: decision?.current?.id === candidate.id
        && decision.current.generationId === candidate.generationId, review: !dni || decision?.review || false };
    });
  return { generations, participants };
};

const configuredForCertification = (user: AuthenticatedUser) => !user.module_access?.length
  ? !user.areas?.length || user.areas.includes('formacion')
  : user.module_access.includes('formacion:certificacion');

export const canUseCertificationPanel = (user: AuthenticatedUser) => user.rol === 'Administrador' ||
  (['Formador', 'Coordinador'].includes(user.rol) && configuredForCertification(user));

export const requireCertificationPanel = (user: AuthenticatedUser) => {
  if (!canUseCertificationPanel(user)) throw new CertificationError(403, 'Este perfil no puede acceder al Centro de Certificación.');
};

export const requireCertificationWrite = (user: AuthenticatedUser) => {
  requireCertificationPanel(user);
  if (user.module_view_only?.includes('formacion:certificacion')) throw new CertificationError(403, 'Este apartado es de solo vista.');
};

export const requireCertificationAdmin = (user: AuthenticatedUser) => {
  requireCertificationWrite(user);
  if (user.rol !== 'Administrador') throw new CertificationError(403, 'La operación requiere un administrador.');
};

export const certificationPermissions = (user: AuthenticatedUser) => {
  const writeable = !user.module_view_only?.includes('formacion:certificacion');
  const admin = user.rol === 'Administrador' && writeable;
  return {
    manageLinks: admin, manageReplacements: admin, manageIdentities: admin, manageCoordinatorScopes: admin,
    assign: writeable && ['Administrador', 'Formador'].includes(user.rol),
    editExams: writeable && ['Administrador', 'Formador'].includes(user.rol),
    export: ['Administrador', 'Coordinador'].includes(user.rol),
  };
};

export const listCertificationReplacements = async (client: CertificationClient) => (await client.query<CertificationReplacement>(
  `SELECT generation_id AS "generationId", trainer_id AS "trainerId", trainer_name AS "trainerName",
          starts_at::text AS "startsAt", ends_at::text AS "endsAt", reason
     FROM tigre_rh.certification_replacements
    ORDER BY starts_at DESC`,
)).rows;

export const getPanelScope = async (client: CertificationClient, user: AuthenticatedUser) => {
  requireCertificationPanel(user);
  const [roster, replacements, grants] = await Promise.all([
    listCertificationRoster(client),
    listCertificationReplacements(client),
    user.rol === 'Coordinador'
      ? client.query<{ generation_id: string }>('SELECT generation_id FROM tigre_rh.certification_coordinator_scopes WHERE uid = $1', [user.uid])
      : Promise.resolve({ rows: [] }),
  ]);
  const currentTime = Date.now();
  for (const generation of roster.generations) {
    const replacement = replacements.find((item) => item.generationId === generation.id &&
      Date.parse(item.startsAt) <= currentTime && Date.parse(item.endsAt) > currentTime);
    if (replacement) generation.activeReplacement = replacement;
  }
  const grantIds = new Set(grants.rows.map((row) => row.generation_id));
  const generationalScope = new Set(roster.generations.filter((generation) =>
    user.rol === 'Administrador' ||
    (user.rol === 'Formador' && (generation.trainerIds.includes(user.uid) || generation.activeReplacement?.trainerId === user.uid)) ||
    (user.rol === 'Coordinador' && (grantIds.has(generation.id) || generation.coordinatorIds.includes(user.uid)))).map(({ id }) => id));
  const participants = roster.participants.filter((candidate) => generationalScope.has(candidate.generationId) ||
    (user.rol === 'Coordinador' && candidate.coordinatorIds.includes(user.uid)));
  const visibleIds = new Set([...generationalScope, ...participants.map(({ generationId }) => generationId)]);
  const generations = roster.generations.filter(({ id }) => visibleIds.has(id));
  return { generations, participants, generationalScope, replacements: replacements.filter((item) => visibleIds.has(item.generationId)) };
};

export const requireCampaignEditor = async (client: CertificationClient, user: AuthenticatedUser, campaign: CertificationCampaign) => {
  requireCertificationWrite(user);
  if (user.rol === 'Administrador') return;
  if (user.rol !== 'Formador' || !(await getPanelScope(client, user)).generations.some((generation) => generation.campaign === campaign)) {
    throw new CertificationError(403, 'La campaña no está asignada a tu perfil.');
  }
};

export const recordCertificationAudit = async (
  client: CertificationClient, actorUid: string, action: string, target: string, details: Record<string, unknown> = {},
) => {
  await client.query(
    `INSERT INTO tigre_rh.certification_audit (actor_uid, action, target, details)
     VALUES ($1,$2,$3,$4::jsonb)`, [actorUid, action, target, JSON.stringify(details)],
  );
};

export const recordCertificationActivity = async (client: CertificationClient, data: {
  generation: CertificationGeneration; participant: CertificationParticipant;
  kind: CertificationKind; summary: Record<string, unknown>;
}) => {
  const { generation, participant, kind, summary } = data;
  await client.query(
    `INSERT INTO tigre_rh.certification_activities(generation_id,participant_id,kind,generation,participant,summary)
    VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6::jsonb)
    ON CONFLICT (generation_id,participant_id,kind) DO UPDATE
    SET summary=EXCLUDED.summary, recorded_at=now()`,
    [generation.id, participant.id, kind, JSON.stringify(generation), JSON.stringify(participant), JSON.stringify(summary)],
  );
};

type CertificationLink = { generationId: string; kind: CertificationKind; token: string; enabled: boolean };

const attempts = new Map<string, { expires: number; count: number }>();

export const limitCertificationAccess = (key: string, limit = 80) => {
  const time = Date.now();
  for (const [entry, value] of attempts) if (value.expires <= time) attempts.delete(entry);
  if (attempts.size >= 5000 && !attempts.has(key)) throw new CertificationError(429, 'Demasiadas solicitudes. Intenta de nuevo en un minuto.');
  const entry = attempts.get(key) || { expires: time + 60_000, count: 0 };
  attempts.set(key, entry);
  if (++entry.count > limit) throw new CertificationError(429, 'Demasiados intentos. Intenta de nuevo en un minuto.');
};

const readPublicLink = async (client: CertificationClient, token: string, kind?: CertificationKind) => {
  if (!certificationTokenPattern.test(token)) throw new CertificationError(404, 'El enlace está incompleto o no es válido.');
  const result = await client.query<CertificationLink>(
    `SELECT generation_id AS "generationId",kind,token::text,enabled
     FROM tigre_rh.certification_links WHERE token=$1::uuid AND enabled FOR SHARE`, [token],
  );
  const link = result.rows[0];
  if (!link || (kind && link.kind !== kind)) throw new CertificationError(404, 'El enlace está cerrado o no es válido. Solicita el enlace habilitado a Formación.');
  const { rows } = await client.query<{ payload: Record<string, unknown> }>(
    "SELECT payload FROM tigre_rh.current_documents WHERE collection_name='sessions' AND document_id=$1 AND NOT is_deleted", [link.generationId],
  );
  const generation = rows[0] && rosterGeneration(link.generationId, rows[0].payload);
  if (!generation) throw new CertificationError(404, 'La generación ya no está disponible.');
  if (!generation.startDate) throw new CertificationError(404, 'Formación debe verificar la fecha de inicio de la generación.');
  if (generation.startDate > limaCertificationDate()) throw new CertificationError(404, 'La capacitación aún no ha comenzado.');
  return { link, generation };
};

export const getPublicCertificationMetadata = readPublicLink;

export const getPublicCertificationLink = async (client: CertificationClient, token: string, kind?: CertificationKind) => {
  const context = await readPublicLink(client, token, kind);
  const roster = await listCertificationRoster(client);
  return { ...context, participants: roster.participants.filter((p) => p.generationId === context.generation.id) };
};

export const requireExecutiveAccess = async (
  client: CertificationClient, user: Pick<AuthenticatedUser, 'uid'>, token: string, kind: CertificationKind, dni?: string,
) => {
  limitCertificationAccess(`participant-${user.uid}`);
  const { link, generation } = await readPublicLink(client, token, kind);
  if (link.kind === 'certification') throw new CertificationError(403, 'No pudimos verificar tu inscripción vigente.');
  const normalized = normalizeCertificationDni(dni);
  if (!normalized) throw new CertificationError(403, 'No pudimos verificar tu inscripción vigente.');
  const result = await client.query<{ subject_id: string; dni: string }>(
    `SELECT i.subject_id,i.dni FROM tigre_rh.certification_identities i
     JOIN tigre_rh.current_documents u ON u.collection_name='users' AND u.document_id=i.uid AND NOT u.is_deleted
     WHERE i.kind='executive' AND i.generation_id=$1 AND i.uid=$2 AND i.dni=$3 AND u.payload->>'estado'='Activo'
     FOR SHARE OF i`, [generation.id, user.uid, normalized],
  );
  const identity = result.rows[0];
  const roster = identity ? await listCertificationRoster(client, normalized) : null;
  const participant = roster?.participants.find((row) => row.id === identity.subject_id && row.generationId === generation.id && row.current);
  if (!participant) throw new CertificationError(403, 'No pudimos verificar tu inscripción vigente.');
  return { link, generation, participant };
};

import type { AuthenticatedUser } from '../utils/authMiddleware.js';
import {
  type CertificationClient, CertificationError, certificationPermissions, getPanelScope, listCertificationRoster, recordCertificationAudit,
} from './certificationStore.js';
import {
  type CertificationGeneration, type CertificationKind, type CertificationParticipant,
  type CertificationReplacement, certificationKinds, certificationCampaigns, certificationKey, certificationRubric, normalizeCertificationDni,
} from './certificationPolicy.js';
import { getCertificationHistory, listCertificationAssignments, listCertificationSupervisors } from './certificationRolePlay.js';

type Link = { generationId: string; kind: CertificationKind; enabled: boolean; token: string };
type Identity = { kind: 'executive' | 'supervisor'; generationId: string; subjectId: string };
type Activity = {
  participantId: string; generationId: string; kind: CertificationKind;
  summary: Record<string, unknown>; generation: CertificationGeneration; participant: CertificationParticipant;
};
type Account = { id: string; name: string; role: string };
const pairKey = (generationId: string, participantId: string) => JSON.stringify([generationId, participantId]);

const listCertificationAccounts = async (client: CertificationClient, role?: string, ids?: string[]) => (await client.query<Account>(
  `SELECT document_id AS id,COALESCE(payload->>'nombre',document_id) AS name,payload->>'rol' AS role
    FROM tigre_rh.current_documents WHERE collection_name='users' AND NOT is_deleted
    AND payload->>'estado'='Activo' AND ($1::text IS NULL OR payload->>'rol'=$1)
    AND ($2::text[] IS NULL OR document_id=ANY($2::text[]))
    ORDER BY payload->>'nombre',document_id`, [role ?? null, ids ?? null],
)).rows;

export const requirePanelGeneration = async (client: CertificationClient, user: AuthenticatedUser, id: string) => {
  const scope = await getPanelScope(client, user);
  const generation = scope.generations.find((row) => row.id === id);
  if (!generation) throw new CertificationError(404, 'Generación fuera de tu ámbito.');
  return { generation, scope };
};

const privateActivity = (scope: Awaited<ReturnType<typeof getPanelScope>>, user: AuthenticatedUser, row: Activity) => {
  if (user.rol === 'Administrador') return true;
  const generation = scope.generations.find(({ id }) => id === row.generationId);
  if (!generation) return false;
  return scope.generationalScope.has(generation.id) || row.participant.coordinatorIds.includes(user.uid);
};

// Repair gaps in older generations without replacing existing URLs or state.
const ensureLinks = async (client: CertificationClient, ids: string[]) => {
  await client.query(
    `INSERT INTO tigre_rh.certification_links (generation_id, kind)
     SELECT g.id, k.kind FROM unnest($1::text[]) g(id) CROSS JOIN unnest($2::text[]) k(kind)
     WHERE NOT EXISTS (SELECT 1 FROM tigre_rh.certification_links l WHERE l.generation_id=g.id AND l.kind=k.kind)
     ORDER BY g.id, k.kind ON CONFLICT (generation_id,kind) DO NOTHING`, [ids, certificationKinds],
  );
};

export const certificationWorkspace = async (client: CertificationClient, user: AuthenticatedUser) => {
  const scope = await getPanelScope(client, user);
  const permissions = certificationPermissions(user);
  const generationIds = scope.generations.map(({ id }) => id);
  await ensureLinks(client, generationIds);
  const surveys = await client.query<{ id: string; label: string }>(
    `SELECT DISTINCT payload->>'training_session_id' AS id,
      CASE WHEN payload->>'survey_type'='ojt' THEN 'OJT' ELSE 'Inicial' END || ': ' || (payload->>'estado') AS label
     FROM tigre_rh.current_documents WHERE collection_name='surveys' AND NOT is_deleted
       AND payload->>'training_session_id'=ANY($1::text[]) AND payload->>'estado' IS NOT NULL
     ORDER BY id, label`, [generationIds],
  );
  const surveyStatus = new Map<string, string[]>();
  for (const { id, label } of surveys.rows) surveyStatus.set(id, [...(surveyStatus.get(id) || []), label]);
  const [links, assignments, activities, supervisors, accounts, coordinatorScopes, identities] = await Promise.all([
    client.query<Link>(
      `SELECT generation_id AS "generationId",kind,enabled,token::text
       FROM tigre_rh.certification_links WHERE generation_id=ANY($1::text[])`, [generationIds],
    ),
    listCertificationAssignments(client, generationIds),
    client.query<Activity>(
      `SELECT generation_id AS "generationId",participant_id AS "participantId",kind,summary,generation,participant
       FROM tigre_rh.certification_activities WHERE ($1::boolean OR generation_id=ANY($2::text[]))`,
      [user.rol === 'Administrador', generationIds],
    ),
    listCertificationSupervisors(client),
    permissions.manageIdentities ? listCertificationAccounts(client) : [],
    permissions.manageCoordinatorScopes ? client.query<{ uid: string; generationId: string }>(
      'SELECT uid,generation_id AS "generationId" FROM tigre_rh.certification_coordinator_scopes',
    ) : { rows: [] },
    permissions.manageIdentities ? client.query<Identity>(
      `SELECT kind,generation_id AS "generationId",subject_id AS "subjectId" FROM tigre_rh.certification_identities`,
    ) : { rows: [] },
  ]);
  const generations = new Map(scope.generations.map((value) => [value.id, value]));
  const participants = new Map(scope.participants.map((row) => [pairKey(row.generationId, row.id), { ...row }]));
  const summaries = new Map<string, Partial<Record<CertificationKind, Record<string, unknown>>>>();
  for (const row of activities.rows) {
    if (!privateActivity(scope, user, row)) continue;
    const key = pairKey(row.generationId, row.participantId);
    if (!generations.has(row.generationId)) generations.set(row.generationId, { ...row.generation, activeReplacement: undefined });
    if (!participants.has(key)) participants.set(key, { ...row.participant, current: false, rolePlayBlock: 'Inscripción histórica sin matrícula activa.' });
    summaries.set(key, { ...summaries.get(key), [row.kind]: row.summary });
  }
  const assigned = new Map(assignments.map((value) => [pairKey(value.generationId, value.participantId), value.supervisorId]));
  const verified = new Set(identities.rows.filter((row) => row.kind === 'executive')
    .map((row) => pairKey(row.generationId, row.subjectId)));
  const campaigns = user.rol === 'Administrador'
    ? [...certificationCampaigns]
    : [...new Set(scope.generations.map(({ campaign }) => campaign))];
  const scopedTrainers = new Map<string, { id: string; name: string }>();
  for (const generation of generations.values()) {
    for (const id of generation.trainerIds) {
      scopedTrainers.set(id, { id, name: generation.trainerName || id });
    }
    if (generation.activeReplacement) {
      const { trainerId: id, trainerName: name } = generation.activeReplacement;
      scopedTrainers.set(id, { id, name });
    }
  }
  const activeTrainers = permissions.manageIdentities
    ? accounts.filter((account) => account.role === 'Formador')
    : await listCertificationAccounts(client, 'Formador', [...scopedTrainers.keys()]);
  for (const { id, name } of activeTrainers) scopedTrainers.set(id, { id, name });
  return {
    permissions, campaigns, generations: [...generations.values()].map(group => ({ ...group, surveyStatus: surveyStatus.get(group.id) })),
    participants: [...participants].map(([key, row]) => ({
      ...row, ...summaries.get(key), supervisorId: assigned.get(key),
      ...(permissions.manageIdentities ? { identityVerified: verified.has(key) } : {}),
    })),
    links: links.rows.map(({ token, ...link }) => ({
      ...link, ...(permissions.manageLinks || (link.enabled && ['Administrador', 'Formador'].includes(user.rol)) ? { token } : {}),
    })),
    replacements: scope.replacements,
    supervisors: supervisors.filter((row) => row.campaigns.some((campaign) => campaigns.includes(campaign as typeof campaigns[number]))),
    accounts, trainers: [...scopedTrainers.values()], coordinatorScopes: coordinatorScopes.rows,
    criteria: certificationRubric,
  };
};

export const changeCertificationLink = async (
  client: CertificationClient, user: AuthenticatedUser,
  generationId: string, kind: CertificationKind, enabled: boolean,
) => {
  const { generation } = await requirePanelGeneration(client, user, generationId);
  await ensureLinks(client, [generationId]);
  const link = (await client.query<Link>(
    `SELECT generation_id AS "generationId",kind,enabled,token::text
      FROM tigre_rh.certification_links WHERE generation_id=$1 AND kind=$2 FOR UPDATE`, [generationId, kind],
  )).rows[0];
  if (!link) throw new CertificationError(404, 'Enlace no encontrado.');
  if (link.enabled === enabled) return { generationId, kind, enabled, ...(enabled ? { token: link.token } : {}) };
  if (enabled) {
    const assessment = await import('./certificationAssessments.js');
    if (kind === 'exam' && !await assessment.getExamLinkReady(client, generation.campaign)) {
      throw new CertificationError(422, 'Publica un examen completo antes de habilitar el enlace.');
    }
    if (kind === 'conformity' && !await assessment.getConformityLinkReady(client, generation.campaign)) {
      throw new CertificationError(422, 'Valida y publica el texto de conformidad antes de habilitar el enlace.');
    }
    const proof = kind === 'certification'
      ? await client.query(
        `SELECT 1 FROM tigre_rh.certification_assignments a
         JOIN tigre_rh.certification_identities i ON i.kind='supervisor' AND i.generation_id='' AND a.supervisor_id=i.subject_id
         JOIN tigre_rh.current_documents u ON u.collection_name='users' AND u.document_id=i.uid AND NOT u.is_deleted
         WHERE a.generation_id=$1 AND u.payload->>'estado'='Activo' LIMIT 1`, [generation.id],
      )
      : await client.query(
        `SELECT 1 FROM tigre_rh.certification_identities i
         JOIN tigre_rh.current_documents u ON u.collection_name='users' AND u.document_id=i.uid AND NOT u.is_deleted
         WHERE i.kind='executive' AND i.generation_id=$1 AND u.payload->>'estado'='Activo' LIMIT 1`, [generation.id],
      );
    if (!proof.rows.length) {
      throw new CertificationError(422, kind === 'certification'
        ? 'Asigna ejecutivos a un supervisor con cuenta verificada antes de habilitar.'
        : 'Verifica la cuenta de una inscripción de esta generación antes de habilitar.');
    }
  }
  const updated = (await client.query<{ token: string }>(
    `UPDATE tigre_rh.certification_links SET enabled=$3,
       updated_at=now(),updated_by=$4 WHERE generation_id=$1 AND kind=$2 RETURNING token::text`,
    [generationId, kind, enabled, user.uid],
  )).rows[0];
  await recordCertificationAudit(client, user.uid, enabled ? 'link.enabled' : 'link.disabled', generationId, { kind });
  return { generationId, kind, enabled, ...(enabled ? { token: updated.token } : {}) };
};

export const createCertificationReplacement = async (client: CertificationClient, user: AuthenticatedUser, input: {
  generationId: string; trainerId: string; startsAt: string; endsAt: string; reason: string;
}) => {
  await requirePanelGeneration(client, user, input.generationId);
  const account = (await listCertificationAccounts(client, 'Formador')).find(({ id }) => id === input.trainerId);
  if (!account) throw new CertificationError(422, 'Selecciona un formador activo.');
  if (Date.parse(input.endsAt) <= Date.parse(input.startsAt) || Date.parse(input.endsAt) <= Date.now()) {
    throw new CertificationError(422, 'Selecciona una vigencia futura con fecha de fin posterior al inicio.');
  }
  await client.query(
    "SELECT generation_id FROM tigre_rh.certification_links WHERE generation_id=$1 AND kind='certification' FOR UPDATE", [input.generationId],
  );
  const overlaps = await client.query(
    `SELECT 1 FROM tigre_rh.certification_replacements WHERE generation_id=$1 AND starts_at < $3::timestamptz AND ends_at > $2::timestamptz LIMIT 1`,
    [input.generationId, input.startsAt, input.endsAt],
  );
  if (overlaps.rows.length) throw new CertificationError(409, 'Ya existe un reemplazo durante esa vigencia.');
  const replacement: CertificationReplacement = { ...input, trainerName: account.name };
  await client.query(
    `INSERT INTO tigre_rh.certification_replacements(generation_id,trainer_id,trainer_name,starts_at,ends_at,reason,created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [replacement.generationId, replacement.trainerId, replacement.trainerName, replacement.startsAt, replacement.endsAt, replacement.reason, user.uid],
  );
  await recordCertificationAudit(client, user.uid, 'trainer.replacement', input.generationId, replacement);
  return { replacement };
};

export const setCertificationCoordinatorScope = async (client: CertificationClient, user: AuthenticatedUser, input: {
  uid: string; generationIds: string[]; reason: string;
}) => {
  const [accounts, roster] = await Promise.all([listCertificationAccounts(client, 'Coordinador'), listCertificationRoster(client)]);
  if (!accounts.some(({ id }) => id === input.uid)) throw new CertificationError(422, 'Selecciona un coordinador activo.');
  const allowed = new Set(roster.generations.map(({ id }) => id));
  if (input.generationIds.some((id) => !allowed.has(id))) throw new CertificationError(422, 'Selecciona una generación válida.');
  await client.query("SELECT pg_advisory_xact_lock(hashtext('certification_coordinator'), hashtext($1))", [input.uid]);
  const previous = await client.query<{ generation_id: string }>(
    'SELECT generation_id FROM tigre_rh.certification_coordinator_scopes WHERE uid=$1', [input.uid],
  );
  await client.query('DELETE FROM tigre_rh.certification_coordinator_scopes WHERE uid=$1 AND NOT (generation_id=ANY($2::text[]))',
    [input.uid, input.generationIds]);
  await client.query(
    `INSERT INTO tigre_rh.certification_coordinator_scopes(uid,generation_id)
     SELECT $1,gen FROM unnest($2::text[]) AS gen ON CONFLICT DO NOTHING`, [input.uid, input.generationIds],
  );
  await recordCertificationAudit(client, user.uid, 'coordinator.scope_changed', input.uid, {
    generationIds: input.generationIds, previous: previous.rows.map((row) => row.generation_id), reason: input.reason,
  });
  return { updated: true };
};

export const bindCertificationIdentity = async (client: CertificationClient, user: AuthenticatedUser, input: {
  uid: string; generationId: string; participantId?: string; supervisorId?: string; reason: string;
}) => {
  const { generation, scope } = await requirePanelGeneration(client, user, input.generationId);
  if (!input.uid || !(await listCertificationAccounts(client)).some((row) => row.id === input.uid)) {
    throw new CertificationError(422, 'Selecciona una cuenta activa cuya identidad hayas comprobado.');
  }
  const kind = input.participantId ? 'executive' : 'supervisor';
  const scopeId = kind === 'executive' ? input.generationId : '';
  const subjectId = input.participantId || input.supervisorId || '';
  const participant = scope.participants.find((row) => row.generationId === input.generationId && row.id === subjectId);
  const dni = normalizeCertificationDni(participant?.dni);
  if (kind === 'executive' && (!participant || !dni || participant.review)) {
    throw new CertificationError(422, 'La inscripción no tiene un DNI verificable o requiere revisión.');
  }
  if (kind === 'supervisor' && !(await listCertificationSupervisors(client))
    .some((row) => row.id === subjectId && row.campaigns.includes(generation.campaign))) {
    throw new CertificationError(422, 'Selecciona un supervisor de la campaña.');
  }
  await client.query("SELECT pg_advisory_xact_lock(hashtext('certification_identity'), hashtext($1))", [input.uid]);
  const conflict = kind === 'executive' ? await client.query(
    "SELECT 1 FROM tigre_rh.certification_identities WHERE kind='executive' AND uid=$1 AND dni<>$2 LIMIT 1", [input.uid, dni],
  ) : { rows: [] };
  if (conflict.rows.length) throw new CertificationError(409, 'Esta cuenta ya está vinculada con otro DNI.');
  const previous = await client.query<{ uid: string }>(
    'SELECT uid FROM tigre_rh.certification_identities WHERE kind=$1 AND generation_id=$2 AND subject_id=$3 FOR UPDATE',
    [kind, scopeId, subjectId],
  );
  await client.query(
    `INSERT INTO tigre_rh.certification_identities(kind,generation_id,subject_id,uid,dni,verified_by)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT (kind,generation_id,subject_id) DO UPDATE
      SET uid=EXCLUDED.uid,dni=EXCLUDED.dni,verified_by=EXCLUDED.verified_by,verified_at=now()`,
    [kind, scopeId, subjectId, input.uid, dni, user.uid],
  );
  await recordCertificationAudit(client, user.uid, 'identity.verified', subjectId, {
    kind, generationId: input.generationId, uid: input.uid, previousUid: previous.rows[0]?.uid, reason: input.reason,
  });
  return { verified: true };
};

export const certificationParticipantHistory = async (
  client: CertificationClient, user: AuthenticatedUser, participantId: string, generationId?: string,
) => {
  const workspace = await certificationWorkspace(client, user);
  const target = workspace.participants.find((row) => row.id === participantId && (!generationId || row.generationId === generationId));
  if (!target) throw new CertificationError(404, 'Inscripción fuera de tu ámbito.');
  const targetDni = normalizeCertificationDni(target.dni);
  const matches = workspace.participants.filter((row) => (row.id === target.id && row.generationId === target.generationId) ||
    (targetDni && targetDni === normalizeCertificationDni(row.dni) && !target.review && !row.review &&
      (target.sourcePersonId && row.sourcePersonId
        ? target.sourcePersonId === row.sourcePersonId
        : certificationKey(target.name) === certificationKey(row.name))));
  return { history: await Promise.all(matches.map((row) => historyFor(client,
    workspace.generations.find(({ id }) => id === row.generationId)!, row,
  ))) };
};

const historyFor = async (client: CertificationClient, generation: CertificationGeneration, participant: CertificationParticipant) => {
  const assessment = await import('./certificationAssessments.js');
  const [details, certifications] = await Promise.all([
    assessment.getAssessmentHistory(client, generation.id, participant.id),
    getCertificationHistory(client, generation.id, participant.id),
  ]);
  return { generation, participant, examAttempts: details.attempts, conformities: details.conformity ? [details.conformity] : [], historical: details.historical, certifications };
};

const spreadsheetCell = (value: string | number | null | undefined) =>
  typeof value === 'string' && /^[\s\u0000-\u001f]*[=+\-@]/.test(value) ? `'${value}` : value ?? '';

export const exportCertificationWorkspace = async (
  client: CertificationClient, user: AuthenticatedUser,
  selection: { participantIds?: string[]; enrollments?: { generationId: string; participantId: string }[] },
) => {
  if (!['Administrador', 'Coordinador'].includes(user.rol)) {
    throw new CertificationError(403, 'No tienes permiso para exportar esta información.');
  }
  const workspace = await certificationWorkspace(client, user);
  const selectedIds = new Set(selection.participantIds || []);
  const selectedEnrollmentKeys = new Set(selection.enrollments?.map((row) => pairKey(row.generationId, row.participantId)));
  const participants = workspace.participants.filter((row) => selection.enrollments
    ? selectedEnrollmentKeys.has(pairKey(row.generationId, row.id)) : selectedIds.has(row.id));
  const sheetRows: { name: string; rows: (string | number | null | undefined)[][] }[] = [
    { name: 'Resumen por inscripción', rows: [[
      'Ejecutivo', 'DNI', 'Ciudad', 'Perfil', 'Celular', 'Campaña', 'Generación', 'Inicio', 'Fin',
      'Formador', 'Supervisor', 'Coordinador', 'Versión examen', 'Intento vigente', 'Nota /20',
      'Estado examen', 'Declaración', 'Cobertura %', 'Observaciones', 'Fecha certificación',
      'Nota role play /20', 'Resultado role play', 'Feedback',
    ]] },
    { name: 'Examen y conformidad', rows: [[
      'DNI', 'Ejecutivo', 'Campaña', 'Generación', 'Proceso', 'Versión', 'Intento', 'Fecha', 'Ítem', 'Respuesta',
      'Puntaje máximo', 'Puntaje obtenido', 'Tema de refuerzo', 'Estado o declaración', 'Observaciones',
    ]] },
    { name: 'Certificación por criterio', rows: [[
      'DNI', 'Ejecutivo', 'Campaña', 'Generación', 'Supervisor', 'Fecha', 'Revisión', 'Criterio', 'Peso %',
      'Puntaje máximo', 'Puntaje obtenido', 'Resultado', 'Feedback', 'Motivo de corrección',
    ]] },
  ];
  const generationById = new Map(workspace.generations.map((generation) => [generation.id, generation]));
  const supervisorById = new Map(workspace.supervisors.map((supervisor) => [supervisor.id, supervisor.name]));
  for (const participant of participants) {
    const generation = generationById.get(participant.generationId)!;
    const history = await historyFor(client, generation, participant);
    const exam = history.examAttempts.filter(({ submittedAt }) => submittedAt).at(-1);
    const conformity = history.conformities[0];
    const certification = history.certifications[0];
    const identity = [participant.dni, participant.name, generation.campaign, generation.code];
    sheetRows[0].rows.push([
      participant.name, participant.dni, participant.city, participant.profile, participant.phone,
      generation.campaign, generation.code, generation.startDate, generation.endDate, generation.trainerName,
      certification?.supervisorName || supervisorById.get(participant.supervisorId || ''), participant.coordinator,
      exam?.version, exam?.number, exam?.total, exam?.status, conformity?.declaration, conformity?.coverage,
      conformity?.observations, certification?.certificationDate, certification?.score,
      certification?.status || (participant.supervisorId ? 'Pendiente' : 'Sin asignar'), certification?.feedback,
    ]);
    for (const attempt of history.examAttempts) {
      for (const question of attempt.questions) {
        const answer = attempt.answers[question.id];
        const response = Array.isArray(answer) ? answer.map((value, index) => {
          const option = question.options[value];
          if (!option) return '';
          return question.type === 'grid' ? `${question.rows[index]} · ${option}` : option;
        }).filter(Boolean).join(' | ') : answer;
        sheetRows[1].rows.push([...identity, attempt.title, attempt.version, attempt.number, attempt.submittedAt || attempt.startedAt,
          question.prompt || (question.image ? 'Pregunta con imagen' : ''), response, question.points, 'earned' in question ? question.earned : null,
          'reinforcement' in question ? question.reinforcement : '', attempt.status, '']);
      }
    }
    if (conformity) for (const [index, topic] of conformity.topics.entries()) {
      sheetRows[1].rows.push([...identity, 'Conformidad', conformity.version, null, conformity.acceptedAt,
        topic, conformity.answers?.[index], null, null, '', conformity.declaration, conformity.observations]);
    }
    for (const entry of history.historical) {
      const content = entry.content;
      sheetRows[1].rows.push([...identity, 'Histórico de Forms', null, null, entry.occurredOn,
        '', typeof content.detail === 'string' ? content.detail : '', typeof content.maxScore === 'number' ? content.maxScore : null,
        typeof content.score === 'number' || typeof content.score === 'string' ? content.score : null, '', entry.origin, '']);
    }
    for (const result of history.certifications) for (const [index, rubric] of certificationRubric.entries()) {
      sheetRows[2].rows.push([...identity, result.supervisorName, result.certificationDate, result.revision, rubric.item,
        25, 5, result.scores[index], result.status, result.feedback, result.reason]);
    }
  }
  return { sheets: sheetRows.map(({ name, rows }) => ({ name, rows: rows.map((row) => row.map(spreadsheetCell)) })) };
};

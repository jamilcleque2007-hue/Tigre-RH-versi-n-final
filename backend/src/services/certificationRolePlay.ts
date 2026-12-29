import { randomUUID } from 'node:crypto';
import type { AuthenticatedUser } from '../utils/authMiddleware.js';
import {
  type CertificationClient, CertificationError, getPublicCertificationLink, limitCertificationAccess,
  recordCertificationActivity, recordCertificationAudit,
} from './certificationStore.js';
import {
  type CertificationGeneration, type CertificationParticipant, type CertificationResult,
  certificationScore, limaCertificationDate,
} from './certificationPolicy.js';

export type CertificationSupervisor = { id: string; name: string; campaigns: string[]; verified: boolean };

export const listCertificationSupervisors = async (client: CertificationClient) =>
  (await client.query<CertificationSupervisor>(
    `SELECT supervisor.id,supervisor.name,supervisor.campaigns,identity.uid IS NOT NULL AS verified
       FROM tigre_rh.certification_supervisors supervisor
       LEFT JOIN tigre_rh.certification_identities identity
         ON identity.kind='supervisor' AND identity.generation_id='' AND identity.subject_id=supervisor.id
       ORDER BY supervisor.name`,
  )).rows;

type Assignment = { generationId: string; participantId: string; supervisorId: string };

export const listCertificationAssignments = async (client: CertificationClient, generationIds: string[]) =>
  (await client.query<Assignment>(
    `SELECT generation_id AS "generationId", participant_id AS "participantId", supervisor_id AS "supervisorId"
       FROM tigre_rh.certification_assignments WHERE generation_id=ANY($1::text[])`, [generationIds],
  )).rows;

const getSupervisorAccess = async (client: CertificationClient, user: AuthenticatedUser, token: string) => {
  limitCertificationAccess(`supervisor-${user.uid}`);
  const { generation, participants } = await getPublicCertificationLink(client, token, 'certification');
  const result = await client.query<CertificationSupervisor>(
    `SELECT s.id,s.name,s.campaigns,TRUE AS verified
       FROM tigre_rh.certification_identities i
       JOIN tigre_rh.certification_supervisors s ON i.subject_id=s.id
       JOIN tigre_rh.current_documents u ON u.collection_name='users' AND u.document_id=i.uid AND NOT u.is_deleted
      WHERE i.kind='supervisor' AND i.generation_id='' AND i.uid=$1 AND $2=ANY(s.campaigns)
        AND u.payload->>'estado'='Activo'
        AND EXISTS (SELECT 1 FROM tigre_rh.certification_assignments a
           WHERE a.supervisor_id=s.id AND a.generation_id=$3)
      FOR SHARE OF i`, [user.uid, generation.campaign, generation.id],
  );
  const supervisor = result.rows[0];
  if (!supervisor) throw new CertificationError(403, 'Tu cuenta no está autorizada para esta lista.');
  return { generation, participants, supervisor: { id: supervisor.id, name: supervisor.name } };
};

export const publicCertificationSupervisors = async (client: CertificationClient, user: AuthenticatedUser, token: string) => ({
  supervisors: [(await getSupervisorAccess(client, user, token)).supervisor],
});

export const publicCertificationAssignment = async (
  client: CertificationClient, user: AuthenticatedUser, token: string, supervisorId: string,
) => {
  const { generation, participants, supervisor } = await getSupervisorAccess(client, user, token);
  if (!supervisorId || supervisor.id !== supervisorId) throw new CertificationError(403, 'Tu cuenta no está autorizada para esta lista.');
  const rows = await client.query<{ participant_id: string; payload: CertificationResult | null }>(
    `SELECT a.participant_id,r.payload
       FROM tigre_rh.certification_assignments a
       LEFT JOIN LATERAL (SELECT payload FROM tigre_rh.certification_results
         WHERE generation_id=a.generation_id AND participant_id=a.participant_id ORDER BY revision DESC LIMIT 1) r ON TRUE
       WHERE a.generation_id=$1 AND a.supervisor_id=$2`, [generation.id, supervisor.id],
  );
  const assignments = new Map(rows.rows.map((row) => [row.participant_id, row.payload]));
  return { generation, supervisor, participants: participants.filter(({ id, rolePlayBlock }) => rolePlayBlock === null && assignments.has(id))
    .map((participant) => ({ ...participant, certification: assignments.get(participant.id) || undefined })) };
};

export const assignCertificationParticipants = async (
  client: CertificationClient, user: AuthenticatedUser, input: {
    generation: CertificationGeneration; participantIds: string[]; supervisorId: string; participants: CertificationParticipant[];
  },
) => {
  const { generation, participantIds, supervisorId, participants } = input;
  const supervisor = (await listCertificationSupervisors(client)).find((row) => row.id === supervisorId && row.campaigns.includes(generation.campaign));
  if (!supervisor) throw new CertificationError(422, 'Selecciona un supervisor de la campaña.');
  const roster = new Map(participants.filter(row => row.generationId === generation.id).map(row => [row.id, row]));
  for (const id of participantIds) {
    const participant = roster.get(id);
    if (!participant || participant.rolePlayBlock !== null) {
      throw new CertificationError(409, participant?.rolePlayBlock || 'La inscripción ya no está vigente en esta generación.');
    }
  }
  await client.query(
    "SELECT generation_id FROM tigre_rh.certification_links WHERE generation_id=$1 AND kind='certification' FOR UPDATE",
    [generation.id],
  );
  const assignments = await client.query<{ participant_id: string; supervisor_id: string }>(
    `SELECT participant_id,supervisor_id FROM tigre_rh.certification_assignments
     WHERE generation_id=$1 AND participant_id=ANY($2::text[]) FOR UPDATE`, [generation.id, participantIds],
  );
  const saved = await client.query(
    `SELECT 1 FROM tigre_rh.certification_results
     WHERE generation_id=$1 AND participant_id=ANY($2::text[]) LIMIT 1`,
    [generation.id, participantIds],
  );
  if (saved.rows.length) throw new CertificationError(409, 'Solo se pueden reasignar participantes pendientes de evaluación.');
  await client.query(
    `INSERT INTO tigre_rh.certification_assignments(generation_id,participant_id,supervisor_id,assigned_by)
      SELECT $1,candidate,$3,$4 FROM unnest($2::text[]) AS candidate
      ON CONFLICT (generation_id,participant_id) DO UPDATE SET supervisor_id=EXCLUDED.supervisor_id,
        assigned_by=EXCLUDED.assigned_by,assigned_at=now()`,
    [generation.id, participantIds, supervisor.id, user.uid],
  );
  await recordCertificationAudit(client, user.uid, 'supervisor.assigned', generation.id, {
    participantIds, supervisorId: supervisor.id, previous: assignments.rows,
  });
  return { assigned: participantIds.length };
};

export const getCertificationHistory = async (client: CertificationClient, generationId: string, participantId: string) =>
  (await client.query<{ payload: CertificationResult }>(
    `SELECT payload FROM tigre_rh.certification_results
     WHERE generation_id=$1 AND participant_id=$2 ORDER BY revision DESC`, [generationId, participantId],
  )).rows.map(({ payload }) => payload);

const saveCertificationResult = async (
  client: CertificationClient, user: AuthenticatedUser, input: {
    generation: CertificationGeneration; participant: CertificationParticipant; supervisor: { id: string; name: string };
    scores: number[]; feedback: string; previous?: CertificationResult; reason?: string;
  },
) => {
  const { generation, participant, supervisor, scores, feedback, previous, reason } = input;
  const calculated = certificationScore(scores, feedback);
  if (!calculated) throw new CertificationError(422, 'Califica los cuatro criterios. Si el total es menor a 16, describe el punto a reforzar con al menos 5 letras o números.');
  const now = new Date();
  const result: CertificationResult = {
    ...calculated,
    id: randomUUID(), generationId: generation.id, participantId: participant.id,
    supervisorId: supervisor.id, supervisorName: supervisor.name,
    scores, completedAt: previous?.completedAt || now.toISOString(),
    certificationDate: previous?.certificationDate || limaCertificationDate(now),
    revision: (previous?.revision || 0) + 1, ...(reason ? { reason } : {}),
  };
  await client.query(
    `INSERT INTO tigre_rh.certification_results (id,generation_id,participant_id,revision,payload,created_by)
      VALUES ($1,$2,$3,$4,$5::jsonb,$6)`, [result.id, generation.id, participant.id, result.revision, JSON.stringify(result), user.uid],
  );
  await recordCertificationActivity(client, { generation, participant, kind: 'certification', summary: result });
  await recordCertificationAudit(client, user.uid, previous ? 'roleplay.corrected' : 'roleplay.submitted', result.id, previous ? { previous, reason } : {
    generationId: generation.id, participantId: participant.id, supervisorId: supervisor.id,
  });
  return result;
};

export const submitPublicCertification = async (
  client: CertificationClient, user: AuthenticatedUser, token: string,
  data: { supervisorId: string; participantId: string; scores: number[]; feedback: string },
) => {
  const { generation, participants, supervisor } = await getSupervisorAccess(client, user, token);
  if (data.supervisorId !== supervisor.id) throw new CertificationError(403, 'Tu cuenta no está autorizada para esta evaluación.');
  const participant = participants.find(({ id, rolePlayBlock }) => id === data.participantId && rolePlayBlock === null);
  const assignment = await client.query<{ supervisor_id: string }>(
    `SELECT supervisor_id FROM tigre_rh.certification_assignments
     WHERE generation_id=$1 AND participant_id=$2 FOR UPDATE`, [generation.id, data.participantId],
  );
  if (!participant || assignment.rows[0]?.supervisor_id !== supervisor.id) {
    throw new CertificationError(403, 'Tu cuenta no está autorizada para esta evaluación.');
  }
  const [previous] = await getCertificationHistory(client, generation.id, participant.id);
  if (previous) {
    if (previous.feedback === data.feedback.trim() && previous.scores.every((score, i) => score === data.scores[i])) return previous;
    throw new CertificationError(409, 'Este ejecutivo ya tiene una evaluación guardada.');
  }
  return saveCertificationResult(client, user, { generation, participant, supervisor, ...data });
};

export const correctCertificationResult = async (
  client: CertificationClient, user: AuthenticatedUser,
  data: { generation: CertificationGeneration; participant: CertificationParticipant; scores: number[]; feedback: string; reason: string },
) => {
  await client.query(
    `SELECT supervisor_id FROM tigre_rh.certification_assignments
     WHERE generation_id=$1 AND participant_id=$2 FOR UPDATE`, [data.generation.id, data.participant.id],
  );
  const [previous] = await getCertificationHistory(client, data.generation.id, data.participant.id);
  if (!previous) throw new CertificationError(404, 'No existe una certificación para corregir.');
  return saveCertificationResult(client, user, { ...data, previous, supervisor: { id: previous.supervisorId, name: previous.supervisorName } });
};

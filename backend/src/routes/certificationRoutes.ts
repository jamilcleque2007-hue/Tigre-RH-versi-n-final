import { Router, type Response } from 'express';
import { z } from 'zod';
import { requireAuth, type AuthenticatedRequest } from '../utils/authMiddleware.js';
import { examIdSchema } from '../services/certificationAssessmentPolicy.js';
import { getAssessmentPreview } from '../services/certificationAssessments.js';
import {
  bindCertificationIdentity, certificationParticipantHistory, certificationWorkspace, changeCertificationLink,
  createCertificationReplacement, exportCertificationWorkspace, requirePanelGeneration, setCertificationCoordinatorScope,
} from '../services/certificationPanelService.js';
import { certificationKinds, certificationRubric, type CertificationGeneration } from '../services/certificationPolicy.js';
import {
  assignCertificationParticipants, correctCertificationResult, publicCertificationAssignment,
  publicCertificationSupervisors, submitPublicCertification,
} from '../services/certificationRolePlay.js';
import {
  CertificationError, certificationRoute, getPublicCertificationMetadata, limitCertificationAccess,
  requireCertificationAdmin, requireCertificationWrite, withCertificationTransaction, type CertificationClient,
} from '../services/certificationStore.js';

const router = Router();
const id = z.string().trim().min(1).max(200);
const kind = z.enum(certificationKinds);
const reason = z.string().trim().min(1).max(1000);
const dateTime = z.iso.datetime({ offset: true });
const ids = z.array(id).max(5000).transform((values) => [...new Set(values)]);
const enrollment = z.object({ generationId: id, participantId: id });
const scoreFields = z.object({
  scores: z.array(z.number().int().min(1).max(5)).length(certificationRubric.length),
  feedback: z.string().trim().max(5000).default(''),
});
const sessionToken = (req: AuthenticatedRequest) => req.get('X-Certification-Token') ?? '';
const sessionGeneration = ({ id, campaign, code, startDate, endDate, trainerName }: CertificationGeneration) =>
  ({ id, campaign, code, startDate, endDate, trainerName });

const handle = (action: (client: CertificationClient, req: AuthenticatedRequest) => Promise<unknown>) =>
  certificationRoute(async (req: AuthenticatedRequest, res: Response) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    try {
      res.json(await withCertificationTransaction((client) => action(client, req)));
    } catch (error) {
      if (error instanceof z.ZodError) throw new CertificationError(422, 'Revisa los datos ingresados.');
      throw error;
    }
  });

router.get('/workspace', requireAuth, handle((client, req) => certificationWorkspace(client, req.user!)));

router.get('/participants/:id/history', requireAuth, handle((client, req) =>
  certificationParticipantHistory(client, req.user!, id.parse(req.params.id), id.optional().parse(req.query.generationId))));

router.post('/export', requireAuth, handle((client, req) => {
  const selection = z.object({ participantIds: ids.optional(), enrollments: z.array(enrollment).max(10000).optional() }).parse(req.body);
  return exportCertificationWorkspace(client, req.user!, selection);
}));

router.get('/links/:generationId/:kind/preview', requireAuth, handle(async (client, req) => {
  const process = kind.parse(req.params.kind);
  const { generation } = await requirePanelGeneration(client, req.user!, id.parse(req.params.generationId));
  const draft = req.query.draft === '1' && process === 'exam';
  if (draft && req.user!.rol !== 'Administrador') throw new CertificationError(403, 'Vista previa de borrador reservada al administrador.');
  const preview = process === 'certification'
    ? { criteria: certificationRubric }
    : await getAssessmentPreview(client, generation.campaign, process, draft, examIdSchema.default('theory1').parse(req.query.examId));
  return { generation: sessionGeneration(generation), kind: process, ...preview };
}));

router.post('/links/:generationId/:kind', requireAuth, handle((client, req) => {
  const user = req.user!;
  requireCertificationAdmin(user);
  const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
  return changeCertificationLink(client, user, id.parse(req.params.generationId), kind.parse(req.params.kind), enabled);
}));

router.post('/assignments', requireAuth, handle(async (client, req) => {
  const user = req.user!;
  requireCertificationWrite(user);
  if (!['Administrador', 'Formador'].includes(user.rol)) {
    throw new CertificationError(403, 'Este perfil no puede asignar evaluaciones.');
  }
  const data = z.object({
    generationId: id, participantIds: ids.refine((values) => values.length > 0), supervisorId: id,
  }).parse(req.body);
  const { generation, scope } = await requirePanelGeneration(client, user, data.generationId);
  return assignCertificationParticipants(client, user, { ...data, participantIds: data.participantIds ?? [], generation, participants: scope.participants });
}));

router.post('/replacements', requireAuth, handle((client, req) => {
  requireCertificationAdmin(req.user!);
  const data = z.object({ generationId: id, trainerId: id, startsAt: dateTime, endsAt: dateTime, reason }).parse(req.body);
  return createCertificationReplacement(client, req.user!, data);
}));

router.post('/coordinators/scope', requireAuth, handle((client, req) => {
  requireCertificationAdmin(req.user!);
  const data = z.object({ uid: id, generationIds: ids, reason }).parse(req.body);
  return setCertificationCoordinatorScope(client, req.user!, { ...data, generationIds: data.generationIds ?? [] });
}));

router.post('/identity', requireAuth, handle((client, req) => {
  requireCertificationAdmin(req.user!);
  const data = z.object({ uid: id, generationId: id, participantId: id.optional(), supervisorId: id.optional(), reason })
    .refine(({ participantId, supervisorId }) => Boolean(participantId) !== Boolean(supervisorId)).parse(req.body);
  return bindCertificationIdentity(client, req.user!, data);
}));

router.post('/results/:participantId/correct', requireAuth, handle(async (client, req) => {
  const user = req.user!;
  requireCertificationAdmin(user);
  const data = scoreFields.extend({ generationId: id, reason }).parse(req.body);
  const participantId = id.parse(req.params.participantId);
  const workspace = await certificationWorkspace(client, user);
  const generation = workspace.generations.find(({ id: generationId }) => generationId === data.generationId);
  const participant = workspace.participants.find((row) => row.generationId === generation?.id && row.id === participantId);
  if (!generation || !participant) throw new CertificationError(404, 'Inscripción fuera de tu ámbito.');
  return { certification: await correctCertificationResult(client, user, { ...data, generation, participant }) };
}));

router.get('/access/metadata', handle(async (client, req) => {
  limitCertificationAccess(`metadata-${req.ip ?? 'unknown'}`, 300);
  const { link, generation } = await getPublicCertificationMetadata(client, sessionToken(req));
  return { kind: link.kind, generation: sessionGeneration(generation) };
}));

router.get('/access/supervisors', requireAuth, handle((client, req) =>
  publicCertificationSupervisors(client, req.user!, sessionToken(req))));

router.get('/access/supervisor', requireAuth, handle(async (client, req) => {
  const { generation, supervisor, participants } = await publicCertificationAssignment(
    client, req.user!, sessionToken(req), id.parse(req.query.supervisorId),
  );
  return {
    generation: sessionGeneration(generation), supervisor,
    participants: participants.map(({ id, name, dni, certification }) => ({ id, name, dni, certification })),
  };
}));

router.post('/access/supervisor/result', requireAuth, handle(async (client, req) => {
  const data = scoreFields.extend({ participantId: id, supervisorId: id }).parse(req.body);
  return { certification: await submitPublicCertification(client, req.user!, sessionToken(req), data) };
}));

export { router as certificationRoutes };

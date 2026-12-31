import { Router, type Response } from 'express';
import { z } from 'zod';
import { requireAuth, requireRole, requireWritableModule, type AuthenticatedRequest } from '../utils/authMiddleware.js';
import {
  CertificationError, requireExecutiveAccess, getPanelScope, requireCertificationPanel, withCertificationTransaction, type CertificationClient, type CertificationCampaign,
} from '../services/certificationStore.js';
import { listExams } from '../services/certificationExamCatalog.js';
import { assessmentDraft, examIdSchema, conformitySchema, examAnswersSchema } from '../services/certificationAssessmentPolicy.js';
import {
  allowExecutiveRecovery, createExam, ensureCertificationAssessmentSchema, getAssessmentBank, getAssessmentDeclaration,
  getExecutiveConformity, getExecutiveExam, publishAssessmentBank, publishAssessmentDeclaration,
  reviewExecutiveExam, saveAssessmentBank, saveExecutiveConformity, saveExecutiveExam,
} from '../services/certificationAssessments.js';
import { historicalImportSchema, inspectHistoricalForms } from '../services/certificationHistoricalForms.js';

const router = Router();
const moduleId = 'formacion:certificacion';
const administrator = requireRole(['Administrador']);
const write = requireWritableModule(moduleId);
const read = requireRole(['Administrador', 'Formador', 'Coordinador']);

const campaignParam = z.enum(['Entel Empresas RUC 10', 'Entel Empresas RUC 20', 'Culqi']);
const bankEdit = z.object({ revision: z.number().int().positive(), draft: assessmentDraft });
const publish = z.object({ revision: z.number().int().positive() });
const examAnswers = z.object({ answers: examAnswersSchema });
const manualReview = z.object({
  scores: z.record(z.string(), z.number().min(0).max(20)).refine((scores) => Object.keys(scores).length <= 100),
  comment: z.string().trim().min(1).max(5000),
});
const recovery = z.object({ generationId: z.string().min(1).max(150), reason: z.string().trim().min(1).max(1000) });
const declaration = z.object({ text: z.string().trim().min(10).max(8000) });

const examParam = (req: AuthenticatedRequest) => examIdSchema.default('theory1').parse(req.query.examId);
const campaign = (req: AuthenticatedRequest): CertificationCampaign => campaignParam.parse(req.params.campaign);
const route = (action: (client: CertificationClient, req: AuthenticatedRequest) => Promise<unknown>) =>
  async (req: AuthenticatedRequest, res: Response) => {
    res.set('Cache-Control', 'no-store');
    try {
      await ensureCertificationAssessmentSchema();
      res.json(await withCertificationTransaction((client) => action(client, req)));
    } catch (error) {
      if (error instanceof CertificationError) res.status(error.status).json({ message: error.message });
      else if (error instanceof z.ZodError) res.status(422).json({ message: 'Revisa los datos ingresados.', fields: error.issues.map((issue) => issue.path.join('.')) });
      else {
        const code = (error as { code?: unknown })?.code;
        console.error('Certification assessment request failed', typeof code === 'string' ? code : 'internal');
        res.status(500).json({ message: 'No se pudo completar la operación de certificación.' });
      }
    }
  };

router.post('/banks/:campaign', requireAuth, write, route((client, req) =>
  createExam(client, req.user!, campaign(req), z.string().trim().min(1).max(160).parse(req.body?.title)),
));
router.get('/banks/:campaign', requireAuth, route((client, req) => getAssessmentBank(client, req.user!, campaign(req), examParam(req))));
router.put('/banks/:campaign', requireAuth, write, route((client, req) => {
  const data = bankEdit.parse(req.body);
  return saveAssessmentBank(client, req.user!, campaign(req), data.draft, data.revision, examParam(req));
}));
router.post('/banks/:campaign/publish', requireAuth, administrator, write, route((client, req) =>
  publishAssessmentBank(client, req.user!, campaign(req), publish.parse(req.body).revision, examParam(req)),
));

router.get('/declaration/:campaign', requireAuth, read, route(async (client, req) => {
  requireCertificationPanel(req.user!);
  const requested = campaign(req);
  if (req.user!.rol !== 'Administrador') {
    const scope = await getPanelScope(client, req.user!);
    if (!scope.generations.some((generation) => generation.campaign === requested)) {
      throw new CertificationError(404, 'Campaña no disponible.');
    }
  }
  return getAssessmentDeclaration(client, requested);
}));
router.put('/declaration/:campaign', requireAuth, administrator, write, route((client, req) =>
  publishAssessmentDeclaration(client, req.user!, campaign(req), declaration.parse(req.body).text),
));

router.post('/attempts/:id/review', requireAuth, write, route((client, req) => {
  const data = manualReview.parse(req.body);
  return reviewExecutiveExam(client, req.user!, z.uuid().parse(req.params.id), data.scores, data.comment);
}));
router.post('/enrollments/:id/recovery', requireAuth, administrator, write, route((client, req) => {
  const data = recovery.parse(req.body);
  return allowExecutiveRecovery(client, req.user!, data.generationId, z.string().min(1).max(150).parse(req.params.id), data.reason, examParam(req));
}));
router.post('/historical/preview', requireAuth, administrator, route((client, req) =>
  inspectHistoricalForms(client, historicalImportSchema.parse(req.body), req.user!, false),
));
router.post('/historical/import', requireAuth, administrator, write, route((client, req) =>
  inspectHistoricalForms(client, historicalImportSchema.parse(req.body), req.user!, true),
));

router.get('/public/exam/options', requireAuth, route(async (client, req) => {
  const { generation } = await requireExecutiveAccess(client, req.user!, req.get('X-Certification-Token') ?? '', 'exam',
    req.get('X-Certification-DNI') ?? '');
  return listExams(client, generation.campaign, true);
}));
router.get('/public/exam', requireAuth, route((client, req) =>
  getExecutiveExam(client, req.user!, req.get('X-Certification-Token') ?? '', req.get('X-Certification-DNI') ?? '', false, examParam(req)),
));
router.post('/public/exam/start', requireAuth, route((client, req) =>
  getExecutiveExam(client, req.user!, req.get('X-Certification-Token') ?? '', req.get('X-Certification-DNI') ?? '', true, examParam(req)),
));
router.put('/public/exam/attempts/:id/draft', requireAuth, route((client, req) =>
  saveExecutiveExam(client, req.user!, req.get('X-Certification-Token') ?? '', req.get('X-Certification-DNI') ?? '',
    z.uuid().parse(req.params.id), examAnswers.parse(req.body).answers, false),
));
router.post('/public/exam/attempts/:id/submit', requireAuth, route((client, req) =>
  saveExecutiveExam(client, req.user!, req.get('X-Certification-Token') ?? '', req.get('X-Certification-DNI') ?? '',
    z.uuid().parse(req.params.id), examAnswers.parse(req.body).answers, true),
));
router.get('/public/conformity', requireAuth, route((client, req) =>
  getExecutiveConformity(client, req.user!, req.get('X-Certification-Token') ?? '', req.get('X-Certification-DNI') ?? ''),
));
router.post('/public/conformity', requireAuth, route((client, req) =>
  saveExecutiveConformity(client, req.user!, req.get('X-Certification-Token') ?? '', req.get('X-Certification-DNI') ?? '', conformitySchema.parse(req.body)),
));

export { router as certificationAssessmentRoutes };

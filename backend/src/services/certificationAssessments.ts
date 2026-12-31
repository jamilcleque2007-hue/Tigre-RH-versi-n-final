import { randomUUID, randomInt } from 'node:crypto';
import type { AuthenticatedUser } from '../utils/authMiddleware.js';
import {
  CertificationError, recordCertificationActivity, recordCertificationAudit,
  requireCampaignEditor, requireCertificationPanel, requireExecutiveAccess, getPanelScope, withCertificationTransaction,
  type CertificationClient, type CertificationCampaign,
} from './certificationStore.js';
import { assessmentSeed } from './certificationAssessmentSeed.js';
import {
  answerErrors, assessmentDraft, conformityCoverage, publicationBlockers,
  scoreExam, summarizeExamScores,
  type AssessmentDraft, type ExamAnswers, type ExamScores,
} from './certificationAssessmentPolicy.js';

import { listExams, recordExamGrade } from './certificationExamCatalog.js';
import { examLabel } from './examTypes.js';

export { ensureCertificationAssessmentSchema } from './certificationAssessmentSchema.js';

type BankRow = { draft: AssessmentDraft; revision: number };
type ExamVersion = { version: number; content: AssessmentDraft; published_at: Date };
type ExamAttempt = {
  id: string;
  generation_id: string;
  participant_id: string;
  campaign: CertificationCampaign;
  exam_id: string;
  verified_dni: string | null;
  version: number;
  number: number;
  actor: string;
  question_order: string[];
  answers: ExamAnswers;
  scores: ExamScores;
  started_at: Date;
  deadline_at: Date | null;
  deadline_reached?: boolean | null;
  submitted_at: Date | null;
  total: string | null;
  status: string;
};
type DeclarationVersion = { version: number; text: string; topics: string[]; published_at: Date };
type Conformity = { version: number; actor: string; answers: string[]; declaration: string; observations: string; accepted_at: Date };
type ExecutiveContext = Awaited<ReturnType<typeof requireExecutiveAccess>>;

type Settings = AssessmentDraft['settings'];
const asDate = (date: Date | string | null) => date ? new Date(date).toISOString() : null;
const numeric = (value: string | number | null): number | null => value === null ? null : Number(value);

const lockEnrollment = (client: CertificationClient, kind: 'exam' | 'conformity', generationId: string, participantId: string) =>
  client.query('SELECT pg_advisory_xact_lock(741467, hashtext($1))', [JSON.stringify([kind, generationId, participantId])]);

const executiveView = ({ generation, participant }: ExecutiveContext) => ({
  generation: {
    id: generation.id, campaign: generation.campaign, code: generation.code,
    startDate: generation.startDate, endDate: generation.endDate, trainerName: generation.trainerName,
  },
  participant: { id: participant.id, name: participant.name, dni: participant.dni },
});

const getBank = async (client: CertificationClient, campaign: CertificationCampaign, lock = false, examId = 'theory1'): Promise<BankRow> => {
  const { rows } = await client.query<BankRow>(`
    SELECT draft, revision FROM tigre_rh.${examId === 'theory1' ? 'cert_exam_bank' : 'cert_exam_item'}
    WHERE campaign = $1 ${examId === 'theory1' ? '' : 'AND exam_id=$2'}
    ${lock ? 'FOR UPDATE' : ''}
  `, examId === 'theory1' ? [campaign] : [campaign, examId]);
  if (!rows[0]) throw new CertificationError(404, 'Campaña de certificación no disponible.');
  return rows[0];
};

const getVersion = async (client: CertificationClient, campaign: CertificationCampaign, version?: number, examId = 'theory1'): Promise<ExamVersion | undefined> => {
  const { rows } = await client.query<ExamVersion>(`
    SELECT version, content, published_at FROM tigre_rh.cert_exam_version
    WHERE campaign = $1 AND exam_id=$3 AND ($2::integer IS NULL OR version = $2)
    ORDER BY version DESC LIMIT 1
  `, [campaign, version ?? null, examId]);
  return rows[0];
};

const getLatest = async (client: CertificationClient, generationId: string, participantId: string, examId: string): Promise<ExamAttempt | undefined> => {
  const { rows } = await client.query<ExamAttempt>(`
    SELECT *, deadline_at <= clock_timestamp() AS deadline_reached
    FROM tigre_rh.cert_exam_attempt WHERE generation_id = $1 AND participant_id = $2 AND exam_id=$3
    ORDER BY number DESC LIMIT 1 FOR UPDATE
  `, [generationId, participantId, examId]);
  return rows[0];
};

export const getExamLinkReady = async (client: CertificationClient, campaign: CertificationCampaign) => {
  for (const option of await listExams(client, campaign, true)) {
    const published = await getVersion(client, campaign, undefined, option.id);
    if (published && !publicationBlockers(published.content).length) return true;
  }
  return false;
};

export const createExam = async (client: CertificationClient, user: AuthenticatedUser, campaign: CertificationCampaign, title: string) => {
  await requireCampaignEditor(client, user, campaign);
  await getBank(client, campaign, true);
  const options = await listExams(client, campaign);
  if (options.some(o => o.title.toLowerCase() === title.toLowerCase())) throw new CertificationError(409, 'Ya existe un examen con ese título.');
  const id = 'extra-' + randomUUID();
  const draft = { title, questions: [], settings: { confirmed: false, passingScore: 16, durationMinutes: null,
    randomize: false, showScore: false, allowRecovery: false } };
  await client.query('INSERT INTO tigre_rh.cert_exam_item(campaign,exam_id,draft) VALUES ($1,$2,$3)', [campaign,id,draft]);
  await recordCertificationAudit(client, user.uid, 'exam.create', campaign, { examId: id });
  return { id };
};

export const getAssessmentBank = async (client: CertificationClient, user: AuthenticatedUser, campaign: CertificationCampaign, examId = 'theory1') => {
  requireCertificationPanel(user);
  if (user.rol !== 'Administrador' &&
    !(await getPanelScope(client, user)).generations.some((generation) => generation.campaign === campaign)) {
    throw new CertificationError(403, 'La campaña no está asignada a tu perfil.');
  }
  const bank = await getBank(client, campaign, false, examId);
  const exams = await listExams(client, campaign);
  const { rows } = await client.query<Pick<ExamVersion, 'version' | 'published_at'>>(`
    SELECT version, published_at FROM tigre_rh.cert_exam_version WHERE campaign = $1 AND exam_id=$2 ORDER BY version DESC
  `, [campaign, examId]);
  const versions = rows.map((row) => ({ version: row.version, publishedAt: asDate(row.published_at) }));
  if (user.rol === 'Coordinador') {
    const published = await getVersion(client, campaign, undefined, examId);
    const draft = published?.content ?? bank.draft;
    return {
      draft: { ...draft, questions: draft.questions.map((question) => ({ ...question, key: null, reinforcement: '', reviewGuide: '' })) },
      revision: bank.revision,
      versions, exams,
      blockers: [],
      canEdit: false,
      canConfigure: false,
    };
  }
  const writable = !user.module_view_only?.includes('formacion:certificacion');
  return {
    ...bank,
    versions, exams,
    blockers: publicationBlockers(bank.draft),
    canEdit: writable,
    canConfigure: writable && user.rol === 'Administrador',
  };
};

export const saveAssessmentBank = async (
  client: CertificationClient, user: AuthenticatedUser, campaign: CertificationCampaign, draft: AssessmentDraft, revision: number, examId = 'theory1',
) => {
  await requireCampaignEditor(client, user, campaign);
  const bank = await getBank(client, campaign, true, examId);
  if (bank.revision !== revision) throw new CertificationError(409, 'El borrador cambió. Vuelve a cargarlo para editar.');
  if (draft.title && draft.title !== bank.draft.title) {
    const options = await listExams(client, campaign);
    if (options.some(item => item.id !== examId && item.title.toLowerCase() === draft.title!.toLowerCase())) {
      throw new CertificationError(409, 'Ya existe otro examen con ese título.');
    }
  }
  const settings = { ...(user.rol === 'Administrador' ? draft.settings : bank.draft.settings), passingScore: 16 };
  await client.query(`
    UPDATE tigre_rh.${examId === 'theory1' ? 'cert_exam_bank' : 'cert_exam_item'}
    SET draft = $2, revision = revision + 1, updated_at = now() WHERE campaign = $1
    ${examId === 'theory1' ? '' : 'AND exam_id=$3'}
  `, [campaign, JSON.stringify({ ...draft, settings }), ...(examId === 'theory1' ? [] : [examId])]);
  await recordCertificationAudit(client, user.uid, 'exam.draft', campaign, { examId, revision: revision + 1 });
  return getAssessmentBank(client, user, campaign, examId);
};

export const publishAssessmentBank = async (
  client: CertificationClient, user: AuthenticatedUser, campaign: CertificationCampaign, revision: number, examId = 'theory1',
) => {
  await requireCampaignEditor(client, user, campaign);
  const bank = await getBank(client, campaign, true, examId);
  if (bank.revision !== revision) throw new CertificationError(409, 'El borrador cambió. Vuelve a cargarlo para publicar.');
  bank.draft.settings.passingScore = 16;
  const blockers = publicationBlockers(bank.draft);
  if (blockers.length) throw new CertificationError(422, blockers.join(' '));
  const published = await getVersion(client, campaign, undefined, examId);
  if (published && JSON.stringify(assessmentDraft.parse(published.content)) === JSON.stringify(assessmentDraft.parse(bank.draft))) {
    return getAssessmentBank(client, user, campaign, examId);
  }
  // The existing version key is shared across exams in each campaign.
  await client.query('SELECT pg_advisory_xact_lock(741468,hashtext($1))', [campaign]);
  const { rows: [{ version }] } = await client.query<{ version: number }>(`
    INSERT INTO tigre_rh.cert_exam_version (campaign, version, content, published_by, exam_id)
    SELECT $1, COALESCE(MAX(version),0)+1, $2::jsonb, $3, $4 FROM tigre_rh.cert_exam_version WHERE campaign=$1
    RETURNING version
  `, [campaign, JSON.stringify(bank.draft), user.uid, examId]);
  await recordCertificationAudit(client, user.uid, 'exam.publish', campaign, { examId, version });
  return getAssessmentBank(client, user, campaign, examId);
};

const getGrant = async (client: CertificationClient, generationId: string, participantId: string, number: number, examId: string) => {
  const { rowCount } = await client.query(`
    SELECT number FROM tigre_rh.cert_exam_recovery
    WHERE generation_id = $1 AND participant_id = $2 AND number = $3 AND exam_id=$4
  `, [generationId, participantId, number, examId]);
  return Boolean(rowCount);
};

const shuffled = (ids: string[]) => {
  const result = [...ids];
  for (let index = result.length - 1; index > 0; index--) {
    const other = randomInt(index + 1);
    [result[index], result[other]] = [result[other], result[index]];
  }
  return result;
};

const attemptView = (row: ExamAttempt, version: ExamVersion) => {
  const questions = new Map(version.content.questions.map((question) => [question.id, question]));
  return {
    id: row.id, version: row.version, number: row.number, examId: row.exam_id, title: version.content.title || examLabel(row.exam_id),
    questions: row.question_order.map((id) => {
      const { key: _key, reviewGuide: _reviewGuide, reinforcement: _reinforcement, ...question } = questions.get(id)!;
      return question;
    }),
    answers: row.answers,
    startedAt: asDate(row.started_at), deadlineAt: asDate(row.deadline_at), submittedAt: asDate(row.submitted_at),
    total: version.content.settings.showScore ? numeric(row.total) : null,
    status: row.status,
  };
};

const staffAttemptView = (row: ExamAttempt, version: ExamVersion) => {
  const view = attemptView(row, version);
  const questions = new Map(version.content.questions.map((question) => [question.id, question]));
  return {
    ...view,
    questions: view.questions.map((question) => {
      const { reinforcement, reviewGuide } = questions.get(question.id)!;
      return { ...question, reinforcement, reviewGuide, earned: row.scores[question.id] ?? null };
    }),
    total: numeric(row.total),
  };
};

const finishExam = async (
  client: CertificationClient, context: ExecutiveContext, row: ExamAttempt, version: ExamVersion, answers: ExamAnswers, timedOut: boolean,
): Promise<ExamAttempt> => {
  if (row.submitted_at) return row;
  const scores = scoreExam(version.content.questions, answers);
  const result = summarizeExamScores(scores, 16);
  const { rows } = await client.query<ExamAttempt>(`
    UPDATE tigre_rh.cert_exam_attempt
    SET answers = $2, scores = $3, total = $4, status = $5, submitted_at = clock_timestamp()
    WHERE id = $1 AND ($6::boolean OR deadline_at IS NULL OR deadline_at > clock_timestamp()) RETURNING *
  `, [row.id, JSON.stringify(answers), JSON.stringify(scores), result.total, result.status, timedOut]);
  const saved = rows[0];
  if (!saved) {
    if (timedOut) throw new CertificationError(409, 'No fue posible cerrar el intento.');
    return finishExam(client, context, row, version, row.answers, true);
  }
  if (result.total !== null) await recordExamGrade(client, row.actor, row.generation_id, row.participant_id, row.exam_id,
    { score: result.total, attemptId: row.id, dni: row.verified_dni ?? context.participant.dni });
  await recordCertificationActivity(client, {
    generation: context.generation, participant: context.participant, kind: 'exam',
    summary: { examId: row.exam_id, title: version.content.title || examLabel(row.exam_id), score: result.total, total: result.total, status: result.status, completedAt: asDate(saved.submitted_at), version: saved.version, attempt: saved.number, maximum: 20 },
  });
  await recordCertificationAudit(client, row.actor, 'exam.submit', saved.id, { version: saved.version, attempt: saved.number, timedOut });
  return saved;
};

const expireIfNecessary = async (client: CertificationClient, context: ExecutiveContext, row: ExamAttempt, version: ExamVersion) => {
  if (!row.submitted_at && row.deadline_reached) {
    return finishExam(client, context, row, version, row.answers, true);
  }
  return row;
};

const publicSettings = (settings: Settings | undefined) => settings ? {
  passingScore: 16,
  durationMinutes: settings.durationMinutes,
  randomize: settings.randomize,
  showScore: settings.showScore,
  allowRecovery: settings.allowRecovery,
} : null;

const examDetails = (draft: AssessmentDraft, examId: string) => ({
  title: draft.title || examLabel(examId), description: draft.description, link: draft.link, image: draft.image,
});

export const getExecutiveExam = async (
  client: CertificationClient, user: AuthenticatedUser, token: string, dni: string, start = false, examId = 'theory1',
) => {
  const context = await requireExecutiveAccess(client, user, token, 'exam', dni);
  const { generation, participant } = context;
  if (start) await lockEnrollment(client, 'exam', generation.id, participant.id);
  const published = await getVersion(client, generation.campaign, undefined, examId);
  let row = await getLatest(client, generation.id, participant.id, examId);
  let activeVersion = row ? await getVersion(client, row.campaign, row.version, row.exam_id) : published;
  if (row && row.actor !== user.uid) throw new CertificationError(403, 'El intento pertenece a otra cuenta.');
  if (!activeVersion) throw new CertificationError(409, 'El examen aún no se encuentra disponible.');
  if (row) {
    row = await expireIfNecessary(client, context, row, activeVersion);
  }
  let canStart = !!published && (!row || (Boolean(row.submitted_at) && row.total !== null && published.content.settings.allowRecovery
    && await getGrant(client, generation.id, participant.id, row.number + 1, examId)));
  if (start && canStart && published) {
    const number = (row?.number ?? 0) + 1;
    const ids = published.content.questions.map((question) => question.id);
    const order = published.content.settings.randomize ? shuffled(ids) : ids;
    const { rows } = await client.query<ExamAttempt>(`
      INSERT INTO tigre_rh.cert_exam_attempt
        (id, generation_id, participant_id, campaign, version, number, actor, question_order, started_at, deadline_at, exam_id, verified_dni)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, clock_timestamp(),
        CASE WHEN $9::int IS NULL THEN NULL ELSE clock_timestamp() + make_interval(mins => $9) END, $10, $11)
      RETURNING *
    `, [randomUUID(), generation.id, participant.id, generation.campaign, published.version, number, user.uid,
      JSON.stringify(order), published.content.settings.durationMinutes, examId, participant.dni]);
    row = rows[0];
    activeVersion = published;
    canStart = false;
    await recordCertificationAudit(client, user.uid, 'exam.start', row!.id, { version: published.version, attempt: number });
  }
  const { rows: [clock] } = await client.query<{ now: Date }>('SELECT clock_timestamp() AS now');
  return {
    ...executiveView(context),
    details: examDetails(activeVersion.content, examId),
    attempt: row ? attemptView(row, activeVersion) : null,
    canStart,
    settings: publicSettings(activeVersion.content.settings),
    serverNow: asDate(clock.now),
  };
};

export const saveExecutiveExam = async (
  client: CertificationClient, user: AuthenticatedUser, token: string, dni: string, id: string, answers: ExamAnswers, submit: boolean,
) => {
  const context = await requireExecutiveAccess(client, user, token, 'exam', dni);
  const { rows: [target] } = await client.query<{ exam_id: string }>(
    'SELECT exam_id FROM tigre_rh.cert_exam_attempt WHERE id=$1 AND generation_id=$2 AND participant_id=$3',
    [id, context.generation.id, context.participant.id]);
  if (!target) throw new CertificationError(404, 'No se encontró el intento.');
  const row = await getLatest(client, context.generation.id, context.participant.id, target.exam_id);
  if (!row || row.id !== id || row.actor !== user.uid) throw new CertificationError(404, 'No se encontró el intento.');
  const version = (await getVersion(client, row.campaign, row.version, row.exam_id))!;
  const expired = await expireIfNecessary(client, context, row, version);
  if (expired.submitted_at) return attemptView(expired, version);
  const errors = answerErrors(version.content.questions, answers, submit);
  if (errors.length) throw new CertificationError(422, errors.join(' '));
  if (submit) return attemptView(await finishExam(client, context, row, version, answers, false), version);
  const { rows } = await client.query<ExamAttempt>(`
    UPDATE tigre_rh.cert_exam_attempt SET answers = $2
    WHERE id = $1 AND (deadline_at IS NULL OR deadline_at > clock_timestamp()) RETURNING *
  `, [id, JSON.stringify(answers)]);
  const saved = rows[0] ?? await finishExam(client, context, row, version, row.answers, true);
  return attemptView(saved, version);
};

export const reviewExecutiveExam = async (
  client: CertificationClient, user: AuthenticatedUser, id: string, grades: Record<string, number>, comment: string,
) => {
  const { rows } = await client.query<ExamAttempt>('SELECT * FROM tigre_rh.cert_exam_attempt WHERE id = $1 FOR UPDATE', [id]);
  const row: ExamAttempt | undefined = rows[0];
  if (!row) throw new CertificationError(404, 'No se encontró el intento.');
  await requireCampaignEditor(client, user, row.campaign);
  const scope = await getPanelScope(client, user);
  const generation = scope.generations.find((item) => item.id === row.generation_id);
  const participant = scope.participants.find((item) => item.id === row.participant_id && item.generationId === row.generation_id);
  if (!generation || !participant) throw new CertificationError(404, 'No se encontró el intento.');
  if (!row.submitted_at || row.status !== 'En revisión') throw new CertificationError(409, 'El intento no está pendiente de revisión.');
  const version = (await getVersion(client, row.campaign, row.version, row.exam_id))!;
  const scores = { ...row.scores };
  const review = version.content.questions.filter((question) => scores[question.id] === null);
  if (Object.keys(grades).length !== review.length || review.some((question) =>
    !Number.isFinite(grades[question.id]) || grades[question.id] < 0 || grades[question.id] > question.points)) {
    throw new CertificationError(422, 'Registra un puntaje válido para cada pregunta pendiente.');
  }
  for (const question of review) scores[question.id] = grades[question.id];
  const result = summarizeExamScores(scores, 16);
  const saved = await client.query<ExamAttempt>(`
    UPDATE tigre_rh.cert_exam_attempt SET scores = $2, total = $3, status = $4 WHERE id = $1 RETURNING *
  `, [id, JSON.stringify(scores), result.total, result.status]);
  if ((await getLatest(client, row.generation_id, row.participant_id, row.exam_id))?.id === id) {
    if (result.total !== null) await recordExamGrade(client, user.uid, row.generation_id, row.participant_id, row.exam_id,
      { score: result.total, attemptId: row.id, dni: row.verified_dni ?? participant.dni });
    await recordCertificationActivity(client, {
      generation, participant, kind: 'exam',
      summary: { examId: row.exam_id, title: version.content.title || examLabel(row.exam_id), score: result.total, total: result.total, status: result.status, completedAt: asDate(row.submitted_at), version: row.version, attempt: row.number, maximum: 20 },
    });
  }
  await recordCertificationAudit(client, user.uid, 'exam.review', id, { grades, comment });
  return staffAttemptView(saved.rows[0], version);
};

export const allowExecutiveRecovery = async (
  client: CertificationClient, user: AuthenticatedUser, generationId: string, participantId: string, reason: string, examId = 'theory1',
) => {
  const scope = await getPanelScope(client, user);
  const generation = scope.generations.find((item) => item.id === generationId);
  const participant = scope.participants.find((item) => item.id === participantId && item.generationId === generationId);
  if (!generation || !participant) throw new CertificationError(404, 'No se encontró la inscripción.');
  await lockEnrollment(client, 'exam', generationId, participantId);
  const row = await getLatest(client, generationId, participantId, examId);
  const published = await getVersion(client, generation.campaign, undefined, examId);
  if (!row?.submitted_at || row.total === null || !published?.content.settings.allowRecovery) {
    throw new CertificationError(409, 'La recuperación requiere un intento calificado y una versión que la permita.');
  }
  const number = row.number + 1;
  const { rowCount } = await client.query(`
    INSERT INTO tigre_rh.cert_exam_recovery (generation_id, participant_id, number, authorized_by, reason, exam_id)
    VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING
  `, [generationId, participantId, number, user.uid, reason, examId]);
  if (rowCount) await recordCertificationAudit(client, user.uid, 'exam.recovery', participantId, { generationId, examId, number, reason });
  return { number };
};

const approvedTopics = (campaign: CertificationCampaign) => [
  ...assessmentSeed.commonTopics,
  ...(assessmentSeed.campaigns.find((item) => item.campaign === campaign)?.topics ?? []),
];

const getDeclaration = async (
  client: CertificationClient, campaign: CertificationCampaign, version?: number,
): Promise<DeclarationVersion | undefined> => {
  const { rows } = await client.query<DeclarationVersion>(`
    SELECT version, text, topics, published_at FROM tigre_rh.cert_declaration_version
    WHERE campaign = $1 AND ($2::integer IS NULL OR version = $2)
    ORDER BY version DESC LIMIT 1
  `, [campaign, version ?? null]);
  return rows[0];
};

const declarationView = (campaign: CertificationCampaign, row: DeclarationVersion | undefined) => {
  const topics = row?.topics ?? approvedTopics(campaign);
  const commonCount = assessmentSeed.commonTopics.every((topic, i) => topics[i] === topic)
    ? assessmentSeed.commonTopics.length : 0;
  return {
    version: row?.version ?? null, text: row?.text ?? assessmentSeed.declaration,
    topics, commonCount, publishedAt: asDate(row?.published_at ?? null),
  };
};

export const getConformityLinkReady = async (client: CertificationClient, campaign: CertificationCampaign) =>
  Boolean((await getDeclaration(client, campaign))?.text.trim());

export const getAssessmentDeclaration = async (client: CertificationClient, campaign: CertificationCampaign) =>
  declarationView(campaign, await getDeclaration(client, campaign));

export const publishAssessmentDeclaration = async (client: CertificationClient, user: AuthenticatedUser, campaign: CertificationCampaign, text: string) => {
  await getBank(client, campaign, true);
  const previous = await getDeclaration(client, campaign);
  const topics = approvedTopics(campaign);
  if (previous?.text === text && JSON.stringify(previous.topics) === JSON.stringify(topics)) return declarationView(campaign, previous);
  const version = (previous?.version ?? 0) + 1;
  const { rows } = await client.query<DeclarationVersion>(`
    INSERT INTO tigre_rh.cert_declaration_version (campaign, version, text, topics, published_by)
    VALUES ($1, $2, $3, $4, $5) RETURNING *
  `, [campaign, version, text, JSON.stringify(topics), user.uid]);
  await recordCertificationAudit(client, user.uid, 'conformity.declaration.publish', campaign, { version });
  return declarationView(campaign, rows[0]);
};

const getConformity = async (client: CertificationClient, generationId: string, participantId: string): Promise<Conformity | undefined> => {
  const { rows } = await client.query<Conformity>(`
    SELECT version, actor, answers, declaration, observations, accepted_at FROM tigre_rh.cert_conformity
    WHERE generation_id = $1 AND participant_id = $2
  `, [generationId, participantId]);
  return rows[0];
};

const conformityView = (row: Conformity) => ({
  version: row.version, answers: row.answers, declaration: row.declaration, observations: row.observations,
  coverage: conformityCoverage(row.answers), acceptedAt: asDate(row.accepted_at),
});

export const getExecutiveConformity = async (client: CertificationClient, user: AuthenticatedUser, token: string, dni: string) => {
  const context = await requireExecutiveAccess(client, user, token, 'conformity', dni);
  const { generation, participant } = context;
  const row = await getConformity(client, generation.id, participant.id);
  const declaration = await getDeclaration(client, generation.campaign, row?.version);
  if (!declaration) throw new CertificationError(409, 'La declaración aún no se encuentra disponible.');
  return { ...executiveView(context), declaration: declarationView(generation.campaign, declaration), response: row ? conformityView(row) : null };
};

export const saveExecutiveConformity = async (
  client: CertificationClient, user: AuthenticatedUser, token: string, dni: string,
  data: { version: number; answers: string[]; declaration: string; observations: string },
) => {
  const { generation, participant } = await requireExecutiveAccess(client, user, token, 'conformity', dni);
  await lockEnrollment(client, 'conformity', generation.id, participant.id);
  const previous = await getConformity(client, generation.id, participant.id);
  if (previous) return conformityView(previous);
  const declaration = await getDeclaration(client, generation.campaign);
  if (!declaration || data.version !== declaration.version) {
    throw new CertificationError(409, 'La declaración cambió. Recarga el formulario para leer el texto vigente.');
  }
  if (data.answers.length !== declaration.topics.length) throw new CertificationError(422, 'Responde todos los temas.');
  const { rows } = await client.query<Conformity>(`
    INSERT INTO tigre_rh.cert_conformity
      (generation_id, participant_id, campaign, version, actor, answers, declaration, observations)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *
  `, [generation.id, participant.id, generation.campaign, data.version, user.uid, JSON.stringify(data.answers), data.declaration, data.observations]);
  const response = conformityView(rows[0]);
  await recordCertificationActivity(client, {
    generation, participant, kind: 'conformity',
    summary: {
      coverage: response.coverage, status: data.declaration, completedAt: response.acceptedAt,
      complete: data.answers.filter((answer) => answer === 'Completo').length, total: declaration.topics.length,
      observations: data.observations,
    },
  });
  await recordCertificationAudit(client, user.uid, 'conformity.submit', participant.id, { generationId: generation.id, version: data.version });
  return response;
};

export const getAssessmentHistory = async (client: CertificationClient, generationId: string, participantId: string) => {
  const keys = [generationId, participantId];
  const [attempts, conformities, historical] = await Promise.all([
    client.query(`
      SELECT a.*, v.content - 'image' AS content FROM tigre_rh.cert_exam_attempt a
      JOIN tigre_rh.cert_exam_version v USING (campaign, version)
      WHERE a.generation_id = $1 AND a.participant_id = $2 ORDER BY a.started_at, a.number
    `, keys),
    client.query(`
      SELECT c.*, d.text, d.topics FROM tigre_rh.cert_conformity c
      JOIN tigre_rh.cert_declaration_version d USING (campaign, version)
      WHERE c.generation_id = $1 AND c.participant_id = $2
    `, keys),
    client.query(`
      SELECT origin, occurred_on::text AS "occurredOn", content, imported_at AS "importedAt"
      FROM tigre_rh.cert_historical_form WHERE generation_id = $1 AND participant_id = $2 ORDER BY occurred_on
    `, keys),
  ]);
  const conformity = conformities.rows[0] as (Conformity & { text: string; topics: string[] }) | undefined;
  return {
    attempts: (attempts.rows as (ExamAttempt & { content: AssessmentDraft })[]).map((row) =>
      staffAttemptView(row, { version: row.version, content: row.content, published_at: row.started_at })),
    conformity: conformity ? { ...conformityView(conformity), text: conformity.text, topics: conformity.topics } : null,
    historical: historical.rows as { origin: string; occurredOn: string; content: Record<string, unknown>; importedAt: Date }[],
  };
};

export const getAssessmentPreview = async (
  client: CertificationClient, campaign: CertificationCampaign, kind: 'exam' | 'conformity', draft = false, examId = 'theory1',
) => {
  if (kind === 'conformity') return getAssessmentDeclaration(client, campaign);
  const version = draft ? undefined : await getVersion(client, campaign, undefined, examId);
  const content = version?.content ?? (await getBank(client, campaign, false, examId)).draft;
  return {
    version: version?.version ?? null,
    exams: await listExams(client, campaign),
    details: examDetails(content, examId),
    settings: publicSettings(content.settings),
    blockers: version ? [] : publicationBlockers(content),
    questions: content.questions.map(({ key: _key, reinforcement: _reinforcement, reviewGuide: _reviewGuide, ...question }) => question),
  };
};

type DueAttempt = { exam_id: string; id: string; actor: string; token: string; dni: string };

const finalizeDueExams = async () => {
  const due = await withCertificationTransaction((client) => client.query<DueAttempt>(`
    WITH pending AS (
      SELECT a.exam_id, a.id, a.actor, l.token::text, i.dni
      FROM tigre_rh.cert_exam_attempt a
      JOIN tigre_rh.certification_links l ON l.generation_id = a.generation_id AND l.kind = 'exam' AND l.enabled
      JOIN tigre_rh.certification_identities i ON i.generation_id = a.generation_id AND i.kind = 'executive'
        AND i.subject_id = a.participant_id AND i.uid = a.actor
      JOIN tigre_rh.current_documents u ON u.collection_name = 'users' AND u.document_id = a.actor
        AND NOT u.is_deleted AND u.payload->>'estado' = 'Activo'
      WHERE a.submitted_at IS NULL AND a.deadline_at <= now()
        AND (a.checked_at IS NULL OR a.checked_at < now() - interval '1 minute')
      ORDER BY a.deadline_at, a.id LIMIT 30 FOR UPDATE OF a SKIP LOCKED
    ), claimed AS (
      UPDATE tigre_rh.cert_exam_attempt SET checked_at = now()
      WHERE id IN (SELECT id FROM pending) RETURNING id
    )
    SELECT pending.* FROM pending JOIN claimed USING (id)
  `));
  for (const pending of due.rows) {
    try {
      await withCertificationTransaction(async (client) => {
        const context = await requireExecutiveAccess(client, { uid: pending.actor }, pending.token, 'exam', pending.dni);
        const row = await getLatest(client, context.generation.id, context.participant.id, pending.exam_id);
        if (row && row.id === pending.id && !row.submitted_at) {
          const version = (await getVersion(client, row.campaign, row.version, row.exam_id))!;
          await expireIfNecessary(client, context, row, version);
        }
      });
    } catch (error) {
      // Revoked links and superseded enrollments must stay closed after the deadline.
      if (!(error instanceof CertificationError)) console.error('Certification timer failed', (error as { code?: string })?.code ?? 'internal');
    }
  }
};

let timerStarted = false;
export const startCertificationExamTimers = () => {
  if (timerStarted) return;
  timerStarted = true;
  let running = false;
  setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await finalizeDueExams();
    } catch (error) {
      console.error('Certification timer check failed', (error as { code?: string })?.code ?? 'internal');
    } finally {
      running = false;
    }
  }, 15_000).unref();
};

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

export { ensureCertificationAssessmentSchema } from './certificationAssessmentSchema.js';

type BankRow = { draft: AssessmentDraft; revision: number };
type ExamVersion = { version: number; content: AssessmentDraft; published_at: Date };
type ExamAttempt = {
  id: string;
  generation_id: string;
  participant_id: string;
  campaign: CertificationCampaign;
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

const getBank = async (client: CertificationClient, campaign: CertificationCampaign, lock = false): Promise<BankRow> => {
  const { rows } = await client.query<BankRow>(`
    SELECT draft, revision FROM tigre_rh.cert_exam_bank WHERE campaign = $1
    ${lock ? 'FOR UPDATE' : ''}
  `, [campaign]);
  if (!rows[0]) throw new CertificationError(404, 'Campaña de certificación no disponible.');
  return rows[0];
};

const getVersion = async (client: CertificationClient, campaign: CertificationCampaign, version?: number): Promise<ExamVersion | undefined> => {
  const { rows } = await client.query<ExamVersion>(`
    SELECT version, content, published_at FROM tigre_rh.cert_exam_version
    WHERE campaign = $1 AND ($2::integer IS NULL OR version = $2)
    ORDER BY version DESC LIMIT 1
  `, [campaign, version ?? null]);
  return rows[0];
};

const getLatest = async (client: CertificationClient, generationId: string, participantId: string): Promise<ExamAttempt | undefined> => {
  const { rows } = await client.query<ExamAttempt>(`
    SELECT *, deadline_at <= clock_timestamp() AS deadline_reached
    FROM tigre_rh.cert_exam_attempt WHERE generation_id = $1 AND participant_id = $2
    ORDER BY number DESC LIMIT 1 FOR UPDATE
  `, [generationId, participantId]);
  return rows[0];
};

export const getExamLinkReady = async (client: CertificationClient, campaign: CertificationCampaign) => {
  const published = await getVersion(client, campaign);
  return Boolean(published && publicationBlockers(published.content).length === 0);
};

export const getAssessmentBank = async (client: CertificationClient, user: AuthenticatedUser, campaign: CertificationCampaign) => {
  requireCertificationPanel(user);
  if (user.rol !== 'Administrador' &&
    !(await getPanelScope(client, user)).generations.some((generation) => generation.campaign === campaign)) {
    throw new CertificationError(403, 'La campaña no está asignada a tu perfil.');
  }
  const bank = await getBank(client, campaign);
  const { rows } = await client.query<Pick<ExamVersion, 'version' | 'published_at'>>(`
    SELECT version, published_at FROM tigre_rh.cert_exam_version WHERE campaign = $1 ORDER BY version DESC
  `, [campaign]);
  const versions = rows.map((row) => ({ version: row.version, publishedAt: asDate(row.published_at) }));
  if (user.rol === 'Coordinador') {
    const published = await getVersion(client, campaign);
    const draft = published?.content ?? bank.draft;
    return {
      draft: { ...draft, questions: draft.questions.map((question) => ({ ...question, key: null, reinforcement: '', reviewGuide: '' })) },
      revision: bank.revision,
      versions,
      blockers: [],
      canEdit: false,
      canConfigure: false,
    };
  }
  const writable = !user.module_view_only?.includes('formacion:certificacion');
  return {
    ...bank,
    versions,
    blockers: publicationBlockers(bank.draft),
    canEdit: writable,
    canConfigure: writable && user.rol === 'Administrador',
  };
};

export const saveAssessmentBank = async (
  client: CertificationClient, user: AuthenticatedUser, campaign: CertificationCampaign, draft: AssessmentDraft, revision: number,
) => {
  await requireCampaignEditor(client, user, campaign);
  const bank = await getBank(client, campaign, true);
  if (bank.revision !== revision) throw new CertificationError(409, 'El borrador cambió. Vuelve a cargarlo para editar.');
  const settings = user.rol === 'Administrador' ? draft.settings : bank.draft.settings;
  await client.query(`
    UPDATE tigre_rh.cert_exam_bank
    SET draft = $2, revision = revision + 1, updated_at = now() WHERE campaign = $1
  `, [campaign, JSON.stringify({ questions: draft.questions, settings })]);
  await recordCertificationAudit(client, user.uid, 'exam.draft', campaign, { revision: revision + 1 });
  return getAssessmentBank(client, user, campaign);
};

export const publishAssessmentBank = async (
  client: CertificationClient, user: AuthenticatedUser, campaign: CertificationCampaign, revision: number,
) => {
  await requireCampaignEditor(client, user, campaign);
  const bank = await getBank(client, campaign, true);
  if (bank.revision !== revision) throw new CertificationError(409, 'El borrador cambió. Vuelve a cargarlo para publicar.');
  const blockers = publicationBlockers(bank.draft);
  if (blockers.length) throw new CertificationError(422, blockers.join(' '));
  const published = await getVersion(client, campaign);
  if (published && JSON.stringify(assessmentDraft.parse(published.content)) === JSON.stringify(assessmentDraft.parse(bank.draft))) {
    return getAssessmentBank(client, user, campaign);
  }
  const version = (published?.version ?? 0) + 1;
  await client.query(`
    INSERT INTO tigre_rh.cert_exam_version (campaign, version, content, published_by) VALUES ($1, $2, $3, $4)
  `, [campaign, version, JSON.stringify(bank.draft), user.uid]);
  await recordCertificationAudit(client, user.uid, 'exam.publish', campaign, { version });
  return getAssessmentBank(client, user, campaign);
};

const getGrant = async (client: CertificationClient, generationId: string, participantId: string, number: number) => {
  const { rowCount } = await client.query(`
    SELECT number FROM tigre_rh.cert_exam_recovery
    WHERE generation_id = $1 AND participant_id = $2 AND number = $3
  `, [generationId, participantId, number]);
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
    id: row.id, version: row.version, number: row.number,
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
  const result = summarizeExamScores(scores, version.content.settings.passingScore!);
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
  await recordCertificationActivity(client, {
    generation: context.generation, participant: context.participant, kind: 'exam',
    summary: { score: result.total, total: result.total, status: result.status, completedAt: asDate(saved.submitted_at), version: saved.version, attempt: saved.number, maximum: 20 },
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
  passingScore: settings.passingScore,
  durationMinutes: settings.durationMinutes,
  randomize: settings.randomize,
  showScore: settings.showScore,
  allowRecovery: settings.allowRecovery,
} : null;

export const getExecutiveExam = async (
  client: CertificationClient, user: AuthenticatedUser, token: string, dni: string, start = false,
) => {
  const context = await requireExecutiveAccess(client, user, token, 'exam', dni);
  const { generation, participant } = context;
  if (start) await lockEnrollment(client, 'exam', generation.id, participant.id);
  const published = await getVersion(client, generation.campaign);
  let row = await getLatest(client, generation.id, participant.id);
  let activeVersion = row ? await getVersion(client, row.campaign, row.version) : published;
  if (!activeVersion) throw new CertificationError(409, 'El examen aún no se encuentra disponible.');
  if (row) {
    row = await expireIfNecessary(client, context, row, activeVersion);
  }
  let canStart = !!published && (!row || (Boolean(row.submitted_at) && row.total !== null && published.content.settings.allowRecovery
    && await getGrant(client, generation.id, participant.id, row.number + 1)));
  if (start && canStart && published) {
    const number = (row?.number ?? 0) + 1;
    const ids = published.content.questions.map((question) => question.id);
    const order = published.content.settings.randomize ? shuffled(ids) : ids;
    const { rows } = await client.query<ExamAttempt>(`
      INSERT INTO tigre_rh.cert_exam_attempt
        (id, generation_id, participant_id, campaign, version, number, actor, question_order, started_at, deadline_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, clock_timestamp(),
        CASE WHEN $9::int IS NULL THEN NULL ELSE clock_timestamp() + make_interval(mins => $9) END)
      RETURNING *
    `, [randomUUID(), generation.id, participant.id, generation.campaign, published.version, number, user.uid,
      JSON.stringify(order), published.content.settings.durationMinutes]);
    row = rows[0];
    activeVersion = published;
    canStart = false;
    await recordCertificationAudit(client, user.uid, 'exam.start', row!.id, { version: published.version, attempt: number });
  }
  const { rows: [clock] } = await client.query<{ now: Date }>('SELECT clock_timestamp() AS now');
  return {
    ...executiveView(context),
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
  const row = await getLatest(client, context.generation.id, context.participant.id);
  if (!row || row.id !== id || row.actor !== user.uid) throw new CertificationError(404, 'No se encontró el intento.');
  const version = (await getVersion(client, row.campaign, row.version))!;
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
  const version = (await getVersion(client, row.campaign, row.version))!;
  const scores = { ...row.scores };
  const review = version.content.questions.filter((question) => scores[question.id] === null);
  if (Object.keys(grades).length !== review.length || review.some((question) =>
    !Number.isFinite(grades[question.id]) || grades[question.id] < 0 || grades[question.id] > question.points)) {
    throw new CertificationError(422, 'Registra un puntaje válido para cada pregunta pendiente.');
  }
  for (const question of review) scores[question.id] = grades[question.id];
  const result = summarizeExamScores(scores, version.content.settings.passingScore!);
  const saved = await client.query<ExamAttempt>(`
    UPDATE tigre_rh.cert_exam_attempt SET scores = $2, total = $3, status = $4 WHERE id = $1 RETURNING *
  `, [id, JSON.stringify(scores), result.total, result.status]);
  if ((await getLatest(client, row.generation_id, row.participant_id))?.id === id) {
    await recordCertificationActivity(client, {
      generation, participant, kind: 'exam',
      summary: { score: result.total, total: result.total, status: result.status, completedAt: asDate(row.submitted_at), version: row.version, attempt: row.number, maximum: 20 },
    });
  }
  await recordCertificationAudit(client, user.uid, 'exam.review', id, { grades, comment });
  return staffAttemptView(saved.rows[0], version);
};

export const allowExecutiveRecovery = async (
  client: CertificationClient, user: AuthenticatedUser, generationId: string, participantId: string, reason: string,
) => {
  const scope = await getPanelScope(client, user);
  const generation = scope.generations.find((item) => item.id === generationId);
  const participant = scope.participants.find((item) => item.id === participantId && item.generationId === generationId);
  if (!generation || !participant) throw new CertificationError(404, 'No se encontró la inscripción.');
  await lockEnrollment(client, 'exam', generationId, participantId);
  const row = await getLatest(client, generationId, participantId);
  const published = await getVersion(client, generation.campaign);
  if (!row?.submitted_at || row.total === null || !published?.content.settings.allowRecovery) {
    throw new CertificationError(409, 'La recuperación requiere un intento calificado y una versión que la permita.');
  }
  const number = row.number + 1;
  const { rowCount } = await client.query(`
    INSERT INTO tigre_rh.cert_exam_recovery (generation_id, participant_id, number, authorized_by, reason)
    VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING
  `, [generationId, participantId, number, user.uid, reason]);
  if (rowCount) await recordCertificationAudit(client, user.uid, 'exam.recovery', participantId, { generationId, number, reason });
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
      SELECT a.*, v.content FROM tigre_rh.cert_exam_attempt a
      JOIN tigre_rh.cert_exam_version v USING (campaign, version)
      WHERE a.generation_id = $1 AND a.participant_id = $2 ORDER BY a.number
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
  client: CertificationClient, campaign: CertificationCampaign, kind: 'exam' | 'conformity', draft = false,
) => {
  if (kind === 'conformity') return getAssessmentDeclaration(client, campaign);
  const version = draft ? undefined : await getVersion(client, campaign);
  const content = version?.content ?? (await getBank(client, campaign)).draft;
  return {
    version: version?.version ?? null,
    ...(campaign !== 'Entel Empresas RUC 10' && {
      settings: publicSettings(content.settings),
      blockers: version ? [] : publicationBlockers(content),
    }),
    questions: content.questions.map(({ key: _key, reinforcement: _reinforcement, reviewGuide: _reviewGuide, ...question }) => question),
  };
};

type DueAttempt = { id: string; actor: string; token: string; dni: string };

const finalizeDueExams = async () => {
  const due = await withCertificationTransaction((client) => client.query<DueAttempt>(`
    WITH pending AS (
      SELECT a.id, a.actor, l.token::text, i.dni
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
        const row = await getLatest(client, context.generation.id, context.participant.id);
        if (row && row.id === pending.id && !row.submitted_at) {
          const version = (await getVersion(client, row.campaign, row.version))!;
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

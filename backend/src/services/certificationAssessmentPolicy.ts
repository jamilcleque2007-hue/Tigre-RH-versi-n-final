import { z } from 'zod';

const assessmentQuestionId = z.string().regex(/^[a-zA-Z0-9_-]{1,90}$/)
  .refine((id) => !['__proto__', 'constructor', 'prototype'].includes(id));

const imageData = z.string().max(1400000).regex(/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/)
  .refine(value => /^data:image\/(jpeg;base64,\/9j\/|png;base64,iVBORw0KGgo|webp;base64,UklGR)/.test(value));

const caseFields = {
  link: z.union([z.literal(''), z.string().trim().max(2048).url().regex(/^https?:\/\//i)]).optional(),
  image: z.union([z.literal(''), imageData]).optional(),
};

export const assessmentQuestion = z.object({
  ...caseFields,
  id: assessmentQuestionId,
  prompt: z.string().trim().max(3000),
  type: z.enum(['single', 'multiple', 'dropdown', 'grid', 'text']),
  required: z.boolean(),
  options: z.array(z.string().trim().max(1000)).max(50),
  rows: z.array(z.string().trim().max(1000)).max(50),
  key: z.array(z.number().int().min(-1)).max(50).nullable(),
  points: z.number().finite().min(0).max(20),
  reinforcement: z.string().trim().max(500),
  reviewGuide: z.string().trim().max(2000),
});

export const assessmentSettings = z.object({
  confirmed: z.boolean(),
  passingScore: z.number().finite().min(0).max(20).nullable(),
  durationMinutes: z.number().int().min(1).max(180).nullable(),
  randomize: z.boolean(),
  showScore: z.boolean(),
  allowRecovery: z.boolean(),
});

export const examIdSchema = z.string().regex(/^(theory1|theory2|practical|extra-[a-f0-9-]{36})$/);
export const assessmentDraft = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  description: z.string().trim().max(3000).optional(),
  ...caseFields,
  questions: z.array(assessmentQuestion).max(100),
  settings: assessmentSettings,
}).refine(draft => draft.questions.reduce((size, item) => size + (item.image?.length ?? 0), draft.image?.length ?? 0) <= 10000000,
  'Reduce el tamaño total de las imágenes.');
export type AssessmentQuestion = z.infer<typeof assessmentQuestion>;
export type AssessmentDraft = z.infer<typeof assessmentDraft>;
export const examAnswersSchema = z.record(assessmentQuestionId,
  z.union([z.array(z.number().int().min(-1).max(49)).max(50), z.string().trim().max(4000)]))
  .refine((answers) => Object.keys(answers).length <= 100);
export type ExamAnswers = z.infer<typeof examAnswersSchema>;

export const conformitySchema = z.object({
  version: z.number().int().positive(),
  answers: z.array(z.enum(['Completo', 'Parcial', 'No recibido'])).max(100),
  declaration: z.enum(['Conforme', 'Observado', 'Con observaciones', 'No conforme']),
  observations: z.string().trim().max(5000),
});

const hasDistinctContent = (values: string[], minimum: number) =>
  values.length >= minimum && values.every(Boolean) && new Set(values).size === values.length;

export const publicationBlockers = (draft: AssessmentDraft): string[] => {
  const blockers: string[] = [];
  const questions = draft.questions;
  if (!draft.settings.confirmed || draft.settings.passingScore === null) {
    blockers.push('Confirma la configuración del examen y su nota mínima.');
  }
  if (!questions.length || questions.reduce((sum, question) => sum + question.points, 0) !== 20) {
    blockers.push('El banco debe sumar exactamente 20 puntos.');
  }
  if (new Set(questions.map((question) => question.id)).size !== questions.length) {
    blockers.push('Cada pregunta debe tener un identificador distinto.');
  }
  questions.forEach((question, index) => {
    const label = `Pregunta ${index + 1}`;
    if ((!question.prompt && !question.image) || question.points <= 0) blockers.push(`${label}: completa el enunciado y el puntaje.`);
    if (question.type === 'text') {
      if (!question.reviewGuide) blockers.push(`${label}: configura el criterio de revisión manual.`);
      return;
    }
    if (!hasDistinctContent(question.options, 2)) blockers.push(`${label}: completa las alternativas.`);
    if (question.type === 'grid' && !hasDistinctContent(question.rows, 1)) blockers.push(`${label}: completa las filas.`);
    const key = question.key;
    const expected = question.type === 'grid' ? question.rows.length : 1;
    const keyShape = question.type === 'multiple'
      ? Boolean(key?.length && new Set(key).size === key.length)
      : key?.length === expected;
    if (!key || !keyShape || key.some((option) => option < 0 || option >= question.options.length)) {
      blockers.push(`${label}: configura una clave válida.`);
    }
  });
  return blockers;
};

export const answerErrors = (questions: AssessmentQuestion[], answers: ExamAnswers, complete: boolean) => {
  const errors: string[] = [];
  const questionIds = new Set(questions.map((question) => question.id));
  if (Object.keys(answers).some((id) => !questionIds.has(id))) errors.push('Hay respuestas fuera de esta versión.');
  questions.forEach((question, index) => {
    const answer = answers[question.id];
    const blank = answer === undefined || answer.length === 0;
    if (blank) {
      if (complete && question.required) errors.push(`Completa la pregunta ${index + 1}.`);
      return;
    }
    const valid = question.type === 'text'
      ? typeof answer === 'string'
      : Array.isArray(answer)
        && answer.every((value) => value < question.options.length
          && (value >= 0 || (question.type === 'grid' && !(complete && question.required))))
        && (question.type === 'grid' ? answer.length === question.rows.length
          : question.type === 'multiple' ? new Set(answer).size === answer.length
            : answer.length === 1);
    if (!valid) errors.push(`Revisa la respuesta de la pregunta ${index + 1}.`);
  });
  return errors;
};

export type ExamScores = Record<string, number | null>;
export const scoreExam = (questions: AssessmentQuestion[], answers: ExamAnswers): ExamScores => {
  const scores: ExamScores = {};
  for (const question of questions) {
    const answer = answers[question.id];
    if (question.type === 'text') {
      scores[question.id] = typeof answer === 'string' && answer.length ? null : 0;
      continue;
    }
    const key = question.key || [];
    const matches = Array.isArray(answer) && key.length > 0 && answer.length === key.length
      && (question.type === 'multiple' ? key.every((option) => answer.includes(option))
        : key.every((option, index) => answer[index] === option));
    scores[question.id] = matches ? question.points : 0;
  }
  return scores;
};

export const summarizeExamScores = (scores: ExamScores, passingScore: number) => {
  const values = Object.values(scores);
  if (values.some((value) => value === null)) return { total: null, status: 'En revisión' as const };
  const total = values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  return { total, status: total >= passingScore ? 'Aprobado' as const : 'No aprobado' as const };
};

export const conformityCoverage = (answers: string[]) =>
  answers.length ? Math.round(10000 * answers.filter((answer) => answer === 'Completo').length / answers.length) / 100 : null;

export const isCalendarDate = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

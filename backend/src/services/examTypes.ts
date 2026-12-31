export interface ExamOption { id: string; title: string }
export interface ExamGrade { score: number | null; observation: string; attemptId?: string }
export interface ExamDetails { title?: string; description?: string; link?: string; image?: string }
export const standardExams = [
  { id: 'theory1', title: 'Examen teórico 1' },
  { id: 'theory2', title: 'Examen teórico 2' },
  { id: 'practical', title: 'Examen práctico' },
];
export const examLabel = (id: string, title?: string) => {
  const base = standardExams.find(exam => exam.id === id)?.title;
  return base && title && title !== base ? base + ' · ' + title : title || base || 'Examen';
};

export const minimumExamScore = 16;
export type EnrollmentGrades = {
  evaluaciones?: Record<string, Pick<ExamGrade, 'score'>>;
  evaluacion_nota?: number | string | null;
};

// Individual grades take precedence over any previously stored average.
export function examResult({ evaluaciones, evaluacion_nota }: EnrollmentGrades) {
  const scores = evaluaciones
    ? Object.values(evaluaciones).flatMap(grade => grade?.score == null ? [] : [Number(grade.score)])
    : evaluacion_nota == null || evaluacion_nota === '' ? [] : [Number(evaluacion_nota)];
  const failed = scores.some(score => !Number.isFinite(score) || score < minimumExamScore || score > 20);
  const average = failed || !scores.length ? null
    : Number((scores.reduce((sum, score) => sum + score, 0) / scores.length).toFixed(2));
  return { failed, average };
}

export const passedExams = (person: EnrollmentGrades) => examResult(person).average !== null;

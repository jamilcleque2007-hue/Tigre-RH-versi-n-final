import type { CertificationClient, CertificationCampaign } from './certificationStore.js';
import { CertificationError, recordCertificationAudit } from './certificationStore.js';
import { normalizeCertificationDni } from './certificationPolicy.js';
import { writeDocumentData } from '../hybridDb.js';
import { examResult, standardExams, examLabel, type ExamGrade } from './examTypes.js';

export async function listExams(client: CertificationClient, campaign: CertificationCampaign, publishedOnly = false) {
  const { rows } = await client.query<{ id: string; title: string | null }>(publishedOnly ? `
    SELECT DISTINCT ON (exam_id) exam_id AS id, content->>'title' AS title
    FROM tigre_rh.cert_exam_version WHERE campaign=$1 ORDER BY exam_id, version DESC
  ` : `
    SELECT 'theory1' AS id, draft->>'title' AS title FROM tigre_rh.cert_exam_bank WHERE campaign=$1
    UNION ALL SELECT exam_id, draft->>'title' FROM tigre_rh.cert_exam_item WHERE campaign=$1
  `, [campaign]);
  const order = new Map(standardExams.map(({ id }, index) => [id, index]));
  const rank = (id: string) => order.get(id) ?? order.size;
  return rows.map(({id, title}) => ({ id, title: title || examLabel(id) }))
    .sort((a,b) => rank(a.id) - rank(b.id) || a.title.localeCompare(b.title));
}

type GradeRecord = {
  dni: string; evaluacion_nota?: number; observacion_evaluacion?: string; evaluaciones?: Record<string, ExamGrade>;
};

// Lock the enrollment while merging a single grade. Submissions and staff edits share this transaction.
export async function recordExamGrade(client: CertificationClient, actor: string, generationId: string, participantId: string,
  examId: string, input: { score?: number | null; observation?: string; attemptId?: string; dni?: string }) {
  const { rows: [row] } = await client.query<{ payload: GradeRecord }>(`
    SELECT payload FROM tigre_rh.current_documents WHERE collection_name='participants'
      AND document_id=$1 AND payload->>'training_session_id'=$2 AND NOT is_deleted FOR UPDATE
  `, [participantId, generationId]);
  if (!row || (input.attemptId && (!normalizeCertificationDni(input.dni) ||
      normalizeCertificationDni(input.dni) !== normalizeCertificationDni(row.payload.dni)))) {
    throw new CertificationError(409, 'La inscripción o el DNI cambió. Actualiza la asistencia.');
  }
  const person = row.payload;
  const grades = { ...person.evaluaciones };
  if (!person.evaluaciones && (person.evaluacion_nota != null || person.observacion_evaluacion)) {
    grades.theory1 = { score: person.evaluacion_nota == null ? null : Number(person.evaluacion_nota), observation: person.observacion_evaluacion || '' };
  }
  const previous = grades[examId];
  if (previous?.attemptId && !input.attemptId && input.score !== undefined && input.score !== previous.score) {
    throw new CertificationError(409, 'La nota proviene de un examen calificado.');
  }
  grades[examId] = {
    score: input.score === undefined ? previous?.score ?? null : input.score,
    observation: input.observation ?? previous?.observation ?? '',
    attemptId: input.attemptId ?? previous?.attemptId,
  };
  const { average } = examResult({ evaluaciones: grades });
  const update = { evaluaciones: grades, evaluacion_nota: average, observacion_evaluacion: grades.theory1?.observation || '' };
  await writeDocumentData('participants', participantId, update, true, client);
  await recordCertificationAudit(client, actor, 'exam.grade', participantId, {
    generationId, examId, previous: previous?.score, score: grades[examId].score, attemptId: input.attemptId,
  });
  return update;
}

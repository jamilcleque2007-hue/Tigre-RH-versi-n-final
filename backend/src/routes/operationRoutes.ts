import { raw, Router, type Response } from 'express';
import { randomUUID } from 'node:crypto';
import { planShiftContinuations, shiftId } from '../services/attendanceShiftPolicy.js';
import { z } from 'zod';
import { adminStorage } from '../firebaseAdmin.js';
import { dataDb as adminDb, DELETE_FIELD } from '../hybridDb.js';
import { CertificationError, withCertificationTransaction } from '../services/certificationStore.js';
import { ensureCertificationAssessmentSchema } from '../services/certificationAssessmentSchema.js';
import { resolveCertificationCampaign } from '../services/certificationPolicy.js';
import { examIdSchema } from '../services/certificationAssessmentPolicy.js';
import { listExams, recordExamGrade } from '../services/certificationExamCatalog.js';
import { passedExams, standardExams } from '../services/examTypes.js';
import { saveParticipantDetails } from '../services/participantDocumentService.js';
import { hasCampaignOjt, isInitialOnlyCampaign, isDayFiveSurveyEligible } from '../services/trainingSchedule.js';
import { isAttendanceMinutesOpen, peruAttendanceMinutes, isOperationalOjtClosed } from '../services/attendancePolicy.js';
import { ensureDayFiveOjtSurvey, ensureOperationsSurvey } from '../services/surveyAutomationService.js';
import {
  deleteCvFromGoogleDrive,
  downloadCvFromGoogleDrive,
  uploadCvToGoogleDrive,
} from '../services/googleDriveService.js';
import {
  type AuthenticatedRequest,
  requireAuth,
  requireRole, requireWritableModule,
} from '../utils/authMiddleware.js';

const router = Router();
const recordSchema = z.object({ id: z.string().min(1), training_session_id: z.string().min(1) }).passthrough();
const participantDetailsSchema = z.object({
  dni: z.union([z.string(), z.number()]).optional(),
  nombres: z.string().trim().optional(),
  apellidos: z.string().trim().optional(),
  celular: z.string().trim().optional(),
  correo: z.string().trim().optional(),
  puesto: z.string().trim().optional(),
  fuente_reclutamiento: z.string().trim().optional(),
  coordinador: z.string().trim().optional(),
  ciudad: z.string().trim().optional(),
  training_session_id: z.string().min(1),
});
const strictParticipantDetailsSchema = participantDetailsSchema.strict();
const attendanceBatchSchema = z.object({
  records: z.array(recordSchema.extend({ turno: z.enum(['AM', 'PM']).optional() })).min(1).max(1000),
});
const cvUploadSchema = z.object({
  training_session_id: z.string().min(1),
  file_name: z.string().min(1).max(180),
  content_type: z.string().min(1).max(140),
  base64: z.string().min(1).optional(),
});

const cvContentTypes = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);
const cvAllowedRoles = ['Administrador', 'Analista', 'Reclutador', 'Coordinador'];
const cvViewerRoles = ['Administrador', 'Analista', 'Reclutador', 'Coordinador', 'Formador'];

const safeFileName = (fileName: string) =>
  fileName
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 160);

const safePathSegment = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .toUpperCase()
    .slice(0, 100) || 'POSTULANTE';

const isAllowedCvFile = (fileName: string, contentType: string) =>
  cvContentTypes.has(contentType) || /\.(pdf|doc|docx)$/i.test(fileName);

const getGoogleDriveUploadError = (error: unknown) => {
  const detail = error instanceof Error ? error.message : 'error desconocido';
  const normalized = detail.toLowerCase();

  if (normalized.includes('file not found') || normalized.includes('notfound')) {
    return 'La carpeta de Google Drive no existe o no fue compartida con la cuenta de servicio del backend.';
  }
  if (normalized.includes('storagequotaexceeded') || normalized.includes('service accounts do not have storage quota')) {
    return 'La cuenta de servicio no tiene cuota propia. Usa una carpeta de una Unidad compartida y agrégala como Administrador de contenido.';
  }
  if (normalized.includes('access not configured') || normalized.includes('has not been used') || normalized.includes('disabled')) {
    return 'La API de Google Drive no está habilitada en el proyecto de Google Cloud del backend.';
  }
  if (normalized.includes('insufficient') || normalized.includes('permission')) {
    return 'La cuenta de servicio del backend no tiene permisos de edición sobre la carpeta de Google Drive.';
  }

  return detail;
};

const getStorageBucketCandidates = (preferredBucket?: string) => {
  const projectId = process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID;
  return Array.from(new Set([
    preferredBucket,
    process.env.VITE_FIREBASE_STORAGE_BUCKET,
    projectId ? `${projectId}.firebasestorage.app` : undefined,
    process.env.FIREBASE_STORAGE_BUCKET,
    projectId ? `${projectId}.appspot.com` : undefined,
  ].filter((bucket): bucket is string => Boolean(bucket))));
};

const isAssignedTrainer = (data: Record<string, unknown> | undefined, userId: string) =>
  data?.formador_id === userId ||
  [data?.formador_ids, data?.formador_capacitacion_inicial_ids, data?.formador_ojt_ids]
    .some((ids) => Array.isArray(ids) && ids.includes(userId));

const hasSplitTrainerAssignment = (data: Record<string, unknown> | undefined) =>
  Array.isArray(data?.formador_capacitacion_inicial_ids) || Array.isArray(data?.formador_ojt_ids);

const isInitialTrainer = (data: Record<string, unknown> | undefined, userId: string) =>
  hasSplitTrainerAssignment(data)
    ? Array.isArray(data?.formador_capacitacion_inicial_ids) && data.formador_capacitacion_inicial_ids.includes(userId)
    : isAssignedTrainer(data, userId);

const isOjtTrainer = (data: Record<string, unknown> | undefined, userId: string) =>
  hasSplitTrainerAssignment(data)
    ? Array.isArray(data?.formador_ojt_ids) && data.formador_ojt_ids.includes(userId)
    : isAssignedTrainer(data, userId);

const canTrainerEditAttendanceDay = (data: Record<string, unknown> | undefined, userId: string, day: number) =>
  (day <= 5 && isInitialTrainer(data, userId)) || (day >= 6 && isOjtTrainer(data, userId));

const normalizeAttendanceStatus = (value: unknown) => String(value || '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .trim()
  .toLowerCase();

const isDropoutAttendance = (value: unknown) =>
  ['desistio', 'baja'].includes(normalizeAttendanceStatus(value));

const ownsSession = async (req: AuthenticatedRequest, sessionId: string) => {
  const session = await adminDb.collection('sessions').doc(sessionId).get();
  if (!session.exists) return false;
  if (req.user!.rol === 'Formador') return isAssignedTrainer(session.data(), req.user!.uid);
  if (req.user!.rol === 'Reclutador') {
    const data = session.data();
    return data?.reclutador_id === req.user!.uid ||
      (Array.isArray(data?.reclutador_ids) && data.reclutador_ids.includes(req.user!.uid));
  }
  return true;
};

const syncOjtSurveyForEligibleParticipant = async (
  participant: Record<string, unknown>,
  session: Record<string, unknown> | undefined,
  userId: string,
) => {
  if (!session || !participant.id) return;
  const sessionId = String(session.id || participant.training_session_id || '');
  const attendance = await adminDb.collection('attendance').where('participant_id', '==', participant.id).get();
  await ensureDayFiveOjtSurvey({ ...session, id: sessionId }, [participant],
    attendance.docs.map((doc) => doc.data()), userId);
};

const getBusinessDay = (start: unknown, day: number) => {
  const date = new Date(`${String(start || '')}T12:00:00`);
  if (Number.isNaN(date.getTime())) return '';
  while ([0, 6].includes(date.getDay())) date.setDate(date.getDate() + 1);
  for (let count = 1; count < day;) {
    date.setDate(date.getDate() + 1);
    if (date.getDay() !== 0 && date.getDay() !== 6) count += 1;
  }
  return date.toISOString().slice(0, 10);
};

const canAccessParticipant = async (req: AuthenticatedRequest, participantId: string) => {
  const participantDoc = await adminDb.collection('participants').doc(participantId).get();
  if (!participantDoc.exists) return null;
  const participant = { id: participantDoc.id, ...participantDoc.data() } as Record<string, unknown>;
  const sessionId = String(participant.training_session_id || '');
  if (!sessionId || !(await ownsSession(req, sessionId))) return null;
  return { participantDoc, participant, sessionId };
};

const attendanceWriteError = async (req: AuthenticatedRequest, sessionId: string, session: Record<string, unknown>, records: Record<string, unknown>[]) => {
  if (records.some((record) => !Number.isInteger(Number(record.dia)) || Number(record.dia) < 1 || Number(record.dia) > 5)) return 'La capacitacion comprende solamente D1-D5.';
  if (req.user!.rol === 'Administrador') return null;
  if (records.some((record) => Number(record.dia) >= 6)) {
    const module = session.ojt_module_id ? await adminDb.collection('ojt_modules').doc(String(session.ojt_module_id)).get() : null;
    if (isOperationalOjtClosed(session, module?.data()?.estado)) return 'Esta capacitacion OJT esta cerrada.';
  }
  if (isAttendanceMinutesOpen(peruAttendanceMinutes())) return null;
  const reopens = await adminDb.collection('reopens').where('training_session_id', '==', sessionId).get();
  const now = Date.now();
  const approvedDays = new Set(reopens.docs.filter((doc) => {
    const data = doc.data();
    return data.estado === 'aprobada' &&
      (!data.habilitado_hasta || new Date(String(data.habilitado_hasta)).getTime() >= now);
  }).map((doc) => Number(doc.data().dia_capacitacion)));
  if (records.every((record) => approvedDays.has(Number(record.dia)))) return null;
  const previous = (await adminDb.collection('attendance').where('training_session_id', '==', sessionId).get()).docs.map((doc) => doc.data());
  // Preserve the existing propagation of a reopened dropout, only within its assigned phase.
  const allowed = records.every((record) => approvedDays.has(Number(record.dia)) ||
    (isDropoutAttendance(record.estado_asistencia) && [...records, ...previous].some((base) =>
      approvedDays.has(Number(base.dia)) && Number(base.dia) < Number(record.dia) &&
      (Number(base.dia) <= 5) === (Number(record.dia) <= 5) &&
      ['participant_id', 'estado_asistencia', 'motivo_desercion', 'observacion'].every((field) => base[field] === record[field]))) ||
    (record.estado_asistencia === 'Seleccionar' &&
      previous.some((old) => old.participant_id === record.participant_id && Number(old.dia) === Number(record.dia) && isDropoutAttendance(old.estado_asistencia)) &&
      records.some((base) => approvedDays.has(Number(base.dia)) && base.participant_id === record.participant_id &&
        Number(base.dia) < Number(record.dia) && (Number(base.dia) <= 5) === (Number(record.dia) <= 5) &&
        !isDropoutAttendance(base.estado_asistencia) && previous.some((old) =>
          old.participant_id === base.participant_id && Number(old.dia) === Number(base.dia) &&
          (isDropoutAttendance(old.estado_asistencia) || Boolean(old.motivo_desercion))))));
  return allowed ? null : 'Registro habilitado de 08:00 a 19:00 (Peru). Solicita una reapertura fuera de horario.';
};

router.put(
  '/attendance/bulk',
  requireAuth,
  requireRole(['Administrador', 'Analista', 'Formador']),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
    const parsed = attendanceBatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ message: 'Los registros de asistencia son invalidos.' });
      return;
    }

    const sessions = new Map<string, Record<string, unknown>>();
    for (const record of parsed.data.records) {
      const sessionId = String(record.training_session_id);
      if (!sessions.has(sessionId)) {
        const session = await adminDb.collection('sessions').doc(sessionId).get();
        if (!session.exists || !(await ownsSession(req, sessionId))) {
          res.status(403).json({ message: 'No puedes modificar esta asistencia.' });
          return;
        }
        sessions.set(sessionId, session.data());
      }
      if (sessions.get(sessionId)?.training_model === 'split_ojt' && Number(record.dia) >= 6 && !sessions.get(sessionId)?.ojt_module_id) {
        res.status(409).json({ message: 'Asigna OJT antes de registrar esta asistencia.' });
        return;
      }
      if (
        ['Formador', 'Analista'].includes(req.user!.rol) &&
        !canTrainerEditAttendanceDay(sessions.get(sessionId), req.user!.uid, Number(record.dia))
      ) {
        res.status(403).json({ message: 'Uno de los dias no corresponde a tu fase asignada.' });
        return;
      }
    }

    for (const [sessionId, session] of sessions) {
      const error = await attendanceWriteError(req, sessionId, session,
        parsed.data.records.filter((record) => record.training_session_id === sessionId));
      if (error) { res.status(403).json({ message: error }); return; }
    }
    if (parsed.data.records.some((record) => record.turno)) {
      if (parsed.data.records.some((record) => !record.turno)) {
        res.status(400).json({ message: 'No mezcles registros historicos y turnos en un guardado.' }); return;
      }
      const savedRecords: Record<string, any>[] = [];
      const ids = new Set<string>();
      for (const record of parsed.data.records) {
        if (!record.participant_id) {
          res.status(400).json({ message: 'Falta el participante de la asistencia.' }); return;
        }
        if (!['Asistió', 'Tardanza', 'Faltó', 'Descanso médico', 'Desistió', 'Baja', 'Feriado', 'Seleccionar'].includes(String(record.estado_asistencia))) {
          res.status(400).json({ message: 'Estado de asistencia invalido.' }); return;
        }
        const id = `att-shift-${encodeURIComponent(record.training_session_id)}-${encodeURIComponent(String(record.participant_id))}-${Number(record.dia)}-${record.turno}`;
        if (ids.has(id)) { res.status(400).json({ message: 'El turno contiene marcas repetidas.' }); return; }
        ids.add(id);
        const { evidencia_disponible: _available, ...data } = record;
        savedRecords.push({ ...data, id, registrado_por: req.user!.uid, fecha_registro: new Date().toISOString() });
      }
      const people = new Map(savedRecords.map((record) => [String(record.participant_id), String(record.training_session_id)]));
      let committedRecords: Record<string, any>[] = [];
      const surveyParticipants: Record<string, any>[] = [];
      const surveyAttendance: Record<string, any>[] = [];
      // Lock each participant before reading both shifts. The marks and continuations commit together.
      await adminDb.runTransaction(async (transaction) => {
        const plans: Array<{ records: Record<string, any>[]; participant: Record<string, any>; update: boolean }> = [];
        const participantDocs = await transaction.getAll([...people.keys()].sort().map((id) => adminDb.collection('participants').doc(id)));
        const participantsById = new Map(participantDocs.map((doc) => [doc.id, doc]));
        const attendanceRefs = [...people].flatMap(([id, sessionId]) =>
          Array.from({ length: 5 }, (_, index) => ['AM', 'PM'].map((turno) =>
            adminDb.collection('attendance').doc(shiftId(sessionId, id, index + 1, turno)))).flat());
        const attendanceDocs = await transaction.getAll(attendanceRefs);
        const previousById = new Map(attendanceDocs.filter((doc) => doc.exists).map((doc) => [doc.id, { ...doc.data(), id: doc.id }]));
        for (const [id, sessionId] of [...people].sort(([a], [b]) => a.localeCompare(b))) {
          const document = participantsById.get(id);
          if (!document?.exists || document.data().training_session_id !== sessionId ||
            savedRecords.some((record) => record.participant_id === id && record.training_session_id !== sessionId)) {
            throw Object.assign(new Error('El participante no pertenece a la capacitacion.'), { status: 403 });
          }
          const participant: Record<string, any> = { ...document.data(), id };
          const previous: Record<string, any>[] = [];
          for (let day = 1; day <= 5; day++) for (const turno of ['AM', 'PM']) {
            const record = previousById.get(shiftId(sessionId, id, day, turno));
            if (record) previous.push(record);
          }
          const session = sessions.get(sessionId)!;
          const plan = planShiftContinuations(previous, savedRecords.filter((record) => record.participant_id === id),
            (day) => getBusinessDay(session.fecha_inicio, day));
          const update = !['Alta confirmada', 'No alta'].includes(String(participant.estado_alta)) &&
            (plan.hasDropout || isDropoutAttendance(participant.estado_final));
          plans.push({ records: plan.writes, participant: { ...participant,
            estado_final: plan.hasDropout ? 'Desistió' : 'En formación' }, update });
          if (savedRecords.some((record) => record.participant_id === id && Number(record.dia) === 5)) {
            surveyParticipants.push(participant);
            const effective = new Map(previous.map((record) => [record.id, record]));
            for (const record of plan.writes) effective.set(record.id, record);
            surveyAttendance.push(...effective.values());
          }
        }
        const writes: Array<{ ref: ReturnType<ReturnType<typeof adminDb.collection>['doc']>; data: Record<string, any> }> = [];
        for (const plan of plans) {
          for (const record of plan.records) writes.push({ ref: adminDb.collection('attendance').doc(record.id),
            data: { ...previousById.get(record.id), ...record } });
          if (plan.update) {
            writes.push({ ref: adminDb.collection('participants').doc(plan.participant.id), data: plan.participant });
          }
        }
        transaction.setAll(writes);
        committedRecords = plans.flatMap((plan) => plan.records);
      });
      for (const sessionId of new Set(surveyParticipants.map((participant) => String(participant.training_session_id)))) {
        try {
          await ensureDayFiveOjtSurvey({ ...sessions.get(sessionId), id: sessionId }, surveyParticipants, surveyAttendance, req.user!.uid);
        } catch (error) {
          // Attendance is already durable; survey reconciliation can retry on bootstrap.
          console.error('Survey synchronization after shift save:', error);
        }
      }
      res.json({ ok: true, saved: savedRecords.length, records: committedRecords }); return;
    }
    const writer = adminDb.bulkWriter();
    parsed.data.records.forEach((record) => {
      writer.set(adminDb.collection('attendance').doc(String(record.id)), record, { merge: true });
    });
    await writer.close();
    const correctedParticipants = new Map<string, string>();
    parsed.data.records.forEach((record) => {
      if (Number(record.dia) <= 5 && record.participant_id) {
        correctedParticipants.set(String(record.participant_id), String(record.training_session_id));
      }
    });
    for (const [participantId, sessionId] of correctedParticipants) {
      const participant = await adminDb.collection('participants').doc(participantId).get();
      const session = sessions.get(sessionId);
      if (participant.exists && session) {
        await syncOjtSurveyForEligibleParticipant(
          { id: participant.id, ...participant.data() },
          { id: sessionId, ...session },
          req.user!.uid,
        );
      }
    }
    res.json({ ok: true, saved: parsed.data.records.length });
    } catch (error) {
      console.error('Attendance batch save failed:', error);
      if ((error as { status?: number }).status === 403) {
        res.status(403).json({ message: (error as Error).message }); return;
      }
      res.status(503).json({ message: 'No se pudo confirmar el guardado. Conserva las marcas y vuelve a intentar.' });
    }
  },
);

router.put(
  '/attendance/:id',
  requireAuth,
  requireRole(['Administrador', 'Analista', 'Formador']),
  async (req: AuthenticatedRequest, res: Response) => {
    const parsed = recordSchema.safeParse({ ...req.body, id: req.params.id });
    if (!parsed.success || !(await ownsSession(req, parsed.data.training_session_id))) {
      res.status(403).json({ message: 'No puedes modificar esta asistencia.' });
      return;
    }
    const session = await adminDb.collection('sessions').doc(parsed.data.training_session_id).get();
    if (session.data()?.training_model === 'split_ojt' && Number(parsed.data.dia) >= 6 && !session.data()?.ojt_module_id) {
      res.status(409).json({ message: 'Asigna OJT antes de registrar esta asistencia.' });
      return;
    }
    if (['Formador', 'Analista'].includes(req.user!.rol)) {
      if (!canTrainerEditAttendanceDay(session.data(), req.user!.uid, Number(parsed.data.dia))) {
        res.status(403).json({ message: 'Este día de asistencia no corresponde a tu fase asignada.' });
        return;
      }
    }
    const attendanceRef = adminDb.collection('attendance').doc(req.params.id);
    const accessError = await attendanceWriteError(req, parsed.data.training_session_id, session.data(), [parsed.data]);
    if (accessError) { res.status(403).json({ message: accessError }); return; }
    const previousAttendance = await attendanceRef.get();
    const previousData = previousAttendance.data();
    const isDropoutCorrection =
      (isDropoutAttendance(previousData?.estado_asistencia) ||
        Boolean(String(previousData?.motivo_desercion || '').trim())) &&
      !isDropoutAttendance(parsed.data.estado_asistencia);

    if (!isDropoutCorrection) {
      await attendanceRef.set(parsed.data, { merge: true });
      if (Number(parsed.data.dia) <= 5) {
        const participant = await adminDb.collection('participants').doc(String(parsed.data.participant_id || '')).get();
        if (participant.exists) {
          await syncOjtSurveyForEligibleParticipant(
            { id: participant.id, ...participant.data() },
            { id: parsed.data.training_session_id, ...session.data() },
            req.user!.uid,
          );
        }
      }
      res.json({ ok: true });
      return;
    }

    const participantId = String(parsed.data.participant_id || previousData?.participant_id || '');
    const correctedDay = Number(parsed.data.dia);
    if (!participantId || !Number.isFinite(correctedDay)) {
      res.status(400).json({ message: 'Datos de asistencia invalidos.' });
      return;
    }

    const participantAttendanceSnapshot = await adminDb
      .collection('attendance')
      .where('participant_id', '==', participantId)
      .get();
    const sameSessionAttendance = participantAttendanceSnapshot.docs.filter(
      (document) => String(document.data().training_session_id || '') === parsed.data.training_session_id,
    );
    const propagatedDropouts = sameSessionAttendance.filter((document) => {
      const data = document.data();
      return document.id !== req.params.id &&
        Number(data.dia) > correctedDay &&
        isDropoutAttendance(data.estado_asistencia);
    });
    const staleDropoutMetadata = sameSessionAttendance.filter((document) => {
      const data = document.data();
      return document.id !== req.params.id &&
        !isDropoutAttendance(data.estado_asistencia) &&
        Boolean(String(data.motivo_desercion || '').trim());
    });
    const propagatedIds = new Set(propagatedDropouts.map((document) => document.id));
    const hasRemainingDropout = sameSessionAttendance.some((document) =>
      document.id !== req.params.id &&
      !propagatedIds.has(document.id) &&
      isDropoutAttendance(document.data().estado_asistencia),
    );

    const correctedAttendance: Record<string, unknown> = {
      ...parsed.data,
      motivo_desercion: DELETE_FIELD,
    };
    if (parsed.data.observacion === undefined) correctedAttendance.observacion = DELETE_FIELD;
    if (parsed.data.evidencia_nombre === undefined) correctedAttendance.evidencia_nombre = DELETE_FIELD;
    if (parsed.data.evidencia_imagen === undefined) correctedAttendance.evidencia_imagen = DELETE_FIELD;

    const participantRef = adminDb.collection('participants').doc(participantId);
    const participantSnapshot = !hasRemainingDropout ? await participantRef.get() : null;
    const shouldReactivateParticipant =
      !hasRemainingDropout &&
      isDropoutAttendance(participantSnapshot?.data()?.estado_final);

    const writer = adminDb.bulkWriter();
    writer.set(attendanceRef, correctedAttendance, { merge: true });
    propagatedDropouts.forEach((document) => {
      writer.set(document.ref, {
        estado_asistencia: 'Seleccionar',
        minutos_tardanza: DELETE_FIELD,
        motivo_desercion: DELETE_FIELD,
        observacion: DELETE_FIELD,
        evidencia_nombre: DELETE_FIELD,
        evidencia_imagen: DELETE_FIELD,
        registrado_por: req.user!.uid,
        fecha_registro: new Date().toISOString(),
      }, { merge: true });
    });
    staleDropoutMetadata.forEach((document) => {
      writer.set(document.ref, {
        motivo_desercion: DELETE_FIELD,
      }, { merge: true });
    });
    if (shouldReactivateParticipant) {
      writer.set(participantRef, {
        estado_final: 'En formación',
        motivo_desercion: DELETE_FIELD,
      }, { merge: true });
    }
    await writer.close();
    if (correctedDay <= 5 && participantSnapshot) {
      await syncOjtSurveyForEligibleParticipant(
        { id: participantSnapshot.id, ...participantSnapshot.data(), ...(shouldReactivateParticipant ? { estado_final: 'En formación' } : {}) },
        { id: parsed.data.training_session_id, ...session.data() },
        req.user!.uid,
      );
    }
    res.json({ ok: true });
  },
);

router.put(
  '/confirmations/:id',
  requireAuth,
  requireRole(['Administrador', 'Analista', 'Formador', 'Reclutador', 'Coordinador']),
  async (req: AuthenticatedRequest, res: Response) => {
    const parsed = recordSchema.safeParse({ ...req.body, id: req.params.id });
    const mustOwnSession = req.user!.rol === 'Formador';
    if (
      !parsed.success ||
      (mustOwnSession && !(await ownsSession(req, parsed.data.training_session_id)))
    ) {
      res.status(403).json({ message: 'No puedes modificar esta alta.' });
      return;
    }
    if (parsed.data.estado_alta === 'Alta confirmada' && req.user!.rol !== 'Administrador') {
      res.status(403).json({ message: 'Solo Admin puede confirmar altas.' });
      return;
    }
    let sessionData: Record<string, unknown> | undefined;
    if (parsed.data.estado_alta === 'Alta confirmada') {
      const session = await adminDb.collection('sessions').doc(parsed.data.training_session_id).get();
      sessionData = session.data();
      const participant = await adminDb.collection('participants').doc(String(parsed.data.participant_id || '')).get();
      const records = await adminDb.collection('attendance').where('participant_id', '==', parsed.data.participant_id).get();
      const alreadyConfirmed = participant.data()?.estado_alta === 'Alta confirmada';
      if (!alreadyConfirmed && (participant.data()?.training_session_id !== parsed.data.training_session_id ||
          !isDayFiveSurveyEligible({ ...participant.data(), id: participant.id }, records.docs.map((doc) => doc.data())))) {
        res.status(409).json({ message: 'El alta requiere asistencia D5, resultado Apto y ningún examen desaprobado.' });
        return;
      }
    }

    const nextParticipantStatus =
      parsed.data.estado_alta === 'Alta confirmada'
        ? 'Alta confirmada'
        : parsed.data.estado_alta === 'No alta'
          ? 'Completó capacitación'
          : 'Pendiente de alta';
    const writer = adminDb.bulkWriter();
    writer.set(adminDb.collection('confirmations').doc(req.params.id), parsed.data, { merge: true });
    if (typeof parsed.data.participant_id === 'string' && parsed.data.participant_id) {
      writer.set(
        adminDb.collection('participants').doc(parsed.data.participant_id),
        {
          estado_final: nextParticipantStatus,
          estado_alta: parsed.data.estado_alta,
        },
        { merge: true },
      );
    }
    await writer.close();
    if (parsed.data.estado_alta === 'Alta confirmada' && sessionData) {
      await ensureOperationsSurvey({ id: parsed.data.training_session_id, ...sessionData }, req.params.id, req.user!.uid);
    }
    res.json({ ok: true });
  },
);

const saveRecruiterDetails = async (req: AuthenticatedRequest, res: Response, legacy = false) => {
  if (req.user!.module_view_only.includes('formacion:asistencia')) {
    res.status(403).json({ message: 'Este apartado es de solo vista.' });
    return;
  }
  // Older clients send the full participant. Only the editor's fields may be persisted.
  const parsed = (legacy ? participantDetailsSchema : strictParticipantDetailsSchema).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ message: 'Los datos del postulante no son válidos.' });
    return;
  }
  try {
    const participant = await saveParticipantDetails(req.params.id, parsed.data, req.user!);
    res.json({ ok: true, participant });
  } catch (error) {
    const failure = error as Error & { status?: number };
    if (!failure.status) console.error('Error updating participant details:', error);
    res.status(failure.status || 500).json({ message: failure.status ? failure.message : 'No se pudieron guardar los datos del postulante.' });
  }
};

router.put(
  '/participants/:id/details',
  requireAuth,
  requireRole(['Reclutador']),
  (req: AuthenticatedRequest, res: Response) => saveRecruiterDetails(req, res),
);

router.get('/sessions/:id/exams', requireAuth, requireRole(['Administrador', 'Formador', 'Analista', 'Coordinador', 'Sistemas', 'Reclutador']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!(await ownsSession(req, req.params.id))) {
      res.status(403).json({ message: 'Generación no disponible.' });
      return;
    }
    const session = await adminDb.collection('sessions').doc(req.params.id).get();
    const data = session.data();
    const campaign = resolveCertificationCampaign(data?.campaña || data?.campana);
    await ensureCertificationAssessmentSchema();
    res.json(campaign ? await withCertificationTransaction(client => listExams(client, campaign)) : standardExams);
  });

const evaluationPatch = z.object({
  generationId: z.string().min(1), examId: examIdSchema,
  score: z.number().min(0).max(20).nullable().optional(),
  observation: z.string().trim().max(3000).optional(),
}).strict().refine(data => data.score !== undefined || data.observation !== undefined);

router.put('/participants/:id/evaluation', requireAuth, requireRole(['Administrador', 'Formador', 'Analista']),
  requireWritableModule('formacion:asistencia'), async (req: AuthenticatedRequest, res: Response) => {
    const patch = evaluationPatch.safeParse(req.body);
    if (!patch.success) {
      res.status(422).json({ message: 'Revisa el examen y la nota de 0 a 20.' });
      return;
    }
    const { generationId, examId, score, observation } = patch.data;
    const session = (await adminDb.collection('sessions').doc(generationId).get()).data();
    if (!session || (req.user!.rol !== 'Administrador' && !isInitialTrainer(session, req.user!.uid))) {
      res.status(403).json({ message: 'No puedes calificar esta generación.' });
      return;
    }
    const campaign = resolveCertificationCampaign(session.campaña || session.campana);
    try {
      await ensureCertificationAssessmentSchema();
      const update = await withCertificationTransaction(async client => {
        const options = campaign ? await listExams(client, campaign) : standardExams;
        if (!options.some(exam => exam.id === examId)) throw new CertificationError(422, 'Examen no disponible.');
        return recordExamGrade(client, req.user!.uid, generationId, req.params.id, examId, {
          score: score == null ? score : Number(score.toFixed(2)), observation,
        });
      });
      const participant = await adminDb.collection('participants').doc(req.params.id).get();
      await syncOjtSurveyForEligibleParticipant({ ...participant.data(), id: req.params.id }, session, req.user!.uid);
      res.json({ ok: true, ...update });
    } catch (error) {
      if (!(error instanceof CertificationError)) throw error;
      res.status(error.status).json({ message: error.message });
    }
  });

router.put(
  '/participants/:id',
  requireAuth,
  requireRole(['Administrador', 'Analista', 'Formador', 'Reclutador', 'Coordinador']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (req.user!.rol === 'Reclutador') {
      await saveRecruiterDetails(req, res, true);
      return;
    }
    const parsed = recordSchema.safeParse({ ...req.body, id: req.params.id });
    if (!parsed.success || !(await ownsSession(req, parsed.data.training_session_id))) {
      res.status(403).json({ message: 'No puedes modificar este participante.' });
      return;
    }
    const currentParticipant = await adminDb.collection('participants').doc(req.params.id).get();
    const currentData = currentParticipant.data();
    const advancing = (parsed.data.resultado_formacion === 'Apto' && currentData?.resultado_formacion !== 'Apto') ||
      (parsed.data.resultado_formacion_ojt === 'Apto' && currentData?.resultado_formacion_ojt !== 'Apto') ||
      (parsed.data.estado_final === 'Pendiente de alta' && currentData?.estado_final !== 'Pendiente de alta') ||
      (parsed.data.estado_alta === 'Alta confirmada' && currentData?.estado_alta !== 'Alta confirmada');
    if (advancing && !passedExams(currentData ?? {})) {
      res.status(409).json({ message: 'Se requiere una nota de 16 o más en cada examen calificado para continuar.' });
      return;
    }
    // A stale attendance row must never overwrite an exam submission.
    delete parsed.data.evaluaciones;
    if (currentParticipant.exists) {
      delete parsed.data.evaluacion_nota;
      if (currentData.evaluaciones || currentData.observacion_evaluacion || !parsed.data.observacion_evaluacion) {
        delete parsed.data.observacion_evaluacion;
      }
    }
    if (currentParticipant.exists && parsed.data.dni !== undefined && String(parsed.data.dni).trim() !== String(currentData.dni ?? '').trim()) {
      if (!['Administrador', 'Coordinador'].includes(req.user!.rol) ||
        req.user!.module_view_only.includes('formacion:asistencia')) {
        res.status(403).json({ message: 'No tienes permiso para corregir el documento del postulante.' });
        return;
      }
      if (currentData.training_session_id !== parsed.data.training_session_id || !(await ownsSession(req, String(currentData.training_session_id)))) {
        res.status(403).json({ message: 'No puedes modificar este participante.' });
        return;
      }
      try {
        const participant = await saveParticipantDetails(req.params.id, parsed.data, req.user!);
        res.json({ ok: true, participant });
      } catch (error) {
        const failure = error as Error & { status?: number };
        res.status(failure.status || 500).json({ message: failure.status ? failure.message : 'No se pudo guardar el documento del postulante.' });
      }
      return;
    }
    if (req.user!.rol !== 'Administrador' &&
      ((parsed.data.estado_alta === 'Alta confirmada' && currentData?.estado_alta !== 'Alta confirmada') ||
        (parsed.data.estado_final === 'Alta confirmada' && currentData?.estado_final !== 'Alta confirmada') ||
        (currentData?.estado_alta === 'Alta confirmada' && parsed.data.estado_alta && parsed.data.estado_alta !== 'Alta confirmada'))) {
      res.status(403).json({ message: 'Solo Admin puede confirmar altas.' });
      return;
    }
    if (req.user!.rol === 'Formador') {
      const session = await adminDb.collection('sessions').doc(parsed.data.training_session_id).get();
      const sessionData = session.data();
      const allowed: Record<string, unknown> = {};
      if (isInitialTrainer(sessionData, req.user!.uid)) {
        allowed.resultado_formacion = parsed.data.resultado_formacion;
        allowed.comentario_aptitud = parsed.data.comentario_aptitud;
        allowed.motivo_no_apt = parsed.data.motivo_no_apt;
        if (sessionData?.training_model === 'split_ojt') {
          allowed.resultado_formacion = parsed.data.resultado_formacion;
          allowed.comentario_aptitud = parsed.data.comentario_aptitud;
          allowed.motivo_no_apt = parsed.data.motivo_no_apt;
        }
      }
      if (isOjtTrainer(sessionData, req.user!.uid)) {
        if (sessionData?.training_model === 'split_ojt') allowed.resultado_formacion_ojt = parsed.data.resultado_formacion_ojt;
        else allowed.resultado_formacion = parsed.data.resultado_formacion;
        if (sessionData?.training_model === 'split_ojt') {
          allowed.comentario_aptitud_ojt = parsed.data.comentario_aptitud_ojt;
          allowed.motivo_no_apt_ojt = parsed.data.motivo_no_apt_ojt;
        } else {
          allowed.comentario_aptitud = parsed.data.comentario_aptitud;
          allowed.motivo_no_apt = parsed.data.motivo_no_apt;
        }
        allowed.estado_final = parsed.data.estado_final;
        allowed.ventas_ojt = parsed.data.ventas_ojt;
      }
      const sanitized = Object.fromEntries(Object.entries(allowed).filter(([, value]) => value !== undefined));
      if (Object.keys(sanitized).length === 0) {
        res.status(403).json({ message: 'No tienes permisos para modificar estos campos.' });
        return;
      }
      await adminDb.collection('participants').doc(req.params.id).set(sanitized, { merge: true });
      await syncOjtSurveyForEligibleParticipant({ ...currentData, ...sanitized }, sessionData, req.user!.uid);
      res.json({ ok: true });
      return;
    }
    if (req.user!.rol === 'Analista') {
      const session = await adminDb.collection('sessions').doc(parsed.data.training_session_id).get();
      if (isInitialTrainer(session.data(), req.user!.uid) || isOjtTrainer(session.data(), req.user!.uid)) {
        const { estado_alta, ...safeData } = parsed.data;
        await adminDb.collection('participants').doc(req.params.id).set(safeData, { merge: true });
        await syncOjtSurveyForEligibleParticipant({ ...currentData, ...safeData }, session.data(), req.user!.uid);
        res.json({ ok: true });
        return;
      }
    }
    await adminDb.collection('participants').doc(req.params.id).set(parsed.data, { merge: true });
    const session = await adminDb.collection('sessions').doc(parsed.data.training_session_id).get();
    await syncOjtSurveyForEligibleParticipant({ ...currentData, ...parsed.data }, session.data(), req.user!.uid);
    res.json({ ok: true });
  },
);

router.post(
  '/participants/:id/cv',
  requireAuth,
  requireRole(cvAllowedRoles),
  raw({ type: () => true, limit: '10mb' }),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      let headerFileName = '';
      try {
        headerFileName = decodeURIComponent(req.get('X-File-Name') || '');
      } catch {
        res.status(400).json({ message: 'El nombre del archivo CV no es valido.' });
        return;
      }
      const bodyData = Buffer.isBuffer(req.body) ? undefined : req.body;
      const parsed = cvUploadSchema.safeParse({
        training_session_id:
          req.query.training_session_id || req.get('X-Training-Session-Id') || bodyData?.training_session_id,
        file_name: req.query.file_name || headerFileName || bodyData?.file_name,
        content_type: Buffer.isBuffer(req.body)
          ? req.get('Content-Type')?.split(';')[0]
          : bodyData?.content_type,
        base64: bodyData?.base64,
      });
      if (!parsed.success) {
        res.status(400).json({ message: 'Datos del CV invalidos.' });
        return;
      }

    const access = await canAccessParticipant(req, req.params.id);
    if (!access || access.sessionId !== parsed.data.training_session_id) {
      res.status(403).json({ message: 'No puedes cargar CV para este participante.' });
      return;
    }
    if (!isAllowedCvFile(parsed.data.file_name, parsed.data.content_type)) {
      res.status(400).json({ message: 'Formato no permitido. Sube un archivo PDF, DOC o DOCX.' });
      return;
    }

    const buffer = Buffer.isBuffer(req.body)
      ? req.body
      : Buffer.from(parsed.data.base64 || '', 'base64');
    const maxSizeBytes = 10 * 1024 * 1024;
    if (!buffer.length || buffer.length > maxSizeBytes) {
      res.status(400).json({ message: 'El CV supera el tamaño máximo permitido de 10 MB.' });
      return;
    }

    const recordId = randomUUID();
    const participantName = [access.participant.nombres, access.participant.apellidos]
      .map((value) => String(value || '').trim())
      .filter(Boolean)
      .join(' ');
    const driveFile = await uploadCvToGoogleDrive({
      buffer,
      fileName: `${safePathSegment(participantName || req.params.id)}_${safeFileName(parsed.data.file_name)}`,
      mimeType: parsed.data.content_type,
      participantId: req.params.id,
      recordId,
      uploadedBy: req.user!.uid,
    });

    const uploadedAt = new Date().toISOString();
    const fileAccessUrl = `/api/operations/participants/${req.params.id}/cv-content`;
    const path = `google-drive://${driveFile.id}`;
    const cvRecord = {
      id: recordId,
      userId: req.user!.uid,
      postulanteId: req.params.id,
      nombrePostulante: participantName,
      cvFile: {
        id: recordId,
        name: driveFile.name,
        mimeType: driveFile.mimeType,
        size: driveFile.size,
        storageProvider: 'google_drive',
        storagePath: path,
        bucket: driveFile.folderId,
        driveFileId: driveFile.id,
        driveFolderId: driveFile.folderId,
        webViewLink: driveFile.webViewLink,
        url: fileAccessUrl,
        publicUrl: fileAccessUrl,
        downloadUrl: fileAccessUrl,
        previewUrl: fileAccessUrl,
        uploadedAt,
        uploadedBy: req.user!.uid,
      },
      createdAt: uploadedAt,
      updatedAt: uploadedAt,
    };

    const nextParticipant = {
      ...access.participant,
      cv_record_id: recordId,
      cv_file_name: driveFile.name,
      cv_file_path: path,
      cv_bucket: driveFile.folderId,
      cv_storage_provider: 'google_drive',
      cv_drive_file_id: driveFile.id,
      cv_drive_folder_id: driveFile.folderId,
      cv_content_type: driveFile.mimeType,
      cv_file_size: driveFile.size,
      cv_uploaded_at: uploadedAt,
      cv_uploaded_by: req.user!.uid,
    };
    try {
      await adminDb.collection('cv_records').doc(recordId).set(cvRecord);
      await access.participantDoc.ref.set(nextParticipant, { merge: true });
    } catch (persistenceError) {
      const rollbackTasks: Promise<unknown>[] = [
        deleteCvFromGoogleDrive(driveFile.id),
        adminDb.collection('cv_records').doc(recordId).delete(),
      ];
      await Promise.allSettled(rollbackTasks);
      throw persistenceError;
    }
    res.json({ ok: true, participant: nextParticipant });
    } catch (error) {
      console.error('Error uploading participant CV:', error);
      res.status(500).json({
        message: `No se pudo guardar el CV en Google Drive: ${getGoogleDriveUploadError(error)}`,
      });
    }
  },
);

router.get(
  '/participants/:id/cv-content',
  requireAuth,
  requireRole(cvViewerRoles),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const access = await canAccessParticipant(req, req.params.id);
      if (!access) {
        res.status(404).json({ message: 'CV no encontrado.' });
        return;
      }

      const provider = String(access.participant.cv_storage_provider || '');
      const driveFileId = String(access.participant.cv_drive_file_id || '');
      if (provider !== 'google_drive' || !driveFileId) {
        res.status(404).json({ message: 'El CV no está almacenado en Google Drive.' });
        return;
      }

      const fileBuffer = await downloadCvFromGoogleDrive(driveFileId);
      const contentType = String(access.participant.cv_content_type || 'application/octet-stream');
      const fileName = String(access.participant.cv_file_name || 'cv');
      res
        .set('Content-Type', contentType)
        .set('Content-Length', String(fileBuffer.length))
        .set('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(fileName)}`)
        .set('Cache-Control', 'private, max-age=300')
        .send(fileBuffer);
    } catch (error) {
      console.error('Error downloading participant CV from Google Drive:', error);
      res.status(500).json({
        message: error instanceof Error
          ? `No se pudo abrir el CV desde Google Drive: ${error.message}`
          : 'No se pudo abrir el CV desde Google Drive.',
      });
    }
  },
);

router.get(
  '/participants/:id/cv-url',
  requireAuth,
  requireRole(cvViewerRoles),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
    const access = await canAccessParticipant(req, req.params.id);
    const cvPath = String(access?.participant.cv_file_path || '');
    if (!access || !cvPath) {
      res.status(404).json({ message: 'CV no encontrado.' });
      return;
    }

    const bucketCandidates = getStorageBucketCandidates(String(access.participant.cv_bucket || ''));
    if (!bucketCandidates.length) {
      res.status(500).json({ message: 'Firebase Storage no esta configurado en el backend.' });
      return;
    }

    let bucketName = bucketCandidates[0];
    for (const candidate of bucketCandidates) {
      const [exists] = await adminStorage.bucket(candidate).file(cvPath).exists();
      if (exists) {
        bucketName = candidate;
        break;
      }
    }

    const [url] = await adminStorage.bucket(bucketName).file(cvPath).getSignedUrl({
      action: 'read',
      expires: Date.now() + 15 * 60 * 1000,
    });
    res.json({ url });
    } catch (error) {
      console.error('Error generating participant CV URL:', error);
      res.status(500).json({
        message: error instanceof Error
          ? `No se pudo abrir el CV: ${error.message}`
          : 'No se pudo abrir el CV.',
      });
    }
  },
);

router.delete(
  '/participants/:id',
  requireAuth,
  requireRole(['Administrador']),
  async (req: AuthenticatedRequest, res: Response) => {
    const participantDoc = await adminDb.collection('participants').doc(req.params.id).get();
    if (!participantDoc.exists) {
      res.status(404).json({ message: 'Postulante no encontrado.' });
      return;
    }

    const [
      attendanceSnapshot,
      confirmationsSnapshot,
      responsesSnapshot,
    ] = await Promise.all([
      adminDb.collection('attendance').where('participant_id', '==', req.params.id).get(),
      adminDb.collection('confirmations').where('participant_id', '==', req.params.id).get(),
      adminDb.collection('responses').where('participant_id', '==', req.params.id).get(),
    ]);

    const writer = adminDb.bulkWriter();
    writer.delete(participantDoc.ref);
    attendanceSnapshot.docs.forEach((doc) => writer.delete(doc.ref));
    confirmationsSnapshot.docs.forEach((doc) => writer.delete(doc.ref));
    responsesSnapshot.docs.forEach((doc) => writer.delete(doc.ref));
    await writer.close();

    res.json({
      ok: true,
      deleted: {
        participant: 1,
        attendance: attendanceSnapshot.size,
        confirmations: confirmationsSnapshot.size,
        responses: responsesSnapshot.size,
      },
    });
  },
);

router.put(
  '/reopens/:id',
  requireAuth,
  requireRole(['Administrador', 'Formador']),
  async (req: AuthenticatedRequest, res: Response) => {
    const parsed = recordSchema.safeParse({ ...req.body, id: req.params.id });
    if (!parsed.success || !(await ownsSession(req, parsed.data.training_session_id))) {
      res.status(403).json({ message: 'No puedes modificar esta solicitud de reapertura.' });
      return;
    }

    if (
      req.user!.rol === 'Formador' &&
      (parsed.data.formador_id !== req.user!.uid || parsed.data.estado !== 'pendiente')
    ) {
      res.status(403).json({ message: 'Solo puedes crear solicitudes pendientes propias.' });
      return;
    }

    await adminDb.collection('reopens').doc(req.params.id).set(parsed.data, { merge: true });
    const saved = await adminDb.collection('reopens').doc(req.params.id).get();
    res.json({ ok: true, request: { id: saved.id, ...saved.data() } });
  },
);

router.get(
  '/reopens',
  requireAuth,
  requireRole(['Administrador', 'Analista', 'Formador']),
  async (req: AuthenticatedRequest, res: Response) => {
    const snapshot = await adminDb.collection('reopens').get();
    const requests = (snapshot.docs
      .map((document) => ({ id: document.id, ...document.data() })) as Array<Record<string, unknown>>)
      .filter((request) => req.user!.rol !== 'Formador' || request.formador_id === req.user!.uid);
    res.set('Cache-Control', 'no-store').json({ requests });
  },
);

export { router as operationRoutes };

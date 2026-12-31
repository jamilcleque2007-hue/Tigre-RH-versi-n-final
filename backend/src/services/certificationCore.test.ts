import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { initializeApp } from 'firebase-admin/app';
import { certificationScore, latestCertificationEnrollment, normalizeCertificationDni } from './certificationPolicy.js';
import forms from './TigreRH_Examenes_Constancias.json' with { type: 'json' };
import type { CertificationClient } from './certificationStore.js';

type Group = { id: string; startDate: string };
type Attempt = { id: string; number: number; total?: number; questions: { key?: number[] }[] };
type CoreResponse = {
  generation: Group; generations: Group[]; token: string; participants: { id: string; generationId: string; phone?: string; conformity?: { status: string } }[]; revision: number;
  certification: { id: string }; attempt: Attempt; sheets: { rows: (string | number)[][] }[];
  history: { generation: Group; examAttempts: Attempt[]; certifications: { id: string }[] }[];
};

assert.equal(normalizeCertificationDni(' \t1234567\n'), '01234567');
assert.equal(normalizeCertificationDni('01234567'), '01234567');
assert.equal(normalizeCertificationDni('012345678'), null);
for (const [scores, status] of [
  [[2, 3, 3, 3], 'No certificado'],
  [[3, 3, 3, 3], 'Requiere refuerzo'],
  [[3, 4, 4, 4], 'Requiere refuerzo'],
  [[4, 4, 4, 4], 'Certificado'],
  [[5, 5, 5, 5], 'Certificado'],
] as const) assert.equal(certificationScore([...scores], 'Descripción de la evaluación')?.status, status);
assert.equal(certificationScore([3, 3, 3, 3], '  '), null);
assert.equal(certificationScore([3, 3, 3, 3], 'x'), null);
assert.equal(certificationScore([3, 3, 3, 3], '11111'), null);
assert.equal(certificationScore([5, 5, 5], '  '), null);
const candidate = { id: 'one', generationId: 'gen', dni: '01234567', name: 'Prueba', sourcePersonId: '', startDate: '2024-01-01' };
assert.equal(latestCertificationEnrollment([candidate, { ...candidate, id: 'two' }], '2026-12-31').review, true);
assert.equal(latestCertificationEnrollment([candidate, { ...candidate, id: 'two', startDate: '2024-02-01', name: 'Otra persona' }], '2026-12-31').review, true);

const database = process.env.CERTIFICATION_TEST_DATABASE_URL;
if (!database) {
  console.log('Certificación: reglas de DNI, inscripción y rúbrica verificadas. Integración PostgreSQL omitida.');
} else {
  const url = new URL(database);
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && /_test$/.test(url.pathname),
    'El ensayo de integración requiere una base de pruebas local.');
  process.env.DATABASE_URL = database;
  initializeApp({ projectId: 'certification-test' });
  const { adminAuth } = await import('../firebaseAdmin.js');
  const { closePostgresPool, getPostgresPool } = await import('../postgres.js');
  const { ensureHybridSchema } = await import('../hybridDb.js');
  const { ensureCertificationSchema } = await import('./certificationSchema.js');
  const { ensureCertificationAssessmentSchema } = await import('./certificationAssessmentSchema.js');
  const { certificationRoutes } = await import('../routes/certificationRoutes.js');
  const { certificationAssessmentRoutes } = await import('../routes/certificationAssessmentRoutes.js');

  await ensureHybridSchema();
  const pg: CertificationClient = getPostgresPool();
  const fixture = randomUUID().slice(0, 8);
  const fixtureId = (value: string) => `cert-test-${fixture}-${value}`;
  const save = (collection: string, id: string, payload: Record<string, unknown>) => pg.query(
    `INSERT INTO tigre_rh.current_documents(collection_name,document_id,payload)
     VALUES($1,$2,$3) ON CONFLICT (collection_name,document_id) DO UPDATE SET payload=EXCLUDED.payload`, [collection, id, payload],
  );
  const admin = fixtureId('admin');
  const trainer = fixtureId('trainer');
  const substitute = fixtureId('substitute');
  const coordinator = fixtureId('coordinator');
  const supervisorA = fixtureId('supervisor-a');
  const supervisorB = fixtureId('supervisor-b');
  const executive = fixtureId('executive');
  const initial = fixtureId('generation-1');
  const campaignName = 'Entel Empresas RUC 10';
  const session = (id: string, start: string) => save('sessions', id, {
    campaña: campaignName, formador_id: trainer, formador_nombre: 'Formador de prueba', estado: 'Capacitación cerrada',
    fecha_inicio: start, fecha_fin: '2024-09-30', generation_code: id,
  });
  const person = (generation: string, id: string, dni: string, names: string) => save('participants', id, {
    training_session_id: generation, dni, nombres: names, apellidos: 'de prueba', puesto: 'Ejecutivo comercial',
    asistencia_dia_1: 'Asistió', asistencia_dia_2: 'Faltó', estado_final: 'En formación',
  });
  const users = new Map([
    [admin, 'Administrador'], [trainer, 'Formador'], [substitute, 'Formador'], [coordinator, 'Coordinador'],
    [supervisorA, 'Supervisor'], [supervisorB, 'Supervisor'], [executive, 'Ejecutivo'],
  ]);
  for (const [uid, rol] of users) await save('users', uid, { nombre: uid, rol, estado: 'Activo' });
  const originalVerifier = adminAuth.verifyIdToken;
  adminAuth.verifyIdToken = async (uid) => {
    if (!users.has(uid)) throw new Error('Cuenta de prueba no disponible.');
    return { uid } as Awaited<ReturnType<typeof originalVerifier>>;
  };
  await session(initial, '2024-01-01');
  await Promise.all([ensureCertificationSchema(), ensureCertificationSchema()]);
  await ensureCertificationAssessmentSchema();
  await session(initial, '2024-01-01T00:00:00.000Z');
  const secondary = fixtureId('generation-2');
  await session(secondary, '2024-02-01');
  const links = (await pg.query<{ enabled: boolean; token: string }>(
    'SELECT enabled,token::text FROM tigre_rh.certification_links WHERE generation_id = ANY($1)', [[initial, secondary]],
  )).rows;
  assert.equal(links.length, 6);
  assert.equal(new Set(links.map(({ token }) => token)).size, 6);
  assert.ok(links.every(({ enabled }) => !enabled));

  const lastDni = (await pg.query<{ dni: number }>(
    "SELECT COALESCE(MAX((payload->>'dni')::int),10000000) AS dni FROM tigre_rh.current_documents WHERE collection_name='participants' AND payload->>'dni' ~ '^[0-9]{8}$'",
  )).rows[0].dni;
  const sample = Array.from({ length: 20 }, (_, index) => ({ id: fixtureId(`person-${index}`), dni: String(lastDni + index + 1) }));
  for (const [index, entry] of sample.entries()) await person(initial, entry.id, entry.dni, `Persona ${index}`);

  const app = express();
  app.use(express.json());
  app.use('/api/certification', certificationRoutes, certificationAssessmentRoutes);
  const { operationRoutes } = await import('../routes/operationRoutes.js');
  app.use('/api/operations', operationRoutes);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const call = async (path: string, opts: { uid?: string; token?: string; dni?: string; method?: string; body?: unknown; expected?: number } = {}) => {
    const { uid, token, dni, body, method = opts.body === undefined ? 'GET' : 'POST', expected = 200 } = opts;
    const response = await fetch(base + (path.startsWith('/operations/') ? '' : '/certification') + path, {
      method,
      headers: {
        ...(uid ? { Authorization: `Bearer ${uid}` } : {}),
        ...(token ? { 'X-Certification-Token': token } : {}),
        ...(dni ? { 'X-Certification-DNI': dni } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const value = await response.json();
    assert.equal(response.status, expected, `${method} ${path}: ${JSON.stringify(value)}`);
    return value as CoreResponse;
  };

  try {
    const missing = fixtureId('legacy');
    await save('sessions', missing, { campaña: '', campana: 'Culqi', fecha_inicio: '2024-01-01' });
    type Panel = { links: { generationId: string; kind: string; token?: string; enabled: boolean }[] };
    const panelLinks = async () => (await call('/workspace', { uid: admin }) as CoreResponse & Panel).links;
    const repaired = (await panelLinks()).filter(link => link.generationId === missing);
    assert.equal(repaired.length, 3);
    assert.ok(repaired.every(link => link.token && !link.enabled));
    const originalLink = (await panelLinks()).find(link => link.generationId === initial && link.kind === 'certification')!;
    await call('/access/metadata', { token: originalLink.token, expected: 404 });
    await call('/access/metadata', { token: 'incompleto', expected: 404 });
    await call('/access/metadata', { token: randomUUID(), expected: 404 });
    const closedPreview = await call(`/links/${initial}/exam/preview?draft=1`, { uid: admin });
    assert.equal(closedPreview.generation.id, initial);
    await call(`/links/${initial}/exam/preview?draft=1`, { uid: trainer, expected: 403 });
    const certificationLink = `/links/${initial}/certification`;
    for (const uid of [trainer, coordinator]) await call(certificationLink, { uid, body: { enabled: true }, expected: 403 });
    await call('/export', { uid: trainer, body: { participantIds: [sample[0].id] }, expected: 403 });
    await call('/workspace', { uid: executive, expected: 403 });
    assert.deepEqual((await call('/workspace', { uid: coordinator })).generations, []);
    await call('/coordinators/scope', { uid: admin, body: { uid: coordinator, generationIds: [initial], reason: 'Ámbito de prueba' } });
    const ids = [fixtureId('supervisor-seed-a'), fixtureId('supervisor-seed-b')];
    for (const [index, supervisorId] of ids.entries()) {
      await pg.query('INSERT INTO tigre_rh.certification_supervisors (id,name,campaigns) VALUES ($1,$2,$3)',
        [supervisorId, `Supervisor de prueba ${index}`, [campaignName]]);
      await call('/identity', { uid: admin, body: { generationId: initial, supervisorId, uid: index === 0 ? supervisorA : supervisorB, reason: 'Cuenta comprobada' } });
      await call('/assignments', { uid: trainer, body: {
        generationId: initial, supervisorId, participantIds: sample.slice(index * 10, index * 10 + 10).map(({ id }) => id),
      } });
    }
    const { token } = await call(certificationLink, { uid: admin, body: { enabled: true } });
    assert.equal(token, originalLink.token);
    for (const date of ['2024-01-01T00:00:00.000Z', '01/01/2024', '2024-01-01 00:00:00']) {
      await session(initial, date);
      const { generation } = await call('/access/metadata', { token });
      assert.equal(generation.id, initial);
      assert.equal(generation.startDate, '2024-01-01');
    }
    for (const date of ['2024-02-31', '2024-01-01 inválida', '', '2099-01-01T00:00:00.000Z']) {
      await session(initial, date);
      await call('/access/metadata', { token, expected: 404 });
      await call('/access/supervisors', { uid: supervisorA, token, expected: 404 });
    }
    await session(initial, '2024-01-01T00:00:00.000Z');
    await call(`/links/${initial}/exam`, { uid: admin, body: { enabled: true }, expected: 422 });
    assert.equal((await call('/access/metadata', { token })).generation.id, initial);
    await call('/access/supervisors', { token, expected: 401 });
    await call(`/access/supervisor?supervisorId=${ids[1]}`, { uid: supervisorA, token, expected: 403 });
    for (const [index, uid] of [supervisorA, supervisorB].entries()) {
      const queue = await call(`/access/supervisor?supervisorId=${ids[index]}`, { uid, token });
      assert.equal(queue.participants.length, 10);
      assert.equal(queue.participants[0].phone, undefined);
    }
    const roleplay = { supervisorId: ids[0], participantId: sample[0].id, scores: [4, 4, 4, 4], feedback: '' };
    await call('/access/supervisor/result', { uid: supervisorB, token, body: roleplay, expected: 403 });
    await call('/access/supervisor/result', { uid: supervisorA, token, body: { ...roleplay, scores: [4, 4, 4] }, expected: 422 });
    await call('/access/supervisor/result', { uid: supervisorA, token, body: { ...roleplay, scores: [3, 3, 3, 3], feedback: ' ' }, expected: 422 });
    const [first, retry] = await Promise.all([
      call('/access/supervisor/result', { uid: supervisorA, token, body: roleplay }),
      call('/access/supervisor/result', { uid: supervisorA, token, body: roleplay }),
    ]);
    assert.equal(first.certification.id, retry.certification.id);
    await call('/assignments', { uid: trainer, body: { generationId: initial, supervisorId: ids[1], participantIds: [sample[0].id] }, expected: 409 });
    await call(`/results/${sample[0].id}/correct`, { uid: admin, body: {
      generationId: initial, scores: [3, 4, 4, 4], feedback: '=prueba()', reason: 'Ajuste de prueba',
    } });
    await call(certificationLink, { uid: admin, body: { enabled: false } });
    await call('/access/supervisor/result', { uid: supervisorA, token, body: roleplay, expected: 404 });

    const { sheets } = await call('/export', { uid: coordinator, body: { enrollments: [
      { generationId: initial, participantId: sample[0].id }, { generationId: secondary, participantId: sample[1].id },
    ] } });
    assert.equal(sheets.length, 3);
    assert.equal(sheets[0].rows.length, 2);
    assert.equal(sheets[0].rows[1][1], sample[0].dni);
    assert.equal(sheets[0].rows[1].at(-1), "'=prueba()");
    assert.equal(sheets[2].rows.length, 9);
    const bankPath = `/banks/${encodeURIComponent(campaignName)}`;
    const bank = await call(bankPath, { uid: admin });
    const fixtureDraft = {
      questions: [{ id: 'fixture', prompt: 'Pregunta de integración', type: 'single', required: true, options: ['Uno', 'Dos'],
        rows: [], key: [0], points: 20, reinforcement: 'Prueba', reviewGuide: '' }],
      settings: { confirmed: true, passingScore: 16, durationMinutes: null, showScore: true, randomize: false, allowRecovery: true },
    };
    const draft = await call(bankPath, { uid: admin, method: 'PUT', body: { draft: fixtureDraft, revision: bank.revision } });
    await call(`${bankPath}/publish`, { uid: admin, body: { revision: draft.revision } });
    await call('/identity', { uid: admin, body: { generationId: initial, participantId: sample[0].id, uid: executive, reason: 'Cuenta comprobada' } });
    const initialExam = (await call(`/links/${initial}/exam`, { uid: admin, body: { enabled: true } })).token;
    await call(`/declaration/${encodeURIComponent(campaignName)}`, { uid: admin, method: 'PUT', body: { text: 'Constancia ficticia de capacitación.' } });
    const conformity = (await call(`/links/${initial}/conformity`, { uid: admin, body: { enabled: true } })).token;
    assert.notEqual(conformity, initialExam);
    assert.equal((await call(certificationLink, { uid: admin, body: { enabled: true } })).token, token);
    for (const [kind, activeToken] of [['exam', initialExam], ['conformity', conformity], ['certification', token]]) {
      const metadata = await call('/access/metadata', { token: activeToken }) as CoreResponse & { kind: string };
      assert.equal(metadata.generation.id, initial);
      assert.equal(metadata.kind, kind);
    }
    const dni = sample[0].dni;
    await call('/public/exam', { uid: executive, token: conformity, dni, expected: 404 });
    await call('/public/conformity', { uid: executive, token: initialExam, dni, expected: 404 });
    await call('/public/conformity', { uid: executive, token: conformity, dni });
    await call(`/links/${initial}/conformity`, { uid: admin, body: { enabled: false } });
    await call('/access/metadata', { token: conformity, expected: 404 });
    assert.equal((await call(`/links/${initial}/conformity`, { uid: admin, body: { enabled: true } })).token, conformity);
    const attempt = (await call('/public/exam/start', { uid: executive, token: initialExam, dni, body: {} })).attempt;
    await call(`/public/exam/attempts/${attempt.id}/submit`, { uid: executive, token: initialExam, dni, body: { answers: { fixture: [0] } } });
    const access = { uid: executive, token: initialExam, dni };
    const options = async () => (await call('/public/exam/options', access)) as unknown as { id: string; title: string }[];
    await call('/public/exam/options', { ...access, dni: '00000000', expected: 403 });
    const title = fixtureId('Evaluación adicional');
    const extra = await call(bankPath, { uid: trainer, body: { title } }) as CoreResponse & { id: string };
    assert.ok(!(await options()).some(item => item.id === extra.id));
    await call('/public/exam/start?examId=' + extra.id, { ...access, body: {}, expected: 409 });
    const extraPath = bankPath + '?examId=' + extra.id;
    const extraDraft = await call(extraPath, { uid: admin, method: 'PUT', body: { revision: 1, draft: {
      ...fixtureDraft, title, description: 'Material de prueba',
      questions: fixtureDraft.questions.map(item => ({ ...item, link: 'https://example.org/caso' })),
      settings: { ...fixtureDraft.settings, passingScore: 10 },
    } } });
    await call(bankPath + '/publish?examId=' + extra.id, { uid: admin, body: { revision: extraDraft.revision } });
    assert.ok((await options()).some(item => item.id === extra.id && item.title === title));
    const next = await call('/public/exam/start?examId=' + extra.id, { ...access, body: {} }) as CoreResponse & {
      details: { title: string; description: string }; settings: { passingScore: number };
    };
    assert.equal(next.settings.passingScore, 16);
    assert.equal(next.details.title, title);
    assert.equal(next.details.description, 'Material de prueba');
    assert.equal(next.attempt.number, 1);
    assert.notEqual(next.attempt.id, attempt.id);
    assert.equal(next.attempt.questions[0].key, undefined);
    assert.equal((next.attempt.questions[0] as { link?: string }).link, 'https://example.org/caso');
    const submit = '/public/exam/attempts/' + next.attempt.id + '/submit';
    await call(submit, { ...access, body: { answers: { fixture: [1] } } });
    await call(submit, { ...access, body: { answers: { fixture: [0] } } });
    const manual = '/operations/participants/' + sample[0].id + '/evaluation';
    const grade = { generationId: initial, examId: 'practical', score: 16 };
    await call(manual, { uid: substitute, method: 'PUT', body: grade, expected: 403 });
    await call(manual, { uid: admin, method: 'PUT', body: { ...grade, examId: extra.id }, expected: 409 });
    await call(manual, { uid: trainer, method: 'PUT', body: grade });
    const { rows: [enrollment] } = await pg.query<{
      payload: { evaluaciones: Record<string, { score: number }>; evaluacion_nota: number | null };
    }>(
      "SELECT payload FROM tigre_rh.current_documents WHERE collection_name='participants' AND document_id=$1", [sample[0].id]);
    assert.equal(enrollment.payload.evaluaciones.theory1.score, 20);
    assert.equal(enrollment.payload.evaluaciones[extra.id].score, 0);
    assert.equal(enrollment.payload.evaluaciones.practical.score, 16);
    assert.equal(enrollment.payload.evaluacion_nota, null);
    const personPath = '/operations/participants/' + sample[2].id;
    const setGrade = async (examId: string, score: number) => {
      const response = await call(personPath + '/evaluation', {
        uid: trainer, method: 'PUT', body: { generationId: initial, examId, score },
      }) as CoreResponse & { evaluacion_nota: number | null };
      return response.evaluacion_nota;
    };
    assert.equal(await setGrade('theory1', 15), null);
    assert.equal(await setGrade('theory2', 20), null);
    const approve = { training_session_id: initial, resultado_formacion: 'Apto', evaluacion_nota: 17.5 };
    await call(personPath, { uid: admin, method: 'PUT', body: approve, expected: 409 });
    assert.equal(await setGrade('theory1', 16), 18);
    await call(personPath, { uid: admin, method: 'PUT', body: approve });
    assert.equal(await setGrade('practical', 15.99), null);
    await call('/enrollments/' + sample[0].id + '/recovery?examId=' + extra.id,
      { uid: admin, body: { generationId: initial, reason: 'Prueba de recuperación' } });
    assert.equal((await call('/public/exam/start?examId=' + extra.id, { ...access, body: {} })).attempt.number, 2);
    assert.equal((await call('/public/exam/start', { ...access, body: {} })).attempt.id, attempt.id);

    const written = await call(bankPath + '?examId=practical', { uid: admin });
    const practical = await call(bankPath + '?examId=practical', { uid: admin, method: 'PUT', body: {
      revision: written.revision, draft: { ...fixtureDraft, questions: [{
        ...fixtureDraft.questions[0], type: 'text', options: [], key: null, reviewGuide: 'Criterio de prueba',
      }] },
    } });
    await call(bankPath + '/publish?examId=practical', { uid: admin, body: { revision: practical.revision } });
    const writtenAttempt = (await call('/public/exam/start?examId=practical', { ...access, body: {} })).attempt;
    await call('/public/exam/attempts/' + writtenAttempt.id + '/submit', { ...access, body: { answers: { fixture: 'Prueba' } } });
    const practicalScore = async () => (await pg.query<{ score: string }>(
      "SELECT payload#>>'{evaluaciones,practical,score}' AS score FROM tigre_rh.current_documents WHERE collection_name='participants' AND document_id=$1",
      [sample[0].id])).rows[0].score;
    assert.equal(await practicalScore(), '16');
    await call('/attempts/' + writtenAttempt.id + '/review', { uid: trainer, body: { scores: { fixture: 17 }, comment: 'Revisado' } });
    assert.equal(await practicalScore(), '17');

    const edit = { revision: draft.revision, draft: {
      questions: fixtureDraft.questions.map((item) => ({ ...item, key: [1] })),
      settings: { ...fixtureDraft.settings, passingScore: 12 },
    } };
    for (const uid of [coordinator, substitute]) {
      await call(bankPath, { uid, method: 'PUT', body: edit, expected: 403 });
    }
    const updated = await call(bankPath, { uid: trainer, method: 'PUT', body: edit });
    const saved = await call(bankPath, { uid: admin }) as CoreResponse & { draft: typeof fixtureDraft };
    assert.deepEqual(saved.draft.questions[0].key, [1]);
    assert.deepEqual(saved.draft.settings, fixtureDraft.settings);
    const restricted = await call(bankPath, { uid: coordinator }) as typeof saved;
    assert.equal(restricted.draft.questions[0].key, null);
    await call(`${bankPath}/publish`, { uid: trainer, body: { revision: updated.revision }, expected: 403 });
    await call(`${bankPath}/publish`, { uid: admin, body: { revision: updated.revision } });

    let previousToken = initialExam;
    let last = initial;
    let lastEntry = sample[0].id;
    for (const [index, start] of ['2024-02-01', '2024-03-01', '2024-04-01', '2024-05-01'].entries()) {
      last = fixtureId(`reschedule-${index}`);
      lastEntry = fixtureId(`reschedule-entry-${index}`);
      await session(last, start);
      await person(last, lastEntry, ` ${dni}\t`, 'Persona 0');
      await call('/public/exam', { uid: executive, token: previousToken, dni, expected: 403 });
      await call('/identity', { uid: admin, body: { generationId: last, participantId: lastEntry, uid: executive, reason: 'Reprogramación verificada' } });
      previousToken = (await call(`/links/${last}/exam`, { uid: admin, body: { enabled: true } })).token;
      const newExam = await call('/public/exam/start', { uid: executive, token: previousToken, dni, body: {} });
      assert.equal(newExam.attempt.number, 1);
      assert.notEqual(newExam.attempt.id, attempt.id);
    }
    const { history } = await call(`/participants/${lastEntry}/history?generationId=${last}`, { uid: trainer });
    assert.equal(history.length, 5);
    const original = history.find((row) => row.generation.id === initial);
    assert.ok(original);
    assert.equal(original.examAttempts[0].total, 20);
    assert.equal(original.examAttempts[0].questions[0].key, undefined);
    assert.equal(original.certifications.length, 2);
    for (const [index, campaign] of (['Entel Empresas RUC 20', 'Culqi'] as const).entries()) {
      const generationId = fixtureId('forms-' + index);
      const participantId = fixtureId('entry-' + index);
      const baseLink = '/links/' + generationId;
      await save('sessions', generationId, {
        campaña: campaign, formador_id: trainer, formador_nombre: 'Formador de prueba',
        generation_code: generationId, fecha_inicio: '2024-0' + (6 + index) + '-01',
      });
      await person(generationId, participantId, dni, 'Persona 0');
      await call('/identity', { uid: admin, body: { generationId, participantId, uid: executive, reason: 'Prueba de formularios' } });
      const previewPath = baseLink + '/exam/preview?draft=1';
      await call(previewPath, { uid: trainer, expected: 403 });
      const preview = await call(previewPath, { uid: admin }) as CoreResponse & {
        version: null; questions: { prompt: string; options: string[]; points: number }[]; blockers: string[];
      };
      assert.equal(preview.version, null);
      assert.ok(preview.blockers.some(message => message.includes('clave')));
      assert.equal(preview.questions.length, forms.examenes[campaign].preguntas.length);
      for (const [i, question] of preview.questions.entries()) {
        const source = forms.examenes[campaign].preguntas[i];
        assert.equal(question.prompt, source.pregunta);
        assert.deepEqual(question.options, source.opciones);
        assert.equal(question.points, source.puntos);
        assert.ok(!('key' in question) && !('reviewGuide' in question));
      }
      await call(baseLink + '/exam', { uid: admin, body: { enabled: true }, expected: 422 });
      const previewDeclaration = await call(baseLink + '/conformity/preview', { uid: admin }) as CoreResponse & {
        text: string; topics: string[]; commonCount: number; version: number;
      };
      const { comunes, por_campana, declaracion_jurada } = forms.constancias;
      assert.deepEqual(previewDeclaration.topics, [...comunes, ...por_campana[campaign]]);
      assert.equal(previewDeclaration.text, declaracion_jurada);
      assert.equal(previewDeclaration.commonCount, comunes.length);
      const rowsFor = (table: 'cert_exam_attempt' | 'cert_conformity') => pg.query(
        `SELECT * FROM tigre_rh.${table} WHERE generation_id=$1 AND participant_id=$2`, [generationId, participantId]);
      assert.equal((await rowsFor('cert_exam_attempt')).rows.length, 0);
      assert.equal((await rowsFor('cert_conformity')).rows.length, 0);
      const { token } = await call(baseLink + '/conformity', { uid: admin, body: { enabled: true } });
      await call('/public/conformity', { uid: executive, token, dni: '00000000', expected: 403 });
      const form = await call('/public/conformity', { uid: executive, token, dni }) as CoreResponse & { declaration: { topics: string[] } };
      assert.deepEqual(form.declaration.topics, previewDeclaration.topics);
      const answers = previewDeclaration.topics.map((_, i) => i ? 'Completo' : 'Parcial');
      const body = { version: previewDeclaration.version, answers, declaration: 'Observado', observations: 'Prueba local' };
      await call('/public/conformity', { uid: executive, token, dni, body });
      await call('/public/conformity', { uid: executive, token, dni, body: { ...body, observations: 'Reintento' } });
      const saved = await rowsFor('cert_conformity');
      assert.equal(saved.rows.length, 1);
      assert.equal(saved.rows[0].observations, body.observations);
      assert.deepEqual(saved.rows[0].answers, answers);
      const panel = await call('/workspace', { uid: admin });
      assert.equal(panel.participants.find(p => p.id === participantId && p.generationId === generationId)?.conformity?.status, 'Observado');
    }
    // OJT se asigna por campaña y documento, sin ampliar el acceso de los formularios por DNI.
    const foreign = fixtureId('ce');
    const untyped = fixtureId('ce-untyped');
    const ce = '00' + sample[1].dni;
    await save('participants', foreign, {
      training_session_id: initial, dni: ce, tipo_documento: 'CE', nombres: 'Ejecutivo con CE',
    });
    await person(initial, untyped, '01' + sample[2].dni, 'Documento largo');
    const mixed = sample[3];
    await person(fixtureId('forms-0'), fixtureId('another-campaign'), mixed.dni, 'Persona 3');
    const duplicate = sample[4];
    await person(initial, fixtureId('duplicate'), duplicate.dni, 'Persona 4');
    const invalid = fixtureId('no-document');
    await person(initial, invalid, '', 'Sin documento');
    const old = sample[5];
    await person(secondary, fixtureId('latest'), old.dni, 'Persona 5');
    const assignment = { generationId: initial, supervisorId: ids[0], participantIds: [foreign, untyped, mixed.id] };
    await call('/assignments', { uid: coordinator, body: assignment, expected: 403 });
    for (const id of [duplicate.id, invalid, old.id]) {
      await call('/assignments', { uid: trainer, body: { ...assignment, participantIds: [id] }, expected: 409 });
    }
    await call('/assignments', { uid: trainer, body: assignment });
    const queue = await call(`/access/supervisor?supervisorId=${ids[0]}`, { uid: supervisorA, token });
    for (const id of [...assignment.participantIds, sample[1].id]) assert.ok(queue.participants.some(row => row.id === id));
    for (const id of [old.id, duplicate.id]) assert.ok(!queue.participants.some(row => row.id === id));
    await call('/identity', { uid: admin, expected: 422, body: {
      generationId: initial, participantId: foreign, uid: executive, reason: 'No es un DNI',
    } });
    await call('/access/supervisor/result', { uid: supervisorA, token, body: { ...roleplay, participantId: old.id }, expected: 403 });
    await call('/access/supervisor/result', { uid: supervisorA, token, body: { ...roleplay, participantId: foreign } });
    await call('/assignments', { uid: admin, body: { ...assignment, participantIds: [foreign] }, expected: 409 });

    const now = Date.now();
    await call('/replacements', { uid: admin, body: {
      generationId: last, trainerId: substitute, startsAt: new Date(now - 1000).toISOString(),
      endsAt: new Date(now + 2000).toISOString(), reason: 'Cobertura temporal de prueba',
    } });
    assert.ok((await call('/workspace', { uid: substitute })).generations.some(({ id }: { id: string }) => id === last));
    await new Promise((resolve) => setTimeout(resolve, 2100));
    assert.ok(!(await call('/workspace', { uid: substitute })).generations.some(({ id }: { id: string }) => id === last));
    console.log('Certificación: PostgreSQL, endpoints, ámbitos, enlaces, 20 asignaciones, resultado concurrente, historial, exportación y cuatro reprogramaciones verificados.');
  } finally {
    adminAuth.verifyIdToken = originalVerifier;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await closePostgresPool();
  }
}

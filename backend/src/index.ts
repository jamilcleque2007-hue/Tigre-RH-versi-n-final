import 'dotenv/config';
import cors from 'cors';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { authRoutes } from './routes/authRoutes.js';
import { bootstrapRoutes } from './routes/bootstrapRoutes.js';
import { operationRoutes } from './routes/operationRoutes.js';
import { prospectRoutes } from './routes/prospectRoutes.js';
import { publicSurveyRoutes } from './routes/publicSurveyRoutes.js';
import { selectionRoutes } from './routes/selectionRoutes.js';
import { surveyRoutes } from './routes/surveyRoutes.js';
import { trainingRoutes } from './routes/trainingRoutes.js';
import { trainingVariableRoutes } from './routes/trainingVariableRoutes.js';
import { rotationRoutes } from './routes/rotationRoutes.js';
import { commercialRoutes } from './routes/commercialRoutes.js';
import { certificationRoutes } from './routes/certificationRoutes.js';
import { certificationAssessmentRoutes } from './routes/certificationAssessmentRoutes.js';
import { ensureCertificationSchema } from './services/certificationSchema.js';
import { ensureCertificationAssessmentSchema, startCertificationExamTimers } from './services/certificationAssessments.js';
import { userRoutes } from './routes/userRoutes.js';
import { getPostgresPool } from './postgres.js';
import { dataDb, ensureHybridSchema } from './hybridDb.js';
import { requireAuth, type AuthenticatedRequest } from './utils/authMiddleware.js';

const app = express();
const port = Number(process.env.PORT || 8080);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const frontendDistCandidates = [
  path.resolve(__dirname, '../../dist'),
  path.resolve(__dirname, '../public'),
];
const frontendDistPath = frontendDistCandidates.find((candidate) =>
  fs.existsSync(path.join(candidate, 'index.html')),
);

const railwayPublicOrigin = process.env.RAILWAY_PUBLIC_DOMAIN
  ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}`
  : undefined;

const allowedOrigins = new Set(
  [
    process.env.FRONTEND_ORIGIN,
    railwayPublicOrigin,
    'http://localhost:3000',
    'http://localhost:3001',
    'http://localhost:5173',
  ].filter(Boolean),
);

const isLocalDevelopmentOrigin = (origin: string) =>
  /^https?:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin);

app.use(
  cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.has(origin) || isLocalDevelopmentOrigin(origin)) {
        callback(null, true);
        return;
      }

      callback(new Error('Origin not allowed by CORS.'));
    },
  }),
);
app.use(express.json({ limit: '15mb' }));

app.get('/health', async (_req, res) => {
  try {
    await getPostgresPool().query('SELECT 1');
    res.json({
      ok: true,
      frontend: Boolean(frontendDistPath),
      primaryDatabase: 'postgresql',
      firestoreMode: 'disabled-for-runtime-data',
    });
  } catch (error) {
    console.error('PostgreSQL health check failed:', error);
    res.status(503).json({
      ok: false,
      frontend: Boolean(frontendDistPath),
      primaryDatabase: 'postgresql',
    });
  }
});

app.get('/config.js', (_req, res) => {
  const publicConfig = {
    VITE_FIREBASE_API_KEY: process.env.VITE_FIREBASE_API_KEY || '',
    VITE_FIREBASE_AUTH_DOMAIN: process.env.VITE_FIREBASE_AUTH_DOMAIN || '',
    VITE_FIREBASE_PROJECT_ID: process.env.VITE_FIREBASE_PROJECT_ID || '',
    VITE_FIREBASE_STORAGE_BUCKET: process.env.VITE_FIREBASE_STORAGE_BUCKET || '',
    VITE_FIREBASE_MESSAGING_SENDER_ID:
      process.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '',
    VITE_FIREBASE_APP_ID: process.env.VITE_FIREBASE_APP_ID || '',
    VITE_API_BASE_URL: process.env.VITE_API_BASE_URL || '',
  };

  res
    .type('application/javascript')
    .set('Cache-Control', 'no-store')
    .send(`window.__FDR_CONFIG__ = ${JSON.stringify(publicConfig)};`);
});

app.post('/api/client-errors', async (req, res) => {
  const message = typeof req.body?.message === 'string' ? req.body.message.slice(0, 1_000) : '';
  if (!message) {
    res.status(400).json({ message: 'Diagnostico invalido.' });
    return;
  }

  try {
    await dataDb.collection('system_diagnostics').doc(`client-${randomUUID()}`).set({
      kind: 'client_render_error',
      message,
      stack: typeof req.body?.stack === 'string' ? req.body.stack.slice(0, 8_000) : '',
      path: typeof req.body?.path === 'string' ? req.body.path.slice(0, 500) : '',
      created_at: new Date().toISOString(),
    });
    res.status(204).end();
  } catch (error) {
    console.error('Client diagnostic persistence failed:', error);
    res.status(204).end();
  }
});

app.use('/api/auth', authRoutes);
app.use('/api/bootstrap', bootstrapRoutes);
app.use(['/api/certification', '/certificacion'], (_req, res, next) => {
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  next();
});
app.use('/api', (req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || req.path.startsWith('/public-surveys/')) return next();
  const path = req.path;
  const moduleId = path.startsWith('/trainings/') || path === '/trainings' ? 'formacion:capacitaciones'
    : path.startsWith('/operations/attendance/') || path.startsWith('/operations/participants/') ? 'formacion:asistencia'
    : path.startsWith('/operations/confirmations/') ? 'formacion:altas'
    : path.startsWith('/operations/reopens/') ? 'formacion:reaperturas'
    : path.startsWith('/surveys') ? 'formacion:encuestas'
    : path.startsWith('/prospects') ? 'formacion:prospectos'
    : path.startsWith('/formacion/variables') ? 'formacion:variables'
    : path.startsWith('/formacion/rotacion') ? 'formacion:rotacion'
    : path.startsWith('/comercial') ? 'comercial:dashboard'
    : path.startsWith('/users') ? 'administrador:usuarios'
    : path.includes('/selection/requisitions/') && path.endsWith('/assign-training') ? 'seleccion:asignacion'
    : path.startsWith('/selection/applicants/') || path.includes('/applicants') ? 'seleccion:postulantes'
    : path.startsWith('/selection/requisitions') ? 'seleccion:convocatorias'
    : null;
  if (!moduleId) return next();
  requireAuth(req as AuthenticatedRequest, res, () => {
    const user = (req as AuthenticatedRequest).user!;
    const context = req.get('X-Module-Context') || '';
    const sharedSelectionModules = ['postulantes', 'seguimientos', 'agenda', 'evaluaciones', 'aptos', 'base', 'asignacion', 'historial', 'convocatorias']
      .map((view) => `seleccion:${view}`);
    const contextualModule = path.startsWith('/selection/') && sharedSelectionModules.includes(context) &&
      (user.rol === 'Administrador' || user.module_access.includes(context)) ? context : moduleId;
    if (user.module_view_only.includes(contextualModule)) {
      res.status(403).json({ message: 'Este apartado es de solo vista.' });
      return;
    }
    next();
  });
});
app.use('/api/operations', operationRoutes);
app.use('/api/prospects', prospectRoutes);
app.use('/api/certification', certificationRoutes, certificationAssessmentRoutes);
app.use('/api/public-surveys', publicSurveyRoutes);
app.use('/api/selection', selectionRoutes);
app.use('/api/surveys', surveyRoutes);
app.use('/api/trainings', trainingRoutes);
app.use('/api/formacion/variables', trainingVariableRoutes);
app.use('/api/formacion/rotacion', rotationRoutes);
app.use('/api/comercial', commercialRoutes);
app.use('/api/users', userRoutes);

app.use((
  error: unknown,
  _req: express.Request,
  res: express.Response,
  _next: express.NextFunction,
) => {
  console.error('Unhandled backend error:', error);
  const message = error instanceof Error ? error.message : 'Error interno del servidor.';
  const isPayloadTooLarge = 'type' in Object(error) && Object(error).type === 'entity.too.large';
  res.status(isPayloadTooLarge ? 413 : 500).json({
    message: isPayloadTooLarge
      ? 'El archivo es demasiado grande. Usa un CV de máximo 10 MB.'
      : message,
  });
});

if (frontendDistPath) {
  app.use(express.static(frontendDistPath, {
    setHeaders(res, filePath) {
      if (filePath.endsWith('index.html')) res.setHeader('Cache-Control', 'no-store, max-age=0');
    },
  }));
  app.get('*', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.sendFile(path.join(frontendDistPath, 'index.html'));
  });
}

const start = async () => {
  await ensureHybridSchema();
  await ensureCertificationSchema();
  await ensureCertificationAssessmentSchema();
  startCertificationExamTimers();
  app.listen(port, '0.0.0.0', () => {
    console.log(`FDR backend listening on port ${port}`);
    console.log(
      frontendDistPath
        ? `Serving frontend from ${frontendDistPath}`
        : `Frontend build not found. Checked: ${frontendDistCandidates.join(', ')}`,
    );
  });
};

void start().catch((error) => {
  console.error('Backend startup failed:', error);
  process.exitCode = 1;
});

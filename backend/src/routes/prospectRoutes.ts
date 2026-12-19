import { Router, type Response } from 'express';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { dataDb as adminDb } from '../hybridDb.js';
import { normalizeProspectDate } from '../services/prospectDate.js';
import {
  type AuthenticatedRequest,
  requireAuth,
  requireRole,
  requireRoleOrModule,
} from '../utils/authMiddleware.js';

const router = Router();
const COLLECTION = 'prospects';
const ALLOWED_ROLES = ['Administrador', 'Formador'];
const VIEW_ROLES = ['Administrador', 'Formador', 'Coordinador', 'Analista'];

export const prospectSchema = z.object({
  campana: z.string().trim().min(1),
  fecha_registro: z.string().transform(normalizeProspectDate).refine(Boolean, 'Fecha de registro inválida. Usa DD/MM/AAAA o una fecha de Excel.'),
  formador_id: z.string().trim().min(1),
  formador_nombre: z.string().trim().min(1),
  training_session_id: z.string().trim().default(''),
  training_session_code: z.string().trim().default(''),
  ejecutivo_nombre: z.string().trim().min(1),
  ejecutivo_dni: z.string().trim().min(1),
  ejecutivo_inconcert: z.string().trim().default(''),
  prospecto_nombre: z.string().trim().min(1),
  ruc: z.string().trim().default(''),
  dni: z.string().trim().default(''),
  telefono: z.string().trim().min(1),
  correo: z.string().trim().default(''),
  producto_interes: z.string().trim().min(1),
  lineas_adicionales: z.string().trim().default(''),
  cantidad_productos: z.coerce.number().int().min(1),
  estado: z.enum(['Nuevo', 'Contactado', 'En seguimiento', 'Interesado', 'Venta / Alta', 'No interesado']),
  observaciones: z.string().trim().default(''),
});

const importRowsSchema = z.array(z.object({}).passthrough()).min(1).max(500);
const normalizeKey = (value: unknown) => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
export const prospectKey = (row: Record<string, unknown>) => [
  normalizeKey(row.campana), normalizeKey(row.ejecutivo_dni),
  normalizeKey(row.ruc || row.dni || `${row.telefono}|${row.prospecto_nombre}`),
  normalizeProspectDate(String(row.fecha_registro ?? '')),
].join(':');
const keyId = (key: string) => createHash('sha256').update(key).digest('hex');
const validateImportRows = (rows: Array<Record<string, unknown>>, user: NonNullable<AuthenticatedRequest['user']>) => rows.map((row, index) => {
  if (row.fecha_registro == null || String(row.fecha_registro).trim() === '') {
    return { row: index + 2, error: 'Falta la fecha. Si el Excel contiene fechas, recarga TigreRH y selecciona el archivo otra vez.' };
  }
  const parsed = prospectSchema.safeParse(user.rol === 'Formador'
    ? { ...row, formador_id: user.uid, formador_nombre: user.nombre }
    : row);
  return parsed.success
    ? { row: index + 2, data: parsed.data, key: prospectKey(parsed.data) }
    : { row: index + 2, error: parsed.error.issues[0]?.message || 'Datos invalidos.' };
});

const sendError = (res: Response, error: unknown) => {
  console.error('Prospect request failed:', error);
  res.status(500).json({ message: 'No se pudo procesar el prospecto.' });
};

router.get('/', requireAuth, requireRoleOrModule(VIEW_ROLES, 'formacion:prospectos'), async (_req, res) => {
  try {
    const snapshot = await adminDb.collection(COLLECTION).get();
    const prospects = snapshot.docs
      .map((document) => {
        const data = document.data();
        return { ...data, id: document.id, fecha_registro: normalizeProspectDate(String(data.fecha_registro ?? '')) };
      })
      .sort((a, b) => String(b.fecha_registro || '').localeCompare(String(a.fecha_registro || '')));
    res.json({ prospects });
  } catch (error) {
    sendError(res, error);
  }
});

router.post('/import/preview', requireAuth, requireRole(ALLOWED_ROLES), async (req: AuthenticatedRequest, res) => {
  const rows = importRowsSchema.safeParse(req.body?.rows);
  if (!rows.success) { res.status(400).json({ message: 'El archivo debe contener entre 1 y 500 filas.' }); return; }
  try {
    const validated = validateImportRows(rows.data as Array<Record<string, unknown>>, req.user!);
    const existing: Array<Record<string, any> & { id: string }> = (await adminDb.collection(COLLECTION).get()).docs.map((doc) => ({ id: doc.id, ...doc.data() }));
    const existingByKey = new Map(existing.map((item) => [prospectKey(item), item]));
    const seen = new Set<string>();
    const preview = validated.map((item) => {
      if ('error' in item) return { row: item.row, status: 'error', message: item.error };
      const current = existingByKey.get(item.key);
      if (seen.has(item.key)) return { row: item.row, status: 'duplicate', message: 'Registro repetido dentro del archivo.' };
      seen.add(item.key);
      if (current && !(item.data.estado === 'Venta / Alta' && current.estado !== 'Venta / Alta')) {
        const date = item.data.fecha_registro.split('-').reverse().join('/');
        return { row: item.row, status: 'duplicate', message: `Ya registrado el ${date} en ${item.data.campana}.` };
      }
      return { row: item.row, status: current ? 'update' : 'valid', message: current ? 'Se actualizará a Venta / Alta.' : '' };
    });
    res.json({ rows: preview, counts: {
      valid: preview.filter((item) => item.status === 'valid').length,
      update: preview.filter((item) => item.status === 'update').length,
      duplicate: preview.filter((item) => item.status === 'duplicate').length,
      error: preview.filter((item) => item.status === 'error').length,
    } });
  } catch (error) { sendError(res, error); }
});

router.post('/import/confirm', requireAuth, requireRole(ALLOWED_ROLES), async (req: AuthenticatedRequest, res) => {
  const rows = importRowsSchema.safeParse(req.body?.rows);
  if (!rows.success) { res.status(400).json({ message: 'El archivo debe contener entre 1 y 500 filas.' }); return; }
  const validated = validateImportRows(rows.data as Array<Record<string, unknown>>, req.user!);
  const invalid = validated.filter((item) => 'error' in item);
  if (invalid.length) { res.status(400).json({ message: 'Corrige los errores del archivo antes de confirmar.', invalid: invalid.map(({ row, error }) => ({ row, error })) }); return; }
  try {
    const normalized = validated.filter((item): item is typeof item & { data: z.infer<typeof prospectSchema>; key: string } => 'data' in item);
    const uniqueRows = [...new Map(normalized.map((item) => [item.key, item])).values()];
    const existing: Array<Record<string, any> & { id: string }> = (await adminDb.collection(COLLECTION).get()).docs.map((doc) => ({ id: doc.id, ...doc.data() }));
    const existingByKey = new Map(existing.map((item) => [prospectKey(item), item]));
    const now = new Date().toISOString();
    const counts = await adminDb.runTransaction(async (transaction) => {
      const refs = uniqueRows.map((item) => adminDb.collection(COLLECTION).doc(existingByKey.get(item.key)?.id || `imp-${keyId(item.key)}`));
      const snapshots = await transaction.getAll(refs);
      const writes: Array<{ ref: typeof refs[number]; data: Record<string, unknown> }> = [];
      let inserted = 0; let updated = 0; let skipped = 0;
      uniqueRows.forEach((item, index) => {
        const snapshot = snapshots[index];
        const current = snapshot.exists ? snapshot.data() : undefined;
        if (current && prospectKey(current) !== item.key) {
          throw Object.assign(new Error('Un prospecto cambió desde la revisión. Vuelve a seleccionar el Excel.'), { status: 409 });
        }
        if (current && !(item.data.estado === 'Venta / Alta' && current.estado !== 'Venta / Alta')) { skipped++; return; }
        const ref = refs[index];
        writes.push({ ref, data: {
          ...item.data,
          creado_por: current?.creado_por || req.user!.uid,
          creado_por_rol: current?.creado_por_rol || req.user!.rol,
          created_at: current?.created_at || now,
          updated_at: now,
        } });
        if (current) updated++; else inserted++;
      });
      transaction.setAll(writes);
      return { inserted, updated, skipped };
    });
    res.json({ ...counts, invalid: 0, duplicatesInFile: normalized.length - uniqueRows.length });
  } catch (error) {
    if (error instanceof Error && 'status' in error && error.status === 409) {
      res.status(409).json({ message: error.message });
      return;
    }
    sendError(res, error);
  }
});

router.post('/', requireAuth, requireRole(ALLOWED_ROLES), async (req: AuthenticatedRequest, res) => {
  const parsed = prospectSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ message: parsed.error.issues[0]?.message || 'Datos del prospecto invalidos.' });
    return;
  }

  try {
    const now = new Date().toISOString();
    const data = {
      ...parsed.data,
      ...(req.user!.rol === 'Formador' && {
        formador_id: req.user!.uid,
        formador_nombre: req.user!.nombre,
      }),
      creado_por: req.user!.uid,
      creado_por_rol: req.user!.rol,
      created_at: now,
      updated_at: now,
    };
    const ref = adminDb.collection(COLLECTION).doc();
    await ref.set(data);
    res.status(201).json({ prospect: { id: ref.id, ...data } });
  } catch (error) {
    sendError(res, error);
  }
});

router.put('/:id', requireAuth, requireRole(ALLOWED_ROLES), async (req: AuthenticatedRequest, res) => {
  const parsed = prospectSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ message: parsed.error.issues[0]?.message || 'Datos del prospecto invalidos.' });
    return;
  }

  try {
    const ref = adminDb.collection(COLLECTION).doc(req.params.id);
    const current = await ref.get();
    if (!current.exists) {
      res.status(404).json({ message: 'Prospecto no encontrado.' });
      return;
    }
    const data = {
      ...parsed.data,
      ...(req.user!.rol === 'Formador' && {
        formador_id: req.user!.uid,
        formador_nombre: req.user!.nombre,
      }),
      updated_at: new Date().toISOString(),
    };
    await ref.set(data, { merge: true });
    res.json({ prospect: { id: ref.id, ...current.data(), ...data } });
  } catch (error) {
    sendError(res, error);
  }
});

router.delete('/:id', requireAuth, requireRole(['Administrador']), async (req, res) => {
  try {
    const ref = adminDb.collection(COLLECTION).doc(req.params.id);
    const current = await ref.get();
    if (!current.exists) {
      res.status(404).json({ message: 'Prospecto no encontrado.' });
      return;
    }
    await ref.delete();
    res.status(204).send();
  } catch (error) {
    sendError(res, error);
  }
});

export { router as prospectRoutes };

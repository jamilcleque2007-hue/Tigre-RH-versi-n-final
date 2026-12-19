import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getApps, initializeApp } from 'firebase-admin/app';
import { dataDb } from '../hybridDb.js';

if (!getApps().length) initializeApp({ projectId: 'prospect-import-test' });
const { prospectKey, prospectRoutes, prospectSchema } = await import('./prospectRoutes.js');

const valid = {
  campana: 'Culqi', fecha_registro: '2026-12-05', formador_id: 'f1', formador_nombre: 'Formador',
  ejecutivo_nombre: 'Ejecutivo', ejecutivo_dni: '00123456', prospecto_nombre: 'Cliente',
  telefono: '999111222', producto_interes: 'Tarjeta', cantidad_productos: '1', estado: 'Nuevo',
};

test('validates imports with the individual prospect rules and numeric DNI remains text', () => {
  const parsed = prospectSchema.safeParse(valid);
  assert.equal(parsed.success, true);
  if (parsed.success) assert.equal(parsed.data.ejecutivo_dni, '00123456');
  assert.equal(prospectSchema.safeParse({ ...valid, estado: 'Pendiente' }).success, false);
  assert.equal(prospectSchema.safeParse({ ...valid, cantidad_productos: 0 }).success, false);
  for (const date of ['17/12/2026', '12/17/26', '2026/12/17 00:00:00', '2026-12-17T00:00:00.000Z']) {
    assert.equal(prospectSchema.parse({ ...valid, fecha_registro: date }).fecha_registro, '2026-12-17');
  }
  assert.equal(prospectSchema.safeParse({ ...valid, fecha_registro: '31/02/2026' }).success, false);
});

test('duplicate key is scoped by campaign, executive and registration date', () => {
  const row = { ...valid, ruc: '20123456789' };
  assert.equal(prospectKey(row), prospectKey({ ...row, campana: ' CULQI ', ejecutivo_dni: '0012-3456', ruc: '20 123 456 789' }));
  assert.notEqual(prospectKey(row), prospectKey({ ...row, campana: 'Entel' }));
  assert.notEqual(prospectKey(row), prospectKey({ ...row, ejecutivo_dni: '00999999' }));
  assert.equal(prospectKey(row), prospectKey({ ...row, fecha_registro: '12/05/26' }));
  assert.notEqual(prospectKey(row), prospectKey({ ...row, fecha_registro: '2026-12-06' }));
});

test('confirm writes new prospects and skips a repeated import', async (t) => {
  const saved = new Map<string, Record<string, unknown>>();
  t.mock.method(dataDb, 'collection', () => ({
    get: async () => ({ docs: Array.from(saved, ([id, data]) => ({ id, data: () => data })) }),
    doc: (id: string) => ({ id }),
  }));
  t.mock.method(dataDb, 'runTransaction', async (callback: Function) => callback({
    getAll: async (refs: { id: string }[]) => refs.map(({ id }) => ({
      exists: saved.has(id),
      data: () => saved.get(id) ?? {},
    })),
    setAll: (writes: { ref: { id: string }; data: Record<string, unknown> }[]) => {
      for (const { ref, data } of writes) saved.set(ref.id, data);
    },
  }));
  const route = prospectRoutes.stack.find((layer) => layer.route?.path === '/import/confirm');
  const handler = route?.route?.stack.at(-1)?.handle;
  assert.ok(handler);
  const confirm = async (
    row = { ...valid, fecha_registro: '12/17/26', estado: 'En seguimiento' },
    user = { uid: 'admin', rol: 'Administrador', nombre: 'Administrador de prueba' },
  ) => {
    let summary: unknown;
    const request = {
      body: { rows: [row] },
      user,
    } as unknown as Parameters<typeof handler>[0];
    const response = { json: (value: unknown) => { summary = value; } } as Parameters<typeof handler>[1];
    await handler(request, response, (error) => { if (error) throw error; });
    return summary;
  };
  assert.deepEqual(await confirm(), { inserted: 1, updated: 0, skipped: 0, invalid: 0, duplicatesInFile: 0 });
  assert.equal([...saved.values()][0].fecha_registro, '2026-12-17');
  assert.deepEqual(await confirm(), { inserted: 0, updated: 0, skipped: 1, invalid: 0, duplicatesInFile: 0 });
  assert.equal(saved.size, 1);
  const nextDay = { ...valid, fecha_registro: '18/12/2026', estado: 'En seguimiento' };
  assert.deepEqual(await confirm(nextDay), { inserted: 1, updated: 0, skipped: 0, invalid: 0, duplicatesInFile: 0 });
  assert.deepEqual(await confirm({ ...nextDay, estado: 'Venta / Alta' }),
    { inserted: 0, updated: 1, skipped: 0, invalid: 0, duplicatesInFile: 0 });
  assert.deepEqual([...saved.values()].map((row) => [row.fecha_registro, row.estado]), [
    ['2026-12-17', 'En seguimiento'], ['2026-12-18', 'Venta / Alta'],
  ]);
  const newRow = { ...valid, ejecutivo_dni: '01234567', formador_id: '', formador_nombre: '' };
  assert.deepEqual(await confirm(newRow, { uid: 'trainer', rol: 'Formador', nombre: 'Formador de prueba' }),
    { inserted: 1, updated: 0, skipped: 0, invalid: 0, duplicatesInFile: 0 });
  assert.equal([...saved.values()][2].formador_id, 'trainer');
});

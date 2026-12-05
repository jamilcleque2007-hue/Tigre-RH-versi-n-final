import assert from 'node:assert/strict';
import { test } from 'node:test';
import { prospectKey, prospectSchema } from './prospectRoutes.js';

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
});

test('duplicate key is stable across spacing and case and scoped by campaign and executive', () => {
  const row = { ...valid, ruc: '20123456789' };
  assert.equal(prospectKey(row), prospectKey({ ...row, campana: ' CULQI ', ejecutivo_dni: '0012-3456', ruc: '20 123 456 789' }));
  assert.notEqual(prospectKey(row), prospectKey({ ...row, campana: 'Entel' }));
  assert.notEqual(prospectKey(row), prospectKey({ ...row, ejecutivo_dni: '00999999' }));
});

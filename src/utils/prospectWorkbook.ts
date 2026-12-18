import * as XLSX from 'xlsx';
import type { User } from '../types';

export const prospectImportColumns = [
  'campana', 'fecha_registro', 'formador_id', 'formador_nombre', 'training_session_id', 'training_session_code',
  'ejecutivo_nombre', 'ejecutivo_dni', 'ejecutivo_inconcert', 'prospecto_nombre', 'ruc', 'dni', 'telefono', 'correo',
  'producto_interes', 'lineas_adicionales', 'cantidad_productos', 'estado', 'observaciones',
] as const;

const headerKey = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9]/g, '');
const dateHeaders = ['fecha_registro', 'fecha de registro', 'fecha_venta', 'fecha de venta', 'fecha del prospecto', 'fecha'];

export const parseProspectWorkbook = (content: ArrayBuffer, trainers: Pick<User, 'id' | 'nombre' | 'usuario'>[]) => {
  const workbook = XLSX.read(content, { type: 'array' });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet) throw new Error('El Excel no contiene una hoja de datos.');
  const rows = XLSX.utils.sheet_to_json<Record<string, string>>(sheet, { defval: '', raw: false });
  if (!rows.length) throw new Error('La hoja no contiene registros.');
  const headers = new Map(Object.keys(rows[0]).map((header) => [headerKey(header), header]));
  if (!dateHeaders.some((header) => headers.has(headerKey(header)))) {
    throw new Error('Falta la columna de fecha. Usa «Fecha de venta» o «Fecha de registro» como encabezado.');
  }
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' });
  const dateOffset = workbook.Workbook?.WBProps?.date1904 ? 1462 : 0;

  return rows.map((row, index) => {
    const headerFor = (...keys: string[]) => keys.map((key) => headers.get(headerKey(key)))
      .find((header) => header !== undefined && row[header].trim() !== '');
    const read = (...keys: string[]) => {
      const header = headerFor(...keys);
      return header === undefined ? '' : row[header].trim();
    };
    const data = Object.fromEntries(prospectImportColumns.map((column) => [column, read(column)]));
    const dateHeader = headerFor(...dateHeaders);
    if (dateHeader !== undefined) {
      const rawDate = rawRows[index][dateHeader];
      const dateText = row[dateHeader].trim();
      if (typeof rawDate === 'number' || /^\d{5}(?:\.\d+)?$/.test(dateText)) {
        data.fecha_registro = XLSX.utils.format_cell({ t: 'n', v: Number(rawDate) + dateOffset, z: 'yyyy-mm-dd' });
      } else {
        data.fecha_registro = dateText;
      }
    }
    data.training_session_code = read('training_session_code', 'codigo_capacitación', 'código de capacitación', 'código de generación');
    if (!data.formador_id) {
      const document = read('formador_dni');
      const name = headerKey(data.formador_nombre);
      const matchingDocument = document && trainers.find((trainer) => trainer.id === document || trainer.usuario === document);
      const matchingNames = trainers.filter((trainer) => name && headerKey(trainer.nombre) === name);
      data.formador_id = (matchingDocument || (matchingNames.length === 1 ? matchingNames[0] : undefined))?.id || document;
    }
    return data;
  });
};

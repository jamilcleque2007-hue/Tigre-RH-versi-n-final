import { auth } from '../../lib/firebase';
import { getRuntimeEnv } from '../../lib/runtimeConfig';

const api = getRuntimeEnv('VITE_API_BASE_URL') || (import.meta.env.PROD ? '' : 'http://localhost:8080');

export const certificationAccessRequest = async <T>(path: string, options: {
  token: string;
  dni?: string;
  method?: 'GET' | 'POST' | 'PUT';
  body?: unknown;
}): Promise<T> => {
  const { token, dni, method = 'GET', body } = options;
  const idToken = path === '/access/metadata' ? undefined : await auth?.currentUser?.getIdToken();
  const response = await fetch(`${api}/api/certification${path}`, {
    method,
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    headers: {
      'X-Certification-Token': token,
      ...(dni ? { 'X-Certification-DNI': dni } : {}),
      ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.message || 'No se pudo abrir la solicitud de certificación.');
  return data as T;
};

export interface AccessGeneration {
  id: string;
  campaign: string;
  code: string;
  startDate: string;
  endDate: string;
  trainerName: string;
}

export interface AccessParticipant {
  id: string;
  name: string;
  dni: string;
  city?: string;
  phone?: string;
  profile?: string;
  coordinator?: string;
}

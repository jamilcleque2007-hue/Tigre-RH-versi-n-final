import { auth } from '../../lib/firebase';
import { getRuntimeEnv } from '../../lib/runtimeConfig';
import * as XLSX from 'xlsx';

const root = `${getRuntimeEnv('VITE_API_BASE_URL') || (import.meta.env.PROD ? '' : 'http://localhost:8080')}/api/certification`;

async function request(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') {
  const token = await auth?.currentUser?.getIdToken();
  if (!token) throw new Error('Tu sesión ha vencido. Vuelve a ingresar.');
  const response = await fetch(root + path, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(typeof error.message === 'string' ? error.message : 'No se pudo completar la operación.');
  }
  return response;
}

export async function certificationApi<T = void>(path: string, body?: unknown, method?: string): Promise<T> {
  const response = await request(path, body, method);
  return response.status === 204 ? undefined as T : response.json();
}

export async function exportCertification(people: Participant[]) {
  const enrollments = people.map(({ id, generationId }) => ({ participantId: id, generationId }));
  const { sheets } = await certificationApi<{ sheets: { name: string; rows: (string | number | null)[][] }[] }>('/export', { enrollments });
  const workbook = XLSX.utils.book_new();
  for (const sheet of sheets) {
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(sheet.rows), sheet.name);
  }
  XLSX.writeFile(workbook, 'Centro_de_Certificacion.xlsx');
}

export type CertificationKind = 'exam' | 'conformity' | 'certification';
export type CertificationResult = 'Certificado' | 'Requiere refuerzo' | 'No certificado';

export interface PersonOption { id: string; name: string }
export interface Supervisor extends PersonOption { campaigns: string[]; verified: boolean }
export interface Replacement {
  trainerId: string; trainerName: string; startsAt: string; endsAt: string; reason: string;
}
export interface Generation {
  surveyStatus?: string[];
  id: string; campaign: string; code: string; startDate: string; endDate: string;
  trainerIds: string[]; trainerName: string; activeReplacement?: Replacement;
}
export interface Link {
  generationId: string; kind: CertificationKind; enabled: boolean; token?: string;
}
export interface ExamSummary {
  score?: number | null; maximum?: number; status?: string; completedAt?: string;
}
export interface ConformitySummary {
  coverage?: number | null; status?: string; completedAt?: string;
  observations?: string; complete?: number; total?: number;
}
export interface CertificationSummary {
  score: number; status: CertificationResult; percent: number; scores: number[]; feedback: string;
  completedAt: string; supervisorId?: string; supervisorName?: string;
}
export interface Participant {
  id: string; generationId: string; dni: string; name: string; city: string; phone: string; profile: string;
  coordinator: string; current: boolean; isPeruvianDni?: boolean; review?: boolean; identityVerified?: boolean; supervisorId?: string;
  exam?: ExamSummary | null; conformity?: ConformitySummary | null; certification?: CertificationSummary | null;
}
export interface CertificationFilters {
  campaigns: string[]; trainerIds: string[]; generationId?: string; supervisorId?: string; status?: string;
  query?: string; trainingFrom?: string; trainingTo?: string; certificationFrom?: string; certificationTo?: string;
}
export interface Permissions {
  manageLinks: boolean; manageReplacements: boolean; manageIdentities: boolean; assign: boolean;
  editExams: boolean; export: boolean; manageCoordinatorScopes?: boolean;
}
export interface Workspace {
  permissions: Permissions; campaigns: string[]; generations: Generation[]; participants: Participant[];
  supervisors: Supervisor[]; links: Link[]; trainers: PersonOption[]; replacements: (Replacement & { generationId: string })[];
  accounts?: (PersonOption & { role: string })[]; coordinatorScopes?: { uid: string; generationId: string }[];
  criteria: { item: string; description: string }[];
}

export const certificationCampaigns = ['Entel Empresas RUC 10', 'Entel Empresas RUC 20', 'Culqi'] as const;
export type CertificationCampaign = typeof certificationCampaigns[number];
export const certificationKinds = ['exam', 'conformity', 'certification'] as const;
export type CertificationKind = typeof certificationKinds[number];
export const certificationTokenPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type CertificationGeneration = {
  id: string;
  campaign: CertificationCampaign;
  code: string;
  startDate: string;
  endDate: string;
  trainerIds: string[];
  trainerName: string;
  coordinatorIds: string[];
  activeReplacement?: CertificationReplacement;
};

export type CertificationReplacement = {
  generationId: string;
  trainerId: string;
  trainerName: string;
  startsAt: string;
  endsAt: string;
  reason: string;
};

export type CertificationParticipant = {
  id: string;
  generationId: string;
  dni: string;
  name: string;
  city: string;
  phone: string;
  profile: string;
  coordinator: string;
  coordinatorIds: string[];
  sourcePersonId: string;
  current: boolean;
  rolePlayBlock: string | null;
  review?: boolean;
  isPeruvianDni?: boolean;
};

export const normalizeCertificationDni = (value: unknown) => {
  const document = String(value ?? '').trim();
  return /^\d{1,8}$/.test(document) ? document.padStart(8, '0') : null;
};

export const limaCertificationDate = (date: Date = new Date()) =>
  date.toLocaleDateString('sv-SE', { timeZone: 'America/Lima' });

export const certificationKey = (value: unknown) => String(value ?? '').normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '').trim().toLowerCase().replace(/\s+/g, ' ');

export const resolveCertificationCampaign = (value: unknown): CertificationCampaign | null => {
  const label = certificationKey(value);
  if (['entel empresas', 'entel empresas ruc 10', 'entel ruc 10'].includes(label)) return certificationCampaigns[0];
  if (['entel empresas ruc 20', 'entel ruc 20'].includes(label)) return certificationCampaigns[1];
  return label === 'culqi' ? certificationCampaigns[2] : null;
};

export type CertificationCandidate = {
  id: string;
  generationId: string;
  dni: string;
  name: string;
  sourcePersonId: string;
  startDate: string;
  cancelled?: boolean;
};

export const latestCertificationEnrollment = (candidates: CertificationCandidate[], currentDate: string) => {
  const eligible = candidates.filter(({ startDate, cancelled }) => !cancelled &&
    /^\d{4}-\d{2}-\d{2}$/.test(startDate) && startDate <= currentDate);
  if (!eligible.length) return { current: null, review: false };
  const identities = new Set(eligible.map((item) => item.sourcePersonId).filter(Boolean));
  const names = new Set(eligible.map((item) => certificationKey(item.name)).filter(Boolean));
  if (identities.size > 1 || (names.size > 1 && eligible.some((item) => !item.sourcePersonId)) ||
    (names.size > 1 && identities.size !== 1)) return { current: null, review: true };
  const latestDate = eligible.reduce((max, item) => item.startDate > max ? item.startDate : max, '');
  const mostRecent = eligible.filter((item) => item.startDate === latestDate);
  return mostRecent.length === 1
    ? { current: mostRecent[0], review: false }
    : { current: null, review: true };
};

export type CertificationResult = {
  id: string;
  participantId: string;
  generationId: string;
  supervisorId: string;
  supervisorName: string;
  scores: number[];
  score: number;
  maxScore: number;
  percent: number;
  status: 'Certificado' | 'Requiere refuerzo' | 'No certificado';
  feedback: string;
  completedAt: string;
  certificationDate: string;
  revision: number;
  reason?: string;
};

export const certificationScore = (scores: number[], feedback: string) => {
  if (scores.length !== 4 || scores.some((score) => !Number.isInteger(score) || score < 1 || score > 5)) return null;
  const score = scores.reduce((sum, item) => sum + item, 0);
  const comment = feedback.trim();
  if (score < 16) {
    const characters = comment.toLowerCase().match(/[\p{L}\p{N}]/gu) ?? [];
    if (characters.length < 5 || new Set(characters).size < 2) return null;
  }
  const status: CertificationResult['status'] = score >= 16 ? 'Certificado' : score >= 12 ? 'Requiere refuerzo' : 'No certificado';
  return { score, maxScore: 20, percent: score * 5, status, feedback: comment };
};

export const certificationRubric = [
  { item: 'Comunicación y presentación', description: 'Se presenta de forma profesional, comunica con claridad y seguridad, mantiene escucha activa y conduce la conversación de manera ordenada.' },
  { item: 'Sondeo e identificación de necesidades', description: 'Formula preguntas pertinentes, identifica la necesidad real del cliente, confirma información relevante y evita asumir respuestas.' },
  { item: 'Argumentación, manejo de objeciones y cierre', description: 'Relaciona la necesidad con una propuesta de valor, responde objeciones de forma adecuada y busca un cierre o siguiente paso concreto.' },
  { item: 'Dominio y claridad del producto', description: 'Explica características, beneficios y condiciones con precisión, sin contradicciones ni información inventada.' },
] as const;

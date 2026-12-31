import { dailyAttendance } from './utils/attendanceShifts';
/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef, useCallback, Suspense } from 'react';
import {
  User,
  UserArea,
  Campaign,
  TrainingSession,
  Participant,
  AttendanceRecord,
  OperationConfirmation,
  AttendanceReopenRequest,
  AuditLog,
  AttendanceStatus,
  TrainingSurvey,
  SurveyResponse,
  SurveyStatus,
  OjtModule,
} from './types';

// Icons
import {
  LayoutDashboard,
  BookOpen,
  CalendarCheck,
  Award,
  Clock,
  Users,
  FileSpreadsheet,
  FileText,
  Settings,
  LogOut,
  ChevronRight,
  ShieldCheck,
  AlertTriangle,
  HelpCircle,
  Clock3,
  ClipboardCheck,
  BriefcaseBusiness,
  UserCheck,
  Calculator,
  Handshake
} from 'lucide-react';

// Subcomponents
import BrandLogo from './components/BrandLogo';
import Dashboard from './components/Dashboard';
import Capacitaciones from './components/Capacitaciones';
import AttendanceControl from './components/AttendanceControl';
import AltaConfirmation from './components/AltaConfirmation';
import Reaperturas from './components/Reaperturas';
import Usuarios from './components/Usuarios';
import Reportes from './components/Reportes';
import Auditoria from './components/Auditoria';
import Encuestas from './components/Encuestas';
import PublicSurveyForm from './components/PublicSurveyForm';
import Seleccion, { type SelectionViewMode } from './components/Seleccion';
import TrainingVariables from './components/TrainingVariables';
import Prospectos from './components/Prospectos';
import Rotacion from './components/Rotacion';
import GestionComercial from './components/GestionComercial';

import { getPeruNow, formatPeruDate, isAttendanceWindowOpen } from './utils/time';
import { permissions } from './utils/permissions';
import {
  getSessionInitialTrainerIds,
  getSessionOjtTrainerIds,
  isSessionAssignedTrainer,
  isSessionInitialTrainer,
  isSessionOjtTrainer,
} from './utils/trainingAssignments';
import {
  loginWithUsername,
  logoutFirebase,
  subscribeToAuthChanges,
} from './services/firebase/authService';
import {
  changeUserPasswordByAdmin,
  createPlatformUser,
  deactivatePlatformUser,
  updatePlatformUser,
} from './services/firebase/userAdminService';
import { getBootstrapData, getTrainingProgress } from './services/bootstrapService';
import {
  appendTrainingParticipants,
  assignOjt,
  updateOjtModule,
  deleteOjtModule,
  createTrainingBundle,
  deleteTraining,
  updateTraining,
} from './services/trainingService';
import {
  deleteParticipantRemote,
  getReopenRequestsRemote,
  persistAttendance,
  hasPendingOperationWrites,
  persistAttendanceBatch,
  persistConfirmation,
  persistParticipant,
  persistRecruiterParticipantDetails,
  persistReopenRequest,
} from './services/operationService';
import { createSurveyRemote, getSurveyProgressRemote, updateSurveyLinkAssignmentsRemote, updateSurveyStatusRemote } from './services/surveyService';
import { APP_NAME } from './constants/app';
import { getScheduledTrainingDays, isInitialOnlyCampaign } from '../backend/src/services/trainingSchedule';
import { isOperationalOjtClosed } from '../backend/src/services/attendancePolicy';
import loginBackgroundVideo from './assets/login-background.mp4';
import { getBusinessDayDate, getSessionDayDate, getTrainingDays, getTrainingDaysCount } from './utils/trainingDays';

const CertificationCenter = React.lazy(() => import('./components/certification/CertificationCenter'));

const normalizeAttendanceStatus = (status?: string) =>
  (status || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

const isPresentAttendance = (status?: string) => ['asistio', 'tardanza'].includes(normalizeAttendanceStatus(status));
const isAbsenceAttendance = (status?: string) => normalizeAttendanceStatus(status) === 'falto';
const isDropoutAttendanceStatus = (status?: string) => ['desistio', 'baja'].includes(normalizeAttendanceStatus(status));
const isPendingAttendance = (status?: string) => ['pendiente', 'seleccionar', ''].includes(normalizeAttendanceStatus(status));
const isValidCompletedAttendance = (status?: string) =>
  ['asistio', 'tardanza', 'falto', 'descanso medico', 'feriado'].includes(normalizeAttendanceStatus(status));

const EMPTY_USERS: User[] = [];
const EMPTY_SESSIONS: TrainingSession[] = [];
const EMPTY_PARTICIPANTS: Participant[] = [];
const EMPTY_ATTENDANCE: AttendanceRecord[] = [];
const EMPTY_CONFIRMATIONS: OperationConfirmation[] = [];
const EMPTY_REOPENS: AttendanceReopenRequest[] = [];
const EMPTY_LOGS: AuditLog[] = [];
const EMPTY_SURVEYS: TrainingSurvey[] = [];
const EMPTY_RESPONSES: SurveyResponse[] = [];

const getDefaultAreasForRole = (role: User['rol']): UserArea[] => {
  if (role === 'Administrador') return ['seleccion', 'formacion', 'comercial', 'administrador'];
  if (role === 'Formador') return ['formacion'];
  return ['seleccion', 'formacion'];
};

const hasConfiguredUserAccess = (user: User) =>
  Boolean((user.areas && user.areas.length > 0) || (user.module_access && user.module_access.length > 0));

const getModuleAccessKey = (area: UserArea, moduleId: string) => {
  return `${area}:${moduleId}`;
};

const userHasExplicitModuleAccess = (user: User, area: UserArea, moduleId: string) =>
  Boolean(user.module_access?.includes(getModuleAccessKey(area, moduleId)));

const userHasAreaAccess = (user: User, area: UserArea) => {
  if (area === 'comercial' && user.rol === 'Administrador') return true;
  if (!hasConfiguredUserAccess(user)) return getDefaultAreasForRole(user.rol).includes(area);
  return Boolean(user.areas?.includes(area) || user.module_access?.some(moduleId => moduleId.startsWith(`${area}:`)));
};

const userHasModuleAccess = (user: User, area: UserArea, moduleId: string) => {
  if (area === 'formacion' && moduleId === 'certificacion') {
    if (user.rol === 'Administrador') return true;
    if (user.rol !== 'Formador' && user.rol !== 'Coordinador') return false;
  }
  if (!userHasAreaAccess(user, area)) return false;
  if (
    ['Analista', 'Coordinador', 'Reclutador'].includes(user.rol) &&
    area === 'formacion' &&
    moduleId === 'asistencia'
  ) return true;
  // Los administradores conservan acceso al nuevo módulo aunque su lista histórica sea explícita.
  if (area === 'formacion' && moduleId === 'rotacion' && user.rol === 'Administrador') return true;
  if (area === 'comercial' && user.rol === 'Administrador') return true;
  if (userHasExplicitModuleAccess(user, area, moduleId)) return true;
  if (user.module_access && user.module_access.length > 0) return false;
  if (area === 'formacion' && moduleId === 'variables') return user.rol === 'Administrador';
  if (area === 'formacion' && moduleId === 'prospectos') return ['Administrador', 'Formador'].includes(user.rol);
  if (area === 'formacion' && moduleId === 'reportes' && permissions[user.rol]?.canExportReports) return true;
  if (area === 'formacion' && moduleId === 'variables' && permissions[user.rol]?.canViewTrainingVariables) return true;
  return true;
};

const getDefaultRouteForUser = (user: User): { currentView: string; selectionView?: SelectionViewMode } => {
  const orderedRoutes: Array<{ area: UserArea; moduleId: string; currentView: string; selectionView?: SelectionViewMode }> = [
    { area: 'seleccion', moduleId: 'dashboard', currentView: 'seleccion', selectionView: 'dashboard' },
    { area: 'seleccion', moduleId: 'convocatorias', currentView: 'seleccion', selectionView: 'convocatorias' },
    { area: 'seleccion', moduleId: 'postulantes', currentView: 'seleccion', selectionView: 'postulantes' },
    { area: 'seleccion', moduleId: 'seguimientos', currentView: 'seleccion', selectionView: 'seguimientos' },
    { area: 'seleccion', moduleId: 'agenda', currentView: 'seleccion', selectionView: 'agenda' },
    { area: 'seleccion', moduleId: 'evaluaciones', currentView: 'seleccion', selectionView: 'evaluaciones' },
    { area: 'seleccion', moduleId: 'aptos', currentView: 'seleccion', selectionView: 'aptos' },
    { area: 'seleccion', moduleId: 'base', currentView: 'seleccion', selectionView: 'base' },
    { area: 'seleccion', moduleId: 'asignacion', currentView: 'seleccion', selectionView: 'asignacion' },
    { area: 'seleccion', moduleId: 'historial', currentView: 'seleccion', selectionView: 'historial' },
    { area: 'formacion', moduleId: 'dashboard', currentView: 'dashboard' },
    { area: 'formacion', moduleId: 'capacitaciones', currentView: 'capacitaciones' },
    { area: 'formacion', moduleId: 'asistencia', currentView: 'capacitaciones' },
    { area: 'formacion', moduleId: 'altas', currentView: 'altas' },
    { area: 'formacion', moduleId: 'reaperturas', currentView: 'reaperturas' },
    { area: 'formacion', moduleId: 'encuestas', currentView: 'encuestas' },
    { area: 'formacion', moduleId: 'certificacion', currentView: 'certificacion' },
    { area: 'formacion', moduleId: 'prospectos', currentView: 'prospectos' },
    { area: 'formacion', moduleId: 'variables', currentView: 'variables' },
    { area: 'formacion', moduleId: 'rotacion', currentView: 'rotacion' },
    { area: 'formacion', moduleId: 'reportes', currentView: 'reportes' },
    { area: 'comercial', moduleId: 'dashboard', currentView: 'comercial-dashboard' },
    { area: 'comercial', moduleId: 'ventas', currentView: 'comercial-ventas' },
    { area: 'comercial', moduleId: 'postventa', currentView: 'comercial-postventa' },
    { area: 'comercial', moduleId: 'datos', currentView: 'comercial-datos' },
    { area: 'administrador', moduleId: 'usuarios', currentView: 'usuarios' },
    { area: 'administrador', moduleId: 'reportes', currentView: 'reportes' },
    { area: 'administrador', moduleId: 'auditoria', currentView: 'auditoria' },
  ];

  const explicitlyAssigned = orderedRoutes.find(route =>
    userHasExplicitModuleAccess(user, route.area, route.moduleId) &&
    (route.moduleId !== 'certificacion' || userHasModuleAccess(user, route.area, route.moduleId)));
  if (explicitlyAssigned) return explicitlyAssigned;

  const accessible = orderedRoutes.find(route => userHasModuleAccess(user, route.area, route.moduleId));
  if (accessible) return accessible;

  if (user.rol === 'Reclutador' || user.rol === 'Analista') return { currentView: 'seleccion', selectionView: 'dashboard' };
  if (user.rol === 'Formador') return { currentView: 'capacitaciones' };
  return { currentView: 'dashboard' };
};

const getSelectionViewForUser = (user: User): SelectionViewMode => {
  const selectionModules: SelectionViewMode[] = ['dashboard', 'convocatorias', 'postulantes', 'seguimientos', 'agenda', 'evaluaciones', 'aptos', 'base', 'asignacion', 'historial'];
  return selectionModules.find(moduleId => userHasModuleAccess(user, 'seleccion', moduleId)) || 'dashboard';
};

const getFormationViewForUser = (user: User): string => {
  const formationRoutes = [
    { moduleId: 'dashboard', currentView: 'dashboard' },
    { moduleId: 'capacitaciones', currentView: 'capacitaciones' },
    { moduleId: 'asistencia', currentView: 'capacitaciones' },
    { moduleId: 'altas', currentView: 'altas' },
    { moduleId: 'reaperturas', currentView: 'reaperturas' },
    { moduleId: 'encuestas', currentView: 'encuestas' },
    { moduleId: 'certificacion', currentView: 'certificacion' },
    { moduleId: 'prospectos', currentView: 'prospectos' },
    { moduleId: 'variables', currentView: 'variables' },
    { moduleId: 'rotacion', currentView: 'rotacion' },
    { moduleId: 'reportes', currentView: 'reportes' },
  ];
  return formationRoutes.find(route => userHasModuleAccess(user, 'formacion', route.moduleId))?.currentView || 'capacitaciones';
};

const getAdminViewForUser = (user: User): string => {
  const adminRoutes = [
    { moduleId: 'usuarios', currentView: 'usuarios' },
    { moduleId: 'reportes', currentView: 'reportes' },
    { moduleId: 'auditoria', currentView: 'auditoria' },
  ];
  return adminRoutes.find(route => userHasModuleAccess(user, 'administrador', route.moduleId))?.currentView || 'usuarios';
};

const getCommercialViewForUser = (user: User): string => {
  const routes = [
    { moduleId: 'dashboard', currentView: 'comercial-dashboard' },
    { moduleId: 'ventas', currentView: 'comercial-ventas' },
    { moduleId: 'postventa', currentView: 'comercial-postventa' },
    { moduleId: 'datos', currentView: 'comercial-datos' },
  ];
  return routes.find((route) => userHasModuleAccess(user, 'comercial', route.moduleId))?.currentView || 'comercial-dashboard';
};

export default function App() {
  const loginVideoRef = useRef<HTMLVideoElement | null>(null);

  // --- Persistent States ---
  const [users, setUsers] = useState<User[]>(EMPTY_USERS);
  const [sessions, setSessions] = useState<TrainingSession[]>(EMPTY_SESSIONS);
  const [ojtModules, setOjtModules] = useState<OjtModule[]>([]);
  const [participants, setParticipants] = useState<Participant[]>(EMPTY_PARTICIPANTS);
  const participantsRef = useRef<Participant[]>(participants);
  const [attendance, setAttendance] = useState<AttendanceRecord[]>(EMPTY_ATTENDANCE);
  const [confirmations, setConfirmations] = useState<OperationConfirmation[]>(EMPTY_CONFIRMATIONS);
  const [reopens, setReopens] = useState<AttendanceReopenRequest[]>(EMPTY_REOPENS);
  const [logs, setLogs] = useState<AuditLog[]>(EMPTY_LOGS);
  const [surveys, setSurveys] = useState<TrainingSurvey[]>(EMPTY_SURVEYS);
  const [responses, setResponses] = useState<SurveyResponse[]>(EMPTY_RESPONSES);

  useEffect(() => {
    participantsRef.current = participants;
  }, [participants]);

  // Reactive calculation of participant final state
  useEffect(() => {
    const sessionsById = new Map<string, TrainingSession>(sessions.map(session => [session.id, session]));
    const attendanceByParticipantSession = new Map<string, Map<number, AttendanceRecord>>();
    for (const record of dailyAttendance(attendance)) {
      const key = `${record.participant_id}\u0000${record.training_session_id}`;
      let recordsByDay = attendanceByParticipantSession.get(key);
      if (!recordsByDay) {
        recordsByDay = new Map<number, AttendanceRecord>();
        attendanceByParticipantSession.set(key, recordsByDay);
      }
      if (!recordsByDay.has(record.dia)) recordsByDay.set(record.dia, record);
    }
    const confirmationByParticipant = new Map<string, OperationConfirmation>();
    for (const confirmation of confirmations) {
      if (
        !confirmation.isDeleted &&
        confirmation.estado_alta !== 'Eliminada' &&
        !confirmationByParticipant.has(confirmation.participant_id)
      ) {
        confirmationByParticipant.set(confirmation.participant_id, confirmation);
      }
    }

    setParticipants(prevParts => {
      let changed = false;
      const updated = prevParts.map(p => {
        const session = sessionsById.get(p.training_session_id);
        const recordsByDay = attendanceByParticipantSession.get(`${p.id}\u0000${p.training_session_id}`);
        const activeConfirmation = confirmationByParticipant.get(p.id);
        
        const requiresOjt = session?.training_model === 'split_ojt' && !isInitialOnlyCampaign(session.campaña);
        const trackedDays = requiresOjt && session.ojt_module_id
          ? Array.from({ length: 10 }, (_, index) => index + 1)
          : getTrainingDays(session);
        const days = trackedDays.map(d => {
          const rec = recordsByDay?.get(d);
          return rec ? rec.estado_asistencia : 'Pendiente';
        });
        const finishedOjt = requiresOjt && session.ojt_module_id &&
          isPresentAttendance(recordsByDay?.get(10)?.estado_asistencia);

        let computedStatus: Participant['estado_final'] = 'Pendiente de gestión';

        if (activeConfirmation?.estado_alta === 'Alta confirmada' || p.estado_alta === 'Alta confirmada') {
          computedStatus = 'Alta confirmada';
        } else if (activeConfirmation?.estado_alta === 'No alta' || p.estado_alta === 'No alta') {
          computedStatus = 'Completó capacitación';
        } else if (days.some(isDropoutAttendanceStatus)) {
          computedStatus = 'Desistió';
        } else if ((requiresOjt ? p.resultado_formacion_ojt : p.resultado_formacion) === 'No apto') {
          computedStatus = 'Completó capacitación';
        } else if (days.every(isPendingAttendance)) {
          computedStatus = 'Pendiente de gestión';
        } else {
          const hasEverAttended = days.some(isPresentAttendance);
          const firstMarked = days.find(status => !isPendingAttendance(status));

          if (!hasEverAttended && isAbsenceAttendance(firstMarked)) {
            computedStatus = 'No asistió';
          } else if (hasEverAttended && days.some(isAbsenceAttendance)) {
            computedStatus = 'En riesgo';
          } else if (finishedOjt || (!requiresOjt && days.every(isPresentAttendance))) {
            computedStatus = 'Pendiente de alta';
          } else if (hasEverAttended) {
            computedStatus = 'En formación';
          } else {
            computedStatus = 'Pendiente de gestión';
          }
        }

        if (p.estado_final !== computedStatus) {
          changed = true;
          return { ...p, estado_final: computedStatus };
        }
        return p;
      });

      return changed ? updated : prevParts;
    });
  }, [attendance, confirmations, sessions]);

  // --- Auth state ---
  const [activeUser, setActiveUser] = useState<User | null>(null);
  const [loginUser, setLoginUser] = useState('');
  const [loginPass, setLoginPass] = useState('');
  const [loginError, setLoginError] = useState('');
  const [authChecking, setAuthChecking] = useState(true);
  const [platformLoading, setPlatformLoading] = useState(false);
  const [platformLoaded, setPlatformLoaded] = useState(false);
  const [platformError, setPlatformError] = useState('');

  // --- Navigation States ---
  const [currentView, setCurrentView] = useState<string>('dashboard');
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [attendancePhase, setAttendancePhase] = useState<'initial' | 'ojt'>('initial');
  const [selectionView, setSelectionView] = useState<SelectionViewMode>('dashboard');
  const [platformReloadKey, setPlatformReloadKey] = useState(0);

  // --- Public Satisfaction Survey Router States ---
  const [urlView, setUrlView] = useState<string | null>(null);
  const [urlToken, setUrlToken] = useState<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const view = params.get('view');
    const token = params.get('token');
    if (view === 'survey') {
      setUrlView('survey');
      setUrlToken(token);
    }
  }, []);

  // --- Simulated Clock Control ---
  // Default to real Peru time
  const [simTime, setSimTime] = useState<{ hour: number; minute: number; isSimulated: boolean }>(() => {
    const pNow = getPeruNow();
    return {
      hour: Number(pNow.hour),
      minute: Number(pNow.minute),
      isSimulated: false
    };
  });

  // Synchronize simulation parameters with globals for the getPeruNow utility
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const win = window as any;
      win.__fdr_is_simulated = false;
      win.__fdr_sim_hour = simTime.hour;
      win.__fdr_sim_minute = simTime.minute;
      localStorage.setItem('fdr_is_simulated', 'false');
      localStorage.setItem('fdr_sim_hour', String(simTime.hour));
      localStorage.setItem('fdr_sim_minute', String(simTime.minute));
    }
  }, [simTime]);

  // Central helper to retrieve current date/time based on selected simulation or real Peru time
  const getEffectivePeruTime = (): Date => {
    return new Date(new Date().toLocaleString("en-US", { timeZone: "America/Lima" }));
  };

  // Synchronize simTime with real Peru time
  useEffect(() => {
    const updateClock = () => {
      const pNow = getPeruNow();
      setSimTime({
        hour: Number(pNow.hour),
        minute: Number(pNow.minute),
        isSimulated: false
      });
    };
    updateClock();
    const interval = setInterval(updateClock, 1000);
    return () => clearInterval(interval);
  }, []);

  // Automatically update views depending on role when logging in
  useEffect(() => {
    if (activeUser) {
      localStorage.setItem('fdr_active_user', JSON.stringify(activeUser));
      const route = getDefaultRouteForUser(activeUser);
      setCurrentView(route.currentView);
      if (route.selectionView) setSelectionView(route.selectionView);
    } else {
      localStorage.removeItem('fdr_active_user');
    }
  }, [activeUser]);

  useEffect(() => {
    if (authChecking || activeUser) return;

    const video = loginVideoRef.current;
    if (!video) return;

    video.loop = false;
    video.muted = true;
    video.volume = 1;
    video.currentTime = 0;

    const playAttempt = video.play();
    playAttempt?.catch(() => undefined);

    const enableAudio = () => {
      video.muted = false;
      video.volume = 1;
      video.play().catch(() => undefined);
    };

    window.addEventListener('pointerdown', enableAudio, { once: true });
    window.addEventListener('keydown', enableAudio, { once: true });
    window.addEventListener('touchstart', enableAudio, { once: true });

    return () => {
      window.removeEventListener('pointerdown', enableAudio);
      window.removeEventListener('keydown', enableAudio);
      window.removeEventListener('touchstart', enableAudio);
    };
  }, [activeUser, authChecking, platformReloadKey]);

  // --- Helper to register system audit logs ---
  const addAuditLog = (
    accion: string,
    modulo: string,
    detalle: string,
    campaña?: string,
    generacion?: string,
    partId?: string,
    partName?: string,
    prevVal?: string,
    newVal?: string,
    comment?: string,
    forcedUser?: User
  ) => {
    const userToLog = forcedUser || activeUser;
    if (!userToLog) return;

    const newLog: AuditLog = {
      id: `log-${Math.random().toString(36).substring(2, 11)}`,
      usuario_id: userToLog.id,
      usuario_nombre: userToLog.nombre,
      rol: userToLog.rol,
      accion,
      modulo,
      detalle,
      fecha: formatPeruDate(getEffectivePeruTime()),
      campaña,
      generacion,
      participante_id: partId,
      participante_nombre: partName,
      valor_anterior: prevVal,
      valor_nuevo: newVal,
      comentario: comment
    };

    setLogs(prev => [newLog, ...prev]);
  };

  // Track dashboard access for Coordinador and Sistemas roles for audit purposes
  useEffect(() => {
    if (activeUser) {
      if (currentView === 'dashboard' && (activeUser.rol === 'Coordinador' || activeUser.rol === 'Sistemas')) {
        addAuditLog(
          'Acceso al dashboard',
          'Dashboard General',
          `El usuario "${activeUser.nombre}" con rol "${activeUser.rol}" accedió al Dashboard General.`
        );
      }
    }
  }, [currentView, activeUser]);

  useEffect(() => {
    let isMounted = true;

    try {
      const unsubscribe = subscribeToAuthChanges((profile, firebaseUser) => {
        if (!isMounted) return;

        if (!firebaseUser) {
          setActiveUser(null);
          setPlatformLoaded(false);
          setAuthChecking(false);
          return;
        }

        if (!profile) {
          setActiveUser(null);
          setPlatformLoaded(false);
          setLoginError('No se pudo validar el perfil de la sesión. Vuelve a iniciar sesión.');
          setAuthChecking(false);
          return;
        }

        if (profile.estado !== 'Activo') {
          setActiveUser(null);
          setPlatformLoaded(false);
          setLoginError('Usuario inactivo. Contacte al administrador.');
          setAuthChecking(false);
          return;
        }

        setPlatformLoaded(false);
        setActiveUser(profile);
        setAuthChecking(false);
      });

      return () => {
        isMounted = false;
        unsubscribe();
      };
    } catch (error) {
      console.error('Error subscribing to Firebase Auth state:', error);
      setAuthChecking(false);
      return undefined;
    }
  }, []);

  useEffect(() => {
    if (!activeUser || authChecking) return;

    let cancelled = false;
    const loadPlatformData = async () => {
      try {
        setPlatformLoading(true);
        setPlatformLoaded(false);
        setPlatformError('');
        const data = await getBootstrapData();
        if (cancelled) return;
        setUsers(data.users);
        setSessions(data.sessions);
        setOjtModules(data.ojt_modules || []);
        setParticipants(data.participants);
        setAttendance(data.attendance);
        setConfirmations(data.confirmations);
        setReopens(data.reopens);
        setLogs(data.logs);
        setSurveys(data.surveys);
        setResponses(data.responses);
        setPlatformLoaded(true);
      } catch (error) {
        console.error('Error loading platform data:', error);
        if (!cancelled) {
          setPlatformError(error instanceof Error ? error.message : 'No se pudieron cargar los datos de la plataforma.');
        }
      } finally {
        if (!cancelled) setPlatformLoading(false);
      }
    };

    void loadPlatformData();

    return () => {
      cancelled = true;
    };
  }, [activeUser, authChecking, platformReloadKey]);

  useEffect(() => {
    if (!activeUser || !['Administrador', 'Analista', 'Formador'].includes(activeUser.rol)) return;

    let cancelled = false;
    const refreshReopens = async () => {
      try {
        const latestReopens = await getReopenRequestsRemote();
        if (!cancelled) setReopens(latestReopens);
      } catch (error) {
        if (!cancelled) console.error('Error refreshing reopen requests:', error);
      }
    };
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') void refreshReopens();
    };
    const interval = window.setInterval(() => void refreshReopens(), 15_000);
    document.addEventListener('visibilitychange', refreshWhenVisible);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [activeUser]);

  const getFirebaseLoginMessage = (error: unknown) => {
    const code = (error as { code?: string })?.code;

    if (code === 'functions/unauthenticated') return 'Usuario o contrasena incorrectos.';
    if (code === 'functions/permission-denied') return 'Usuario inactivo o sin permisos.';
    if (code === 'functions/failed-precondition') return 'Usuario sin credenciales configuradas.';
    if (code === 'functions/not-found') return 'La funcion de login no esta desplegada.';

    return error instanceof Error ? error.message : 'No se pudo iniciar sesion.';
  };

  // --- Auth Handlers ---
  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError('');

    try {
      const profile = await loginWithUsername(loginUser, loginPass);

      if (profile.estado !== 'Activo') {
        await logoutFirebase();
        setLoginError('Usuario inactivo. Contacte al administrador.');
        return;
      }

      setActiveUser(profile);
      addAuditLog('Inicio de sesion', 'Autenticacion', `El usuario ${profile.nombre} inicio sesion correctamente.`, undefined, undefined, undefined, undefined, undefined, undefined, undefined, profile);
      setLoginUser('');
      setLoginPass('');
    } catch (error) {
      setLoginError(getFirebaseLoginMessage(error));
    }
  };

  const handleLogout = async () => {
    if (activeUser) {
      addAuditLog('Cierre de sesión', 'Autenticación', `El usuario ${activeUser.nombre} cerró su sesión.`);
    }
    try {
      await logoutFirebase();
    } catch (error) {
      console.error('Error signing out from Firebase:', error);
    }
    setActiveUser(null);
    setSelectedSessionId(null);
  };

  // Quick Login Action
  const handleQuickLogin = (usr: string, pass: string) => {
    setLoginUser(usr);
    setLoginPass(pass);
  };

  // --- Actions & Database Updates ---

  // 1. Create Training Session
  const handleAddSession = async (
    newSess: Omit<TrainingSession, 'id' | 'fecha_creacion' | 'formador_nombre' | 'reclutador_nombre'>,
    uploadedParticipants: Omit<Participant, 'id'>[]
  ): Promise<void> => {
    const sId = `s-${Math.random().toString(36).substring(2, 11)}`;
    const fUser = users.find(u => u.id === newSess.formador_id);
    const rUser = users.find(u => u.id === newSess.reclutador_id) || activeUser;
    const trainingIdentifier =
      newSess.generation_code?.trim() || newSess.nombre_generacion?.trim() || `CAP-${sId}`;

    const sessionObj: TrainingSession = {
      ...newSess,
      id: sId,
      nombre_generacion: trainingIdentifier,
      generation_code: trainingIdentifier,
      formador_nombre: fUser ? fUser.nombre : 'Sin formador',
      reclutador_nombre: rUser ? rUser.nombre : 'Sin reclutador',
      training_days: 5,
      training_model: 'split_ojt',
      fecha_fin: getBusinessDayDate(newSess.fecha_inicio, getScheduledTrainingDays(newSess.campaña)),
      fecha_creacion: new Date().toISOString()
    };

    // Automatically create survey template
    const genCode = sessionObj.generation_code;
    const surveyObj: TrainingSurvey = {
      id: `srv-initial-${sId}`,
      training_session_id: sId,
      codigo_generacion: genCode,
      campaña: sessionObj.campaña,
      formador_id: sessionObj.formador_id,
      formador_nombre: sessionObj.formador_nombre,
      estado: 'Deshabilitada',
      token: `INI-${genCode}`.trim().replace(/\s+/g, '-').toUpperCase(),
      survey_type: 'inicial',
      automatico: true,
    };
    // Add its participants
    const partsWithId = uploadedParticipants.map((p, idx) => {
      // Determine initial estado_final if pre-calculated
      return {
        ...p,
        id: `p-${idx}-${Math.random().toString(36).substring(2, 8)}`,
        training_session_id: sId,
        estado_final: p.estado_final || 'Pendiente de gestión'
      };
    });

    // Automatically prepare attendance records for each required day with imported states or 'Seleccionar'
    const initialAttendanceRecords: AttendanceRecord[] = [];
    const sessionTrainingDays = getTrainingDays(sessionObj);
    partsWithId.forEach(p => {
      for (const dayNum of sessionTrainingDays) {
        const recDate = getSessionDayDate(sessionObj, dayNum);

        const attKey = `asistencia_dia_${dayNum}` as keyof typeof p;
        const obsKey = `observacion_dia_${dayNum}` as keyof typeof p;
        const initialStatus = (p[attKey] as AttendanceStatus) || 'Seleccionar';
        const initialObs = (p[obsKey] as string) || '';

        initialAttendanceRecords.push({
          id: `att-${Math.random().toString(36).substring(2, 11)}`,
          participant_id: p.id,
          training_session_id: sId,
          dia: dayNum,
          fecha: recDate,
          estado_asistencia: initialStatus,
          observacion: initialObs,
          motivo_desercion: initialStatus === 'Desistió' || initialStatus === 'Baja' ? (p.motivo_desercion || '') : undefined,
          registrado_por: rUser ? rUser.id : 'sistema',
          fecha_registro: new Date().toISOString()
        });
      }
    });

    await createTrainingBundle(
      sessionObj,
      surveyObj,
      partsWithId,
      initialAttendanceRecords,
    );

    setSessions(prev => [sessionObj, ...prev]);
    setSurveys(prev => [surveyObj, ...prev]);
    setParticipants(prev => [...prev, ...partsWithId]);
    setAttendance(prev => [...prev, ...initialAttendanceRecords]);

    // Register automatic code generation audit log
    if (sessionObj.generation_code) {
      addAuditLog(
        'Creación automática de código de generación',
        'Registro de capacitaciones',
        `Se generó automáticamente el código de generación "${sessionObj.generation_code}" para la campaña "${newSess.campaña}".`,
        newSess.campaña,
        trainingIdentifier
      );
    }

    // Register upload history record
    addAuditLog(
      'Creación de capacitación',
      'Registro de capacitaciones',
      `Se creó la capacitación "${trainingIdentifier}" con ${partsWithId.length} participantes asignados a ${sessionObj.formador_nombre}.`,
      newSess.campaña,
      trainingIdentifier
    );

    addAuditLog(
      'Carga de archivo de participantes',
      'Carga de participantes',
      `Se cargaron y mapearon ${partsWithId.length} participantes de forma exitosa para la capacitación "${trainingIdentifier}".`,
      newSess.campaña,
      trainingIdentifier
    );
  };

  const refreshSurveyProgress = useCallback(async () => {
    const data = await getSurveyProgressRemote();
    setSurveys(data.surveys);
    setResponses(data.responses);
    return data;
  }, []);

  const trainingSnapshotRef = useRef({ participants, attendance, sessions, ojtModules, confirmations });
  trainingSnapshotRef.current = { participants, attendance, sessions, ojtModules, confirmations };
  const participantSavePending = useRef(false);
  useEffect(() => {
    if (!activeUser || !platformLoaded || urlView === 'survey' || !['capacitaciones', 'asistencia', 'encuestas'].includes(currentView)) return;
    let cancelled = false;
    let pending = false;
    const refresh = async () => {
      if (pending || participantSavePending.current || hasPendingOperationWrites() || document.visibilityState !== 'visible') return;
      pending = true;
      const before = trainingSnapshotRef.current;
      try {
        const data = await getTrainingProgress();
        const after = trainingSnapshotRef.current;
        if (cancelled || participantSavePending.current || hasPendingOperationWrites() || Object.keys(before).some((key) => before[key] !== after[key])) return;
        setParticipants(data.participants);
        setAttendance(data.attendance);
        setSessions(data.sessions);
        setOjtModules(data.ojt_modules);
        setConfirmations(data.confirmations);
      } catch (error) {
        if (!cancelled) console.error('Error syncing training progress:', error);
      } finally { pending = false; }
    };
    const interval = window.setInterval(() => void refresh(), 5_000);
    document.addEventListener('visibilitychange', refresh);
    void refresh();
    return () => { cancelled = true; window.clearInterval(interval); document.removeEventListener('visibilitychange', refresh); };
  }, [activeUser, platformLoaded, currentView, urlView, selectedSessionId]);

  useEffect(() => {
    if (!activeUser || !platformLoaded || urlView === 'survey' ||
      !['encuestas', 'capacitaciones', 'asistencia'].includes(currentView)) return;
    let cancelled = false;
    let pending = false;
    const refresh = async () => {
      if (pending || document.visibilityState !== 'visible') return;
      pending = true;
      try {
        const data = await getSurveyProgressRemote();
        if (!cancelled) {
          setSurveys(data.surveys);
          setResponses(data.responses);
        }
      } catch (error) {
        if (!cancelled) console.error('Error syncing survey progress:', error);
      } finally {
        pending = false;
      }
    };
    void refresh();
    const interval = window.setInterval(() => void refresh(), 15_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [activeUser, platformLoaded, currentView, urlView]);

  // --- Satisfaction Survey State Modifiers ---
  const handleUpdateSurveyStatus = async (surveyId: string, status: SurveyStatus) => {
    const survey = surveys.find((item) => item.id === surveyId);
    if (!survey) return;
    try {
      const s = survey;
        const nowStr = new Date().toISOString();
        const nowPeru = formatPeruDate(getEffectivePeruTime());
        const updated = {
          ...s,
          estado: status,
          fecha_habilitacion: status === 'Habilitada' ? nowStr : s.fecha_habilitacion,
          fecha_cierre: status === 'Cerrada' ? nowStr : s.fecha_cierre,
          enabled_at: status === 'Habilitada' ? nowStr : s.enabled_at,
          disabled_at: status === 'Deshabilitada' ? nowStr : s.disabled_at,
          closed_at: status === 'Cerrada' ? nowStr : s.closed_at,
          deleted_at: status === 'Eliminada' ? nowPeru : s.deleted_at,
          deleted_by: status === 'Eliminada' ? (activeUser?.id || '') : s.deleted_by
        };
      await updateSurveyStatusRemote(surveyId, status, updated);
      setSurveys(prev => prev.map(item => item.id === surveyId ? updated : item));
        addAuditLog(
          `Estado de encuesta modificado: ${status}`,
          'Encuestas de Satisfacción',
          `Se cambió el estado de la encuesta de la generación "${s.codigo_generacion}" a: "${status}".`,
          s.campaña,
          s.codigo_generacion
        );
    } catch (error) {
      console.error('Error persisting survey status:', error);
      alert(error instanceof Error ? error.message : 'No se pudo guardar el estado de la encuesta.');
    }
  };

  const handleAddSurvey = async (newSurvey: TrainingSurvey) => {
    const savedSurvey = await createSurveyRemote(newSurvey);
    setSurveys(prev => [savedSurvey, ...prev]);
    addAuditLog(
      'Encuesta creada manualmente',
      'Encuestas de Satisfacción',
      `Se creó una nueva encuesta para la generación "${newSurvey.codigo_generacion}" de la campaña "${newSurvey.campaña}".`,
      newSurvey.campaña,
      newSurvey.codigo_generacion
    );
  };

  const handleOpenPublicSurvey = (token: string) => {
    setUrlView('survey');
    setUrlToken(token);
    const origin = window.location.origin + window.location.pathname;
    window.history.pushState({}, '', `${origin}?view=survey&token=${encodeURIComponent(token)}`);
  };

  // 2. Delete Training Session
  const handleDeleteSession = (sId: string) => {
    const sessionObj = sessions.find(s => s.id === sId);
    if (!sessionObj) return;

    const partsCount = participants.filter(p => p.training_session_id === sId).length;
    void deleteTraining(sId).catch((error) => {
      console.error('Error deleting training:', error);
      alert(error instanceof Error ? error.message : 'No se pudo eliminar la capacitación.');
    });

    setSessions(prev => prev.filter(s => s.id !== sId));
    setParticipants(prev => prev.filter(p => p.training_session_id !== sId));
    setAttendance(prev => prev.filter(a => a.training_session_id !== sId));
    setConfirmations(prev => prev.filter(c => c.training_session_id !== sId));
    const relatedSurveyIds = new Set(
      surveys.filter(s => s.training_session_id === sId).map(s => s.id)
    );
    setSurveys(prev => prev.filter(s => s.training_session_id !== sId));
    setResponses(prev => prev.filter(r => !relatedSurveyIds.has(r.training_survey_id)));

    const sessionIdentifier = sessionObj.generation_code || sessionObj.nombre_generacion;

    addAuditLog(
      'Eliminación de capacitación',
      'Registro de capacitaciones',
      `Se eliminó la capacitación "${sessionIdentifier}" y sus ${partsCount} registros asociados debido a un error de carga.`,
      sessionObj.campaña,
      sessionIdentifier
    );
  };

  // 2b. Close training campaign (Cierre de capacitación)
  const handleCloseCampaign = (sessionId: string) => {
    const session = sessions.find(s => s.id === sessionId);
    if (!session) return;

    const userRol = activeUser?.rol;
    if (userRol !== 'Administrador') {
      alert('No tiene permisos para realizar el cierre de la capacitación.');
      return;
    }

    // If Formador, check if they are the owner of the session
    if (userRol === 'Formador' && !isSessionAssignedTrainer(session, activeUser?.id)) {
      alert('Solo el formador asignado o un Administrador pueden cerrar esta capacitación.');
      return;
    }

    const sessionParts = participants.filter(p => p.training_session_id === sessionId);
    const requiredDays = getTrainingDays(session);

    // 1. Validate attendance for the required days of this training.
    const isAsistenciaCompleta = sessionParts.every(p => {
      const pAtts = attendance.filter(a => a.participant_id === p.id);
      const hasDesistio = pAtts.some(a => a.estado_asistencia === 'Desistió' || a.estado_asistencia === 'Baja') || p.estado_final === 'Desistió';
      return hasDesistio || requiredDays.every((day) =>
        isValidCompletedAttendance(pAtts.find((record) => record.dia === day)?.estado_asistencia),
      );
    });

    if (!isAsistenciaCompleta && userRol !== 'Administrador') {
      alert(`No se puede cerrar la capacitación: Falta completar el registro de asistencia de los ${requiredDays.length} días para todos los participantes activos.`);
      return;
    }

    // 2. Validate desertion reasons and observations
    const isDesercionesValidas = sessionParts.every(p => {
      const hasDesistio = p.estado_final === 'Desistió' || attendance.some(a => a.participant_id === p.id && (a.estado_asistencia === 'Desistió' || a.estado_asistencia === 'Baja'));
      if (!hasDesistio) return true;

      const motive = p.motivo_desercion || attendance.find(a => a.participant_id === p.id && (a.estado_asistencia === 'Desistió' || a.estado_asistencia === 'Baja'))?.motivo_desercion;
      const obs = p.observacion_general || attendance.find(a => a.participant_id === p.id && (a.estado_asistencia === 'Desistió' || a.estado_asistencia === 'Baja'))?.observacion;

      return !!motive?.trim() && !!obs?.trim();
    });

    if (!isDesercionesValidas && userRol !== 'Administrador') {
      alert('No se puede cerrar la capacitación: Existen participantes desistidos sin motivo de deserción u observación registrado.');
      return;
    }

    // 3. For Formador, check "Ningún participante en estado Marcar, Seleccionar o Pendiente" in Resultado formación
    if (userRol === 'Formador') {
      const isResultadoFormacionCompleto = sessionParts.every(p => {
        const hasDesistio = p.estado_final === 'Desistió' || attendance.some(a => a.participant_id === p.id && (a.estado_asistencia === 'Desistió' || a.estado_asistencia === 'Baja'));
        if (hasDesistio) return true;
        
        return p.resultado_formacion && p.resultado_formacion !== 'Marcar';
      });

      if (!isResultadoFormacionCompleto) {
        alert('No se puede cerrar la capacitación: Debe calificar a todos los participantes activos como Apto o No apto (Resultado formación).');
        return;
      }
    }

    // Update session state to 'Capacitación cerrada'
    setSessions(prev => prev.map(s => {
      if (s.id === sessionId) {
        return {
          ...s,
          estado: 'Capacitación cerrada'
        };
      }
      return s;
    }));

    void updateTraining(sessionId, { estado: 'Capacitación cerrada' }).then(() => {
      void refreshSurveyProgress().catch((error) => console.error('Error syncing survey progress:', error));
    }).catch((error) => {
      console.error('Error closing training:', error);
      alert(error instanceof Error ? error.message : 'No se pudo guardar el cierre de la capacitación.');
    });

    const sessionIdentifier = session.generation_code || session.nombre_generacion;

    addAuditLog(
      'Cierre de capacitación',
      'Control de asistencia',
      `El ${userRol === 'Administrador' ? 'administrador' : 'formador'} cerró oficialmente la capacitación "${sessionIdentifier}".`,
      session.campaña,
      sessionIdentifier
    );

    alert('¡La capacitación ha sido cerrada oficialmente con éxito!');
  };

  // 2c. Update training session details (for Administrador edit)
  const handleUpdateSession = (sessionId: string, updatedFields: Partial<TrainingSession>) => {
    const currentSession = sessions.find((session) => session.id === sessionId);
    const initialTrainerIds = updatedFields.formador_capacitacion_inicial_ids ||
      (currentSession ? getSessionInitialTrainerIds(currentSession) : []);
    const ojtTrainerIds = updatedFields.formador_ojt_ids ||
      (currentSession ? getSessionOjtTrainerIds(currentSession) : []);
    const assignedTrainerIds = Array.from(new Set([
      ...(updatedFields.formador_ids || []),
      ...initialTrainerIds,
      ...ojtTrainerIds,
      updatedFields.formador_id,
    ].filter(Boolean))) as string[];
    const assignedTrainers = assignedTrainerIds
      .map((trainerId) => users.find((user) => user.id === trainerId && ['Formador', 'Analista'].includes(user.rol)))
      .filter((trainer): trainer is User => Boolean(trainer));
    const formador = assignedTrainers[0];
    const initialTrainers = initialTrainerIds
      .map((trainerId) => users.find((user) => user.id === trainerId && ['Formador', 'Analista'].includes(user.rol)))
      .filter((trainer): trainer is User => Boolean(trainer));
    const ojtTrainers = ojtTrainerIds
      .map((trainerId) => users.find((user) => user.id === trainerId && ['Formador', 'Analista'].includes(user.rol)))
      .filter((trainer): trainer is User => Boolean(trainer));
    const primaryTrainer = initialTrainers[0] || formador;
    const reclutador = updatedFields.reclutador_id
      ? users.find(u => u.id === updatedFields.reclutador_id)
      : undefined;
    const normalizedFields: Partial<TrainingSession> = {
      ...updatedFields,
      ...(primaryTrainer ? {
        formador_id: primaryTrainer.id,
        formador_nombre: primaryTrainer.nombre,
        formador_ids: assignedTrainers.map((trainer) => trainer.id),
        formador_nombres: assignedTrainers.map((trainer) => trainer.nombre),
        formador_capacitacion_inicial_ids: initialTrainers.map((trainer) => trainer.id),
        formador_capacitacion_inicial_nombres: initialTrainers.map((trainer) => trainer.nombre),
        formador_ojt_ids: ojtTrainers.map((trainer) => trainer.id),
        formador_ojt_nombres: ojtTrainers.map((trainer) => trainer.nombre),
      } : {}),
      ...(reclutador ? { reclutador_nombre: reclutador.nombre } : {}),
    };

    void updateTraining(sessionId, normalizedFields).catch((error) => {
      console.error('Error updating training:', error);
      alert(error instanceof Error ? error.message : 'No se pudo editar la capacitación.');
    });

    const syncedSurveyFields: Partial<TrainingSurvey> = {};
    if (normalizedFields.campaña) syncedSurveyFields.campaña = normalizedFields.campaña;
    if (normalizedFields.generation_code || normalizedFields.nombre_generacion) {
      syncedSurveyFields.codigo_generacion =
        normalizedFields.generation_code || normalizedFields.nombre_generacion;
    }
    if (normalizedFields.formador_id) syncedSurveyFields.formador_id = normalizedFields.formador_id;
    if (normalizedFields.formador_nombre) syncedSurveyFields.formador_nombre = normalizedFields.formador_nombre;

    if (Object.keys(syncedSurveyFields).length > 0) {
      const relatedSurveys = surveys.filter((survey) => survey.training_session_id === sessionId);
      const relatedSurveyIds = new Set(relatedSurveys.map((survey) => survey.id));
      setSurveys(prev => prev.map((survey) => {
        if (survey.training_session_id !== sessionId) return survey;
        return {
          ...survey,
          ...syncedSurveyFields,
        };
      }));
      relatedSurveys.forEach((survey) => {
        const updatedSurvey = {
          ...survey,
          ...syncedSurveyFields,
        };
        void updateSurveyStatusRemote(survey.id, updatedSurvey.estado, updatedSurvey).catch((error) => {
          console.error('Error syncing survey with training:', error);
          alert(error instanceof Error ? error.message : 'No se pudo sincronizar la encuesta de la capacitación.');
        });
      });
      setResponses(prev => prev.map((response) => {
        if (!relatedSurveyIds.has(response.training_survey_id)) return response;
        return {
          ...response,
          ...(syncedSurveyFields.campaña ? { campaña: syncedSurveyFields.campaña } : {}),
          ...(syncedSurveyFields.codigo_generacion ? { codigo_generacion: syncedSurveyFields.codigo_generacion } : {}),
          ...(syncedSurveyFields.formador_id ? { formador_id: syncedSurveyFields.formador_id } : {}),
          ...(syncedSurveyFields.formador_nombre ? { formador_nombre: syncedSurveyFields.formador_nombre } : {}),
        };
      }));
    }

    setSessions(prev => prev.map(s => {
      if (s.id === sessionId) {
        return {
          ...s,
          ...normalizedFields
        };
      }
      return s;
    }));
  };

  const isDropoutAttendance = (status: AttendanceStatus) => isDropoutAttendanceStatus(status);

  const clearDropoutAttendanceDetails = (
    record: AttendanceRecord,
    status: AttendanceStatus = 'Seleccionar',
  ): AttendanceRecord => {
    const {
      motivo_desercion: _motivoDesercion,
      observacion: _observacion,
      evidencia_nombre: _evidenciaNombre,
      evidencia_imagen: _evidenciaImagen,
      evidencia_disponible: _evidenciaDisponible,
      minutos_tardanza: _minutosTardanza,
      ...baseRecord
    } = record;
    return {
      ...baseRecord,
      estado_asistencia: status,
      registrado_por: activeUser?.id || record.registrado_por,
      fecha_registro: new Date().toISOString(),
    };
  };

  const handleUpdateSurveyAssignments = async (surveyId: string, userIds: string[]) => {
    try {
      await updateSurveyLinkAssignmentsRemote(surveyId, userIds);
      setSurveys(prev => prev.map(survey => {
        if (survey.id !== surveyId) return survey;
        const updated = { ...survey, link_assigned_user_ids: userIds };
      addAuditLog(
        'Asignaciones de enlace actualizadas',
        'Encuestas de Satisfacción',
        `Se actualizaron ${userIds.length} asignaciones para la encuesta "${survey.codigo_generacion}".`,
        survey.campaña,
        survey.codigo_generacion,
      );
        return updated;
      }));
    } catch (error) {
      console.error('Error persisting survey link assignments:', error);
      alert(error instanceof Error ? error.message : 'No se pudieron guardar las asignaciones del enlace.');
      throw error;
    }
  };

  const getTrainingDayDate = (session: TrainingSession | undefined, day: number) => {
    if (!session?.fecha_inicio) return new Date().toISOString().split('T')[0];
    return getSessionDayDate(session, day);
  };

  const buildDropoutContinuationRecords = (
    baseRecord: Omit<AttendanceRecord, 'id' | 'fecha_registro'>,
    session: TrainingSession | undefined,
    participantIds: string[],
  ): AttendanceRecord[] => {
    // Nunca propagar una baja registrada en Capacitación Inicial hacia OJT.
    const trainingDaysCount = baseRecord.dia <= 5 ? 5 : getTrainingDaysCount(session);
    if (!isDropoutAttendance(baseRecord.estado_asistencia) || baseRecord.dia >= trainingDaysCount) return [];
    const now = new Date().toISOString();
    const futureDays = Array.from({ length: trainingDaysCount - baseRecord.dia }, (_, index) => baseRecord.dia + index + 1);

    return participantIds.flatMap((participantId) =>
      futureDays.map((day) => {
        const existing = attendance.find(
          (item) =>
            item.training_session_id === baseRecord.training_session_id &&
            item.participant_id === participantId &&
            item.dia === day,
        );

        return {
          ...baseRecord,
          id: existing?.id || `att-${Math.random().toString(36).substring(2, 11)}`,
          participant_id: participantId,
          dia: day,
          fecha: getTrainingDayDate(session, day),
          minutos_tardanza: undefined,
          fecha_registro: now,
        };
      }),
    );
  };

  const handleSaveAttendanceShift = async (records: AttendanceRecord[]) => {
    const result = await persistAttendanceBatch(records);
    if (result.saved !== records.length || !result.records ||
      !records.every((record) => result.records!.some((saved) => saved.id === record.id))) {
      throw new Error('No se confirmaron todas las asistencias. Conserva las marcas y vuelve a intentar.');
    }
    const saved = new Map(result.records.map((record) => [record.id, record]));
    setAttendance((current) => [...current.filter((record) => !saved.has(record.id)), ...saved.values()]);
  };

  // 3. Mark Single Attendance Record
  const handleSaveAttendance = async (rec: Omit<AttendanceRecord, 'id' | 'fecha_registro'>) => {
    const pId = rec.participant_id;
    const part = participants.find(p => p.id === pId);
    const sess = sessions.find(s => s.id === rec.training_session_id);

    // Check if record already exists for this participant and day
    const existingIdx = attendance.findIndex(a => a.participant_id === pId && a.dia === rec.dia);

    const updatedRec: AttendanceRecord = {
      ...rec,
      id: existingIdx !== -1 ? attendance[existingIdx].id : `att-${Math.random().toString(36).substring(2, 11)}`,
      fecha_registro: new Date().toISOString()
    };
    const continuationRecords = buildDropoutContinuationRecords(rec, sess, [pId]);
    try {
      await persistAttendance(updatedRec);
      if (continuationRecords.length > 0) await persistAttendanceBatch(continuationRecords);
    } catch (error) {
      console.error('Error persisting attendance:', error);
      alert(error instanceof Error ? error.message : 'No se pudo guardar la asistencia.');
      throw error;
    }

    let prevStatus = 'Ninguno';
    if (existingIdx !== -1) {
      prevStatus = attendance[existingIdx].estado_asistencia;
      setAttendance(prev => {
        const isDropoutCorrection =
          (isDropoutAttendanceStatus(prevStatus) ||
            Boolean(String(attendance[existingIdx]?.motivo_desercion || '').trim())) &&
          !isDropoutAttendance(rec.estado_asistencia);
        return prev.map((record) => {
          if (record.id === updatedRec.id) return updatedRec;
          if (
            isDropoutCorrection &&
            record.training_session_id === rec.training_session_id &&
            record.participant_id === pId &&
            record.dia > rec.dia &&
            isDropoutAttendanceStatus(record.estado_asistencia)
          ) {
            return clearDropoutAttendanceDetails(record);
          }
          return record;
        });
      });
    } else {
      setAttendance(prev => [...prev, updatedRec]);
    }

    if (continuationRecords.length > 0) {
      setAttendance(prev => {
        const continuationDays = continuationRecords.map(record => record.dia);
        const filtered = prev.filter(
          record =>
            !(
              record.training_session_id === rec.training_session_id &&
              record.participant_id === pId &&
              continuationDays.includes(record.dia)
            ),
        );
        return [...filtered, ...continuationRecords];
      });
    }

    // Auto update participant final state if marked "Desistió" or completed
    if (isDropoutAttendance(rec.estado_asistencia)) {
      if (part) {
        void persistParticipant({ ...part, estado_final: 'Desistió' }).catch((error) => {
          console.error('Error persisting participant desertion:', error);
        });
      }
      setParticipants(prev => prev.map(p => {
        if (p.id === pId) return { ...p, estado_final: 'Desistió' };
        return p;
      }));
    } else if (
      isDropoutAttendanceStatus(prevStatus) ||
      Boolean(String(attendance[existingIdx]?.motivo_desercion || '').trim())
    ) {
      const hasRemainingDropout = attendance.some((record) =>
        record.training_session_id === rec.training_session_id &&
        record.participant_id === pId &&
        record.id !== updatedRec.id &&
        record.dia < rec.dia &&
        isDropoutAttendanceStatus(record.estado_asistencia),
      );
      if (!hasRemainingDropout) {
        setParticipants(prev => prev.map(p => {
          if (p.id !== pId || !isDropoutAttendanceStatus(p.estado_final)) return p;
          const { motivo_desercion: _motivoDesercion, ...activeParticipant } = p;
          return { ...activeParticipant, estado_final: 'En formación' };
        }));
      }
    }

    addAuditLog(
      'Marcado de asistencia',
      'Control de asistencia',
      `Se registró asistencia del Día ${rec.dia} para ${part ? part.nombres + ' ' + part.apellidos : pId} como "${rec.estado_asistencia}".`,
      sess?.campaña,
      sess?.nombre_generacion,
      pId,
      part ? `${part.nombres} ${part.apellidos}` : undefined,
      prevStatus,
      rec.estado_asistencia,
      rec.observacion
    );
  };

  // 4. Bulk Attendance Record
  const handleBulkAttendance = async (
    sId: string,
    dia: number,
    status: AttendanceStatus,
    pIds: string[],
    motivo_desercion?: string,
    obs?: string,
    evidencia_nombre?: string,
    evidencia_imagen?: string
  ) => {
    const sess = sessions.find(s => s.id === sId);
    const date = getTrainingDayDate(sess, dia);
    const isDropoutStatus = isDropoutAttendance(status);
    const reactivatedParticipantIds = new Set(
      !isDropoutStatus
        ? pIds.filter((pId) => {
            const currentRecord = attendance.find((record) =>
              record.training_session_id === sId &&
              record.participant_id === pId &&
              record.dia === dia,
            );
            return isDropoutAttendanceStatus(currentRecord?.estado_asistencia) ||
              Boolean(String(currentRecord?.motivo_desercion || '').trim());
          })
        : [],
    );

    const newRecords: AttendanceRecord[] = pIds.map(pId => {
      const existingIdx = attendance.findIndex(a => a.participant_id === pId && a.dia === dia);
      return {
        id: existingIdx !== -1 ? attendance[existingIdx].id : `att-${Math.random().toString(36).substring(2, 11)}`,
        participant_id: pId,
        training_session_id: sId,
        dia,
        fecha: date,
        estado_asistencia: status,
        minutos_tardanza: status === 'Tardanza' ? 10 : undefined,
        motivo_desercion: isDropoutStatus ? motivo_desercion : undefined,
        observacion: obs,
        evidencia_nombre,
        evidencia_imagen,
        registrado_por: activeUser ? activeUser.id : 'sistema',
        fecha_registro: new Date().toISOString()
      };
    });
    const continuationRecords = buildDropoutContinuationRecords(
      {
        participant_id: pIds[0] || '',
        training_session_id: sId,
        dia,
        fecha: date,
        estado_asistencia: status,
        minutos_tardanza: undefined,
        motivo_desercion,
        observacion: obs,
        evidencia_nombre,
        evidencia_imagen,
        registrado_por: activeUser ? activeUser.id : 'sistema',
      },
      sess,
      pIds,
    );
    const allRecords = [...newRecords, ...continuationRecords];
    const reactivationRecords = attendance
      .filter((record) =>
        record.training_session_id === sId &&
        reactivatedParticipantIds.has(record.participant_id) &&
        record.dia > dia &&
        isDropoutAttendanceStatus(record.estado_asistencia),
      )
      .map((record) => clearDropoutAttendanceDetails(record));

    try {
      await persistAttendanceBatch([...allRecords, ...reactivationRecords]);
    } catch (error) {
      console.error('Error persisting bulk attendance:', error);
      alert(error instanceof Error ? error.message : 'No se pudo guardar la asistencia masiva.');
      throw error;
    }

    // Update attendance state
    setAttendance(prev => {
      // Filter out those being overwritten
      const daysToOverwrite = [
        dia,
        ...continuationRecords.map(record => record.dia),
        ...reactivationRecords.map(record => record.dia),
      ];
      const filtered = prev.filter(a => !(a.training_session_id === sId && daysToOverwrite.includes(a.dia) && pIds.includes(a.participant_id)));
      return [...filtered, ...allRecords, ...reactivationRecords];
    });

    // Update participant final status
    if (isDropoutAttendance(status)) {
      participants
        .filter(p => pIds.includes(p.id))
        .forEach((participant) => {
          void persistParticipant({ ...participant, estado_final: 'Desistió' }).catch((error) => {
            console.error('Error persisting bulk participant desertion:', error);
          });
        });
      setParticipants(prev => prev.map(p => {
        if (pIds.includes(p.id)) return { ...p, estado_final: 'Desistió' };
        return p;
      }));
    } else if (reactivatedParticipantIds.size > 0) {
      setParticipants(prev => prev.map((participant) => {
        if (
          !reactivatedParticipantIds.has(participant.id) ||
          !isDropoutAttendanceStatus(participant.estado_final)
        ) return participant;
        const hasRemainingDropout = attendance.some((record) =>
          record.training_session_id === sId &&
          record.participant_id === participant.id &&
          record.dia < dia &&
          isDropoutAttendanceStatus(record.estado_asistencia),
        );
        if (hasRemainingDropout) return participant;
        const { motivo_desercion: _motivoDesercion, ...activeParticipant } = participant;
        return { ...activeParticipant, estado_final: 'En formación' };
      }));
    }

    addAuditLog(
      'Marcado masivo de asistencia',
      'Control de asistencia',
      `Se aplicó asistencia masiva (${status}) para ${pIds.length} participantes en el Día ${dia}.`,
      sess?.campaña,
      sess?.nombre_generacion
    );
  };

  const handleUpdateParticipantOutcome = (
    pId: string, 
    outcome: 'Marcar' | 'Apto' | 'No apto', 
    comment: string, 
    reason: string,
    evaluationScore?: number,
    evaluationObservation = ''
  ) => {
    const part = participants.find(p => p.id === pId);
    if (!part) return;
    const sess = sessions.find(s => s.id === part.training_session_id);
    if (!sess || !activeUser) return;
    const canEditScore = activeUser.rol === 'Administrador' ||
      (['Formador', 'Analista'].includes(activeUser.rol) && isSessionInitialTrainer(sess, activeUser.id));
    const canEditOutcome = activeUser.rol === 'Administrador' ||
      (['Formador', 'Analista'].includes(activeUser.rol) &&
        (sess.training_model === 'split_ojt' && attendancePhase === 'initial'
          ? isSessionInitialTrainer(sess, activeUser.id)
          : isSessionOjtTrainer(sess, activeUser.id)));
    const evaluationRequested = evaluationScore !== undefined || evaluationObservation.trim().length > 0;
    const nextParticipant: Participant = {
      ...part,
      resultado_formacion: canEditOutcome && (sess.training_model !== 'split_ojt' || attendancePhase === 'initial') ? outcome : part.resultado_formacion,
      resultado_formacion_ojt: canEditOutcome && sess.training_model === 'split_ojt' && attendancePhase === 'ojt' ? outcome : part.resultado_formacion_ojt,
      comentario_aptitud: canEditOutcome && attendancePhase !== 'ojt' ? (outcome === 'Apto' ? comment : '') : part.comentario_aptitud,
      motivo_no_apt: canEditOutcome && attendancePhase !== 'ojt' ? (outcome === 'No apto' ? reason : '') : part.motivo_no_apt,
      comentario_aptitud_ojt: canEditOutcome && attendancePhase === 'ojt' ? (outcome === 'Apto' ? comment : '') : part.comentario_aptitud_ojt,
      motivo_no_apt_ojt: canEditOutcome && attendancePhase === 'ojt' ? (outcome === 'No apto' ? reason : '') : part.motivo_no_apt_ojt,
      evaluacion_nota: canEditScore && evaluationRequested ? evaluationScore ?? null : part.evaluacion_nota,
      observacion_evaluacion: canEditScore && evaluationRequested ? evaluationObservation : part.observacion_evaluacion,
      estado_final: canEditOutcome && (sess.training_model !== 'split_ojt' || isInitialOnlyCampaign(sess.campaña) || attendancePhase === 'ojt')
        ? (outcome === 'Apto'
          ? (sess.training_model !== 'split_ojt' || isInitialOnlyCampaign(sess.campaña) || attendance.some((record) => record.participant_id === pId && record.dia === 10 && isPresentAttendance(record.estado_asistencia))
            ? 'Pendiente de alta' : 'En formación')
          : (outcome === 'No apto' ? 'Completó capacitación' : part.estado_final))
        : part.estado_final,
    };
    void (async () => {
      try {
        await persistParticipant(nextParticipant);
        await refreshSurveyProgress();
      } catch (error) {
        console.error('Error persisting participant outcome or syncing survey:', error);
        alert(error instanceof Error ? error.message : 'No se pudo guardar el resultado de formación.');
      }
    })();

    setParticipants(prev => prev.map(p => {
      if (p.id === pId) {
        return nextParticipant;
      }
      return p;
    }));

    addAuditLog(
      'Actualización de resultado formación',
      'Control de asistencia',
      `Se actualizó el resultado de formación de ${part.nombres} ${part.apellidos} a "${outcome}". ${outcome === 'Apto' ? 'Comentario: ' + comment : (outcome === 'No apto' ? 'Motivo: ' + reason : '')}`,
      sess?.campaña,
      sess?.nombre_generacion,
      pId,
      `${part.nombres} ${part.apellidos}`,
      part.resultado_formacion,
      outcome
    );
  };

  const handleUpdateParticipantDetails = async (updatedParticipant: Participant, edit?: { documentChanged: boolean }) => {
    const previous = participantsRef.current.find((participant) => participant.id === updatedParticipant.id);
    const mergedParticipant: Participant = {
      ...(previous || updatedParticipant),
      ...updatedParticipant,
      cv_file_name: updatedParticipant.cv_file_name || previous?.cv_file_name,
      cv_file_path: updatedParticipant.cv_file_path || previous?.cv_file_path,
      cv_content_type: updatedParticipant.cv_content_type || previous?.cv_content_type,
      cv_uploaded_at: updatedParticipant.cv_uploaded_at || previous?.cv_uploaded_at,
      cv_uploaded_by: updatedParticipant.cv_uploaded_by || previous?.cv_uploaded_by,
    };
    const session = sessions.find((item) => item.id === mergedParticipant.training_session_id);

    participantSavePending.current = true;
    try {
      let savedParticipant = mergedParticipant;
      if (activeUser?.rol === 'Reclutador' && edit) {
        ({ participant: savedParticipant } = await persistRecruiterParticipantDetails(mergedParticipant, edit.documentChanged));
      } else {
        await persistParticipant(mergedParticipant);
      }
      setParticipants((current) =>
        current.map((participant) => participant.id === savedParticipant.id ? { ...participant, ...savedParticipant } : participant));
      if (previous?.dni !== savedParticipant.dni) {
        setResponses((current) => current.map((response) => response.participant_id === mergedParticipant.id
          ? { ...response, dni: savedParticipant.dni } : response));
        void refreshSurveyProgress().catch((error) => console.error('Error syncing corrected document:', error));
      }
    } catch (error) {
      console.error('Error persisting participant details:', error);
      alert(error instanceof Error ? error.message : 'No se pudo guardar los datos del postulante.');
      throw error;
    } finally {
      participantSavePending.current = false;
    }

    addAuditLog(
      'Actualizacion de datos del postulante',
      'Control de asistencia',
      `Se actualizaron datos del postulante ${mergedParticipant.nombres} ${mergedParticipant.apellidos}.`,
      session?.campaña,
      session?.nombre_generacion,
      mergedParticipant.id,
      `${mergedParticipant.nombres} ${mergedParticipant.apellidos}`,
      previous ? `${previous.nombres} ${previous.apellidos}` : undefined,
      `${mergedParticipant.nombres} ${mergedParticipant.apellidos}`,
    );
  };

  const handleDeleteParticipant = (participantId: string) => {
    if (!activeUser || activeUser.rol !== 'Administrador') {
      alert('Solo el Administrador puede eliminar postulantes.');
      return;
    }
    const participant = participants.find((item) => item.id === participantId);
    if (!participant) return;
    const session = sessions.find((item) => item.id === participant.training_session_id);
    if (!confirm('¿Está seguro de eliminar este postulante? Esta acción afectará la información relacionada al registro.')) {
      return;
    }

    setParticipants((current) => current.filter((item) => item.id !== participantId));
    setAttendance((current) => current.filter((item) => item.participant_id !== participantId));
    setConfirmations((current) => current.filter((item) => item.participant_id !== participantId));
    setResponses((current) => current.filter((item) => item.participant_id !== participantId));

    void deleteParticipantRemote(participantId).catch((error) => {
      console.error('Error deleting participant:', error);
      alert(error instanceof Error ? error.message : 'No se pudo eliminar el postulante.');
      setPlatformReloadKey((value) => value + 1);
    });

    addAuditLog(
      'Eliminación de postulante',
      'Control de asistencia',
      `El administrador eliminó al postulante ${participant.nombres} ${participant.apellidos}.`,
      session?.campaña,
      session?.nombre_generacion,
      participant.id,
      `${participant.nombres} ${participant.apellidos}`,
    );
  };

  // 5. Create Reopen Request
  const handleRequestReopen = async (req: Omit<AttendanceReopenRequest, 'id' | 'formador_id' | 'formador_nombre' | 'estado' | 'fecha_solicitud'>) => {
    if (!activeUser) throw new Error('No se pudo identificar al usuario activo.');

    const newReq: AttendanceReopenRequest = {
      ...req,
      id: `req-${Math.random().toString(36).substring(2, 11)}`,
      formador_id: activeUser.id,
      formador_nombre: activeUser.nombre,
      estado: 'pendiente',
      fecha_solicitud: new Date().toISOString()
    };

    let savedRequest = newReq;
    try {
      savedRequest = (await persistReopenRequest(newReq)).request;
    } catch (error) {
      console.error('Error persisting reopen request:', error);
      alert(error instanceof Error ? error.message : 'No se pudo enviar la solicitud de reapertura.');
      throw error;
    }
    setReopens(prev => prev.some(item => item.id === savedRequest.id) ? prev : [savedRequest, ...prev]);

    addAuditLog(
      'Solicitud de reapertura',
      'Control de asistencia',
      `El formador ${activeUser.nombre} solicitó reapertura para el Día ${req.dia_capacitacion} de la generación "${req.generacion}".`,
      req.campaña,
      req.generacion
    );
  };

  // 6. Approve Reopen Request
  const handleApproveRequest = async (reqId: string, adminName: string) => {
    const req = reopens.find(r => r.id === reqId);
    if (!req) return;

    // Set enabled_until to end of current day (23:59:59)
    const limit = new Date();
    limit.setHours(23, 59, 59, 999);

    const updatedReq: AttendanceReopenRequest = {
      ...req,
      estado: 'aprobada',
      aprobado_por: adminName,
      fecha_respuesta: new Date().toISOString(),
      habilitado_hasta: limit.toISOString()
    };
    let savedRequest: AttendanceReopenRequest;
    try {
      savedRequest = (await persistReopenRequest(updatedReq)).request;
    } catch (error) {
      console.error('Error approving reopen request:', error);
      alert(error instanceof Error ? error.message : 'No se pudo aprobar la solicitud de reapertura.');
      throw error;
    }

    setReopens(prev => prev.map(r => {
      if (r.id === reqId) return savedRequest;
      return r;
    }));

    addAuditLog(
      'Aprobación de reapertura',
      'Reaperturas de asistencia',
      `El administrador ${adminName} aprobó la reapertura del Día ${req.dia_capacitacion} para ${req.formador_nombre}.`,
      req.campaña,
      req.generacion
    );
  };

  // 7. Reject Reopen Request
  const handleRejectRequest = async (reqId: string, adminName: string, reason: string) => {
    const req = reopens.find(r => r.id === reqId);
    if (!req) return;

    const updatedReq: AttendanceReopenRequest = {
      ...req,
      estado: 'rechazada',
      aprobado_por: adminName,
      fecha_respuesta: new Date().toISOString(),
      comentario_respuesta: reason
    };
    let savedRequest: AttendanceReopenRequest;
    try {
      savedRequest = (await persistReopenRequest(updatedReq)).request;
    } catch (error) {
      console.error('Error rejecting reopen request:', error);
      alert(error instanceof Error ? error.message : 'No se pudo rechazar la solicitud de reapertura.');
      throw error;
    }

    setReopens(prev => prev.map(r => {
      if (r.id === reqId) return savedRequest;
      return r;
    }));

    addAuditLog(
      'Rechazo de reapertura',
      'Reaperturas de asistencia',
      `El administrador ${adminName} rechazó la reapertura del Día ${req.dia_capacitacion} para ${req.formador_nombre}. Motivo: ${reason}`,
      req.campaña,
      req.generacion
    );
  };

  // 8. Confirm Operation Alta
  const handleSaveConfirmation = (conf: Omit<OperationConfirmation, 'id' | 'fecha_registro'>) => {
    const pId = conf.participant_id;
    const part = participants.find(p => p.id === pId);
    const sess = sessions.find(s => s.id === conf.training_session_id);

    const existingIdx = confirmations.findIndex(c => c.participant_id === pId);

    const confirmationObj: OperationConfirmation = {
      ...conf,
      id: existingIdx !== -1 ? confirmations[existingIdx].id : `conf-${Math.random().toString(36).substring(2, 11)}`,
      fecha_registro: new Date().toISOString()
    };
    void (async () => {
      try {
        await persistConfirmation(confirmationObj);
        await refreshSurveyProgress();
      } catch (error) {
        console.error('Error persisting confirmation or syncing survey:', error);
        alert(error instanceof Error ? error.message : 'No se pudo guardar el alta.');
      }
    })();

    if (existingIdx !== -1) {
      setConfirmations(prev => {
        const copy = [...prev];
        copy[existingIdx] = confirmationObj;
        return copy;
      });
    } else {
      setConfirmations(prev => [...prev, confirmationObj]);
    }

    // Update participant final state mapping
    const nextEstadoFinal =
      conf.estado_alta === 'Alta confirmada' ? 'Alta confirmada' :
      conf.estado_alta === 'No alta' ? 'Completó capacitación' : 'Pendiente de alta';
    setParticipants(prev => prev.map(p => {
      if (p.id === pId) return {
        ...p,
        estado_final: nextEstadoFinal,
        estado_alta: conf.estado_alta
      };
      return p;
    }));
    addAuditLog(
      'Confirmación de alta',
      'Confirmación de altas',
      `Se registró estado de alta operativa como "${conf.estado_alta}" para ${part ? part.nombres + ' ' + part.apellidos : pId}.`,
      sess?.campaña,
      sess?.nombre_generacion,
      pId,
      part ? `${part.nombres} ${part.apellidos}` : undefined,
      undefined,
      conf.estado_alta,
      conf.observacion
    );
  };

  // 8b. Delete Operation Alta (Logical deletion)
  const handleDeleteConfirmation = (confId: string) => {
    const conf = confirmations.find(c => c.id === confId);
    if (!conf) return;

    const pId = conf.participant_id;
    const part = participants.find(p => p.id === pId);
    const sess = sessions.find(s => s.id === conf.training_session_id);

    // Update confirmation status to 'Eliminada' and mark isDeleted
    const deletedConfirmation: OperationConfirmation = {
      ...conf,
      estado_alta: 'Eliminada',
      isDeleted: true,
      deletedAt: formatPeruDate(getEffectivePeruTime()),
      deletedBy: activeUser?.id || ''
    };
    void persistConfirmation(deletedConfirmation).catch((error) => {
      console.error('Error persisting deleted confirmation:', error);
      alert(error instanceof Error ? error.message : 'No se pudo eliminar el alta.');
    });
    setConfirmations(prev => prev.map(c => c.id === confId ? deletedConfirmation : c));

    // Update participant's estado_final to 'Pendiente de alta'
    setParticipants(prev => prev.map(p => {
      if (p.id === pId) {
        return {
          ...p,
          estado_final: 'Pendiente de alta',
          estado_alta: 'Pendiente de alta'
        };
      }
      return p;
    }));
    if (part) {
      void persistParticipant({
        ...part,
        estado_final: 'Pendiente de alta',
        estado_alta: 'Pendiente de alta',
      }).catch((error) => {
        console.error('Error persisting participant after deleted alta:', error);
        alert(error instanceof Error ? error.message : 'No se pudo actualizar el participante.');
      });
    }

    addAuditLog(
      'Administrador elimina alta',
      'Confirmación de altas',
      `El administrador eliminó lógicamente el alta de ${part ? part.nombres + ' ' + part.apellidos : pId}.`,
      sess?.campaña,
      sess?.nombre_generacion,
      pId,
      part ? `${part.nombres} ${part.apellidos}` : undefined,
      conf.estado_alta,
      'Eliminada'
    );
  };

  // 9. Create/Edit User
  const handleAddUser = async (newUser: Omit<User, 'id' | 'fecha_creacion' | 'correo'> & { correo?: string }) => {
    if (activeUser?.rol !== 'Administrador') {
      alert('No tienes permisos para crear usuarios.');
      return;
    }

    if (!newUser.password) {
      alert('Se requiere una contraseña temporal para crear el usuario.');
      return;
    }

    const userObj = await createPlatformUser({
      nombre: newUser.nombre,
      usuario: newUser.usuario,
      password: newUser.password,
      rol: newUser.rol,
      estado: newUser.estado,
      areas: newUser.areas,
      module_access: newUser.module_access,
      module_view_only: newUser.module_view_only,
      correo: newUser.correo || '',
    });

    setUsers(prev => [...prev, userObj]);

    addAuditLog(
      'Creación de usuario',
      'Gestión de usuarios',
      `Se creó el usuario de sistema "${newUser.nombre}" con rol ${newUser.rol}.`
    );

    if (newUser.rol === 'Coordinador') {
      addAuditLog(
        'Usuario creado con rol Coordinador',
        'Gestión de usuarios',
        `Se creó el usuario de sistema "${newUser.nombre}" con rol Coordinador.`
      );
    } else if (newUser.rol === 'Sistemas') {
      addAuditLog(
        'Usuario creado con rol Sistemas',
        'Gestión de usuarios',
        `Se creó el usuario de sistema "${newUser.nombre}" con rol Sistemas.`
      );
    }
  };

  const handleUpdateUser = async (id: string, updatedUser: Partial<User>) => {
    const prevUser = users.find(u => u.id === id);
    if (!prevUser) return;

    const { password: _password, ...profileUpdate } = updatedUser;
    await updatePlatformUser(id, profileUpdate);

    setUsers(prev => prev.map(u => {
      if (u.id === id) return { ...u, ...profileUpdate };
      return u;
    }));
    setActiveUser((current) => current?.id === id ? { ...current, ...profileUpdate } : current);

    let actionName = 'Modificación de usuario';
    let detailMsg = `Se modificó la cuenta del usuario de sistema "${prevUser.nombre}".`;

    if (updatedUser.estado !== undefined && updatedUser.estado !== prevUser.estado) {
      if (updatedUser.estado === 'Inactivo') {
        actionName = 'Usuario desactivado';
        detailMsg = `Se desactivó la cuenta del usuario de sistema "${prevUser.nombre}".`;
      } else {
        actionName = 'Usuario reactivado';
        detailMsg = `Se reactivó la cuenta del usuario de sistema "${prevUser.nombre}".`;
      }
    }

    addAuditLog(
      actionName,
      'Gestión de usuarios',
      detailMsg,
      undefined,
      undefined,
      undefined,
      undefined,
      JSON.stringify(prevUser),
      JSON.stringify({ ...prevUser, ...profileUpdate })
    );
  };

  const handleDeleteUser = (id: string) => {
    const userToDelete = users.find(u => u.id === id);
    if (!userToDelete) return;

    if (activeUser?.rol !== 'Administrador') {
      alert('No tienes permisos para eliminar usuarios.');
      addAuditLog(
        'Intento de eliminar usuario sin permiso',
        'Usuarios FDR',
        `El usuario "${activeUser?.nombre}" con rol "${activeUser?.rol}" intentó eliminar al usuario "${userToDelete.nombre}", pero fue bloqueado por falta de permisos.`
      );
      return;
    }

    const activeAdmins = users.filter(
      u => u.rol === 'Administrador' && u.estado === 'Activo'
    );

    if (
      userToDelete.rol === 'Administrador' &&
      userToDelete.estado === 'Activo' &&
      activeAdmins.length <= 1
    ) {
      alert('No puedes eliminar el único usuario administrador activo de la plataforma.');
      addAuditLog(
        'Intento de eliminar el único administrador activo',
        'Usuarios FDR',
        `El administrador "${activeUser?.nombre}" intentó eliminar al usuario administrador "${userToDelete.nombre}", pero fue bloqueado por ser el único administrador activo.`
      );
      return;
    }

    deactivatePlatformUser(id).catch(error => {
      console.error('Error deactivating user in Firestore:', error);
    });

    setUsers(prev => prev.filter(u => u.id !== id));

    addAuditLog(
      'Eliminación de usuario',
      'Usuarios FDR',
      `${activeUser?.nombre} eliminó al usuario ${userToDelete.usuario} el ${formatPeruDate(getEffectivePeruTime())}.`
    );
  };

  const handleResetUserPassword = async (user: User, newPassword: string) => {
    try {
      await changeUserPasswordByAdmin(user.id, newPassword);
      setUsers(prev =>
        prev.map(item =>
          item.id === user.id
            ? { ...item, requiere_cambio_password: true }
            : item,
        ),
      );
      alert(`Se actualizo la contrasena temporal de ${user.usuario}.`);
      addAuditLog(
        'Cambio de contrasena temporal',
        'Gestion de usuarios',
        `Se actualizo la contrasena temporal para "${user.nombre}".`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'No se pudo cambiar la contrasena temporal.';
      alert(message);
      throw new Error(message);
    }
  };

  const handleAppendParticipants = (
    sessionId: string,
    newParticipants: Omit<Participant, 'id'>[],
  ) => {
    const session = sessions.find((item) => item.id === sessionId);
    if (!session || !activeUser) return;
    const sessionParticipants = participants.filter(
      (participant) => participant.training_session_id === sessionId,
    );
    const created = newParticipants.map((participant) => {
      const existing = sessionParticipants.find(
        (item) => item.dni.trim() === participant.dni.trim(),
      );
      return {
        ...(existing || {}),
        ...participant,
        id: existing?.id || `p-${Math.random().toString(36).substring(2, 11)}`,
        training_session_id: sessionId,
      };
    });
    const newIds = new Set(
      created
        .filter((participant) => !sessionParticipants.some((item) => item.id === participant.id))
        .map((participant) => participant.id),
    );
    const sessionTrainingDays = getTrainingDays(session);
    const createdAttendance = created.filter((participant) => newIds.has(participant.id)).flatMap((participant) =>
      sessionTrainingDays.map((day) => {
        return {
          id: `att-${Math.random().toString(36).substring(2, 11)}`,
          participant_id: participant.id,
          training_session_id: sessionId,
          dia: day,
          fecha: getSessionDayDate(session, day),
          estado_asistencia: 'Seleccionar' as AttendanceStatus,
          registrado_por: activeUser.id,
          fecha_registro: new Date().toISOString(),
        };
      }),
    );

    setParticipants((current) => {
      const updatedIds = new Set(created.map((participant) => participant.id));
      return [
        ...current.filter((participant) => !updatedIds.has(participant.id)),
        ...created,
      ];
    });
    setAttendance((current) => [...current, ...createdAttendance]);
    void appendTrainingParticipants(sessionId, created, createdAttendance).catch((error) => {
      console.error('Error appending participants:', error);
      alert(error instanceof Error ? error.message : 'No se pudieron agregar los participantes.');
    });
    addAuditLog(
      'Carga incremental de participantes',
      'Carga de participantes',
      `${activeUser.nombre} agregó o actualizó ${created.length} participantes en "${session.generation_code || session.nombre_generacion}".`,
      session.campaña,
      session.generation_code || session.nombre_generacion,
    );
  };

  const handleAttemptLockedEdit = (sessionName: string, campaign: string, day: number) => {
    const isReadOnly = !permissions[activeUser?.rol || 'Formador']?.canEditAttendance;
    if (isReadOnly) {
      addAuditLog(
        'Intento de edición bloqueado por rol solo lectura',
        'Control de asistencia',
        `El usuario "${activeUser?.nombre}" con rol solo lectura "${activeUser?.rol}" intentó modificar la asistencia para el Día ${day}. El intento fue bloqueado.`,
        campaign,
        sessionName
      );
    } else {
      addAuditLog(
        'Intento de edición fuera de horario por Formador',
        'Control de asistencia',
        `El formador "${activeUser?.nombre}" intentó registrar o modificar asistencia fuera de horario (bloqueado) para el Día ${day}.`,
        campaign,
        sessionName
      );
    }
  };

  // --- Views Router Handler ---
  const handleViewAttendance = (sessionId: string, phase: 'initial' | 'ojt' = 'initial') => {
    setSelectedSessionId(sessionId);
    setAttendancePhase('initial');
    setCurrentView('asistencia');
  };

  const handleAssignOjt = async (sessionId: string) => {
    const saved = await assignOjt(sessionId);
    setSessions((current) => current.map((item) => item.id === sessionId ? saved.session : item));
    setOjtModules((current) => [saved.module, ...current.filter((item) => item.id !== saved.module.id)]);
    setAttendance((current) => {
      const savedIds = new Set(saved.attendance.map((record) => record.id));
      return [...current.filter((record) => !savedIds.has(record.id)), ...saved.attendance];
    });
  };

  const handleUpdateOjtModule = async (moduleId: string, changes: Partial<OjtModule>) => {
    const saved = await updateOjtModule(moduleId, changes);
    setOjtModules((current) => current.map((item) => item.id === moduleId ? saved.module : item));
  };

  const handleDeleteOjtModule = async (moduleId: string) => {
    await deleteOjtModule(moduleId);
    setOjtModules((current) => current.filter((item) => item.id !== moduleId));
    setSessions((current) => current.map((item) => item.ojt_module_id === moduleId ? { ...item, ojt_module_id: undefined } : item));
  };

  const activeSession = sessions.find(s => s.id === selectedSessionId);

  // Extract list of unique trainers and recruiters
  const trainersList = users.filter(u =>
    u.estado === 'Activo' && (u.rol === 'Formador' ||
      (u.rol === 'Analista' && u.module_access?.includes('formacion:asistencia'))));
  const recruitersList = users.filter(
    u => ['Reclutador', 'Analista'].includes(u.rol) && u.estado === 'Activo',
  );

  // --- Public Satisfaction Survey Router Render Interceptor ---
  if (urlView === 'survey') {
    return (
      <PublicSurveyForm
        surveys={surveys}
        sessions={sessions}
        participants={participants}
        responses={responses}
        attendance={attendance}
        surveyToken={urlToken}
        onAddResponse={(resp) => {
          setResponses(prev => [resp, ...prev]);
        }}
        onAuditLog={(accion, modulo, detalle, campaña, generacion, partId, partName, prevVal, newVal, comment, forcedUser) => {
          const logId = `l-${Math.random().toString(36).substring(2, 11)}`;
          const logObj = {
            id: logId,
            usuario_id: forcedUser?.id || 'ejecutivo-publico',
            usuario_nombre: forcedUser?.nombre || 'Ejecutivo Público',
            usuario_rol: (forcedUser?.rol || 'Ejecutivo') as any,
            accion,
            modulo,
            detalle,
            fecha: new Date().toISOString(),
            campaña,
            generacion,
            participante_id: partId,
            participante_nombre: partName
          };
          setLogs(prev => [logObj, ...prev]);
        }}
        onClosePublicSurvey={() => {
          window.history.pushState({}, '', window.location.pathname);
          setUrlView(null);
          setUrlToken(null);
        }}
      />
    );
  }

  if (authChecking) {
    return (
      <div className="min-h-screen bg-transparent flex items-center justify-center font-sans">
        <div className="glass-card rounded-2xl px-5 py-4 text-xs font-bold text-slate-600">
          Verificando sesión...
        </div>
      </div>
    );
  }

  const canRenderCurrentView = activeUser ? (
    (currentView === 'seleccion' && userHasAreaAccess(activeUser, 'seleccion')) ||
    (currentView === 'dashboard' && (permissions[activeUser.rol]?.canViewDashboard || userHasModuleAccess(activeUser, 'formacion', 'dashboard'))) ||
    (currentView === 'capacitaciones' && userHasModuleAccess(activeUser, 'formacion', 'capacitaciones')) ||
    (currentView === 'asistencia' && userHasModuleAccess(activeUser, 'formacion', 'asistencia')) ||
    (currentView === 'altas' && userHasModuleAccess(activeUser, 'formacion', 'altas')) ||
    (currentView === 'reaperturas' && userHasModuleAccess(activeUser, 'formacion', 'reaperturas')) ||
    (currentView === 'usuarios' && userHasModuleAccess(activeUser, 'administrador', 'usuarios')) ||
    (currentView === 'reportes' && (
      userHasModuleAccess(activeUser, 'formacion', 'reportes') ||
      userHasModuleAccess(activeUser, 'administrador', 'reportes')
    )) ||
    (currentView === 'auditoria' && userHasModuleAccess(activeUser, 'administrador', 'auditoria')) ||
    (currentView === 'encuestas' && userHasModuleAccess(activeUser, 'formacion', 'encuestas')) ||
    (currentView === 'certificacion' && userHasModuleAccess(activeUser, 'formacion', 'certificacion')) ||
    (currentView === 'variables' && userHasModuleAccess(activeUser, 'formacion', 'variables')) ||
    (currentView === 'rotacion' && userHasModuleAccess(activeUser, 'formacion', 'rotacion')) ||
    (currentView === 'prospectos' && userHasModuleAccess(activeUser, 'formacion', 'prospectos')) ||
    (currentView.startsWith('comercial-') && userHasAreaAccess(activeUser, 'comercial'))
  ) : false;

  return (
    <div className="min-h-screen bg-transparent flex flex-col font-sans relative" id="root-app">
      
      {/* Soft brand background */}
      <div className="fixed inset-0 -z-10 overflow-hidden pointer-events-none">
        <div className="absolute inset-0 bg-[linear-gradient(180deg,#ffffff_0%,#f8fafc_52%,#eef2ff_100%)]"></div>
        <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-fuchsia-500 via-violet-600 to-blue-600"></div>
        <div className="absolute inset-x-10 top-24 h-px bg-gradient-to-r from-transparent via-violet-300/40 to-transparent"></div>
      </div>
      
      {/* 1. AUTHENTICATED OR NOT ROUTING */}
      {!activeUser ? (
        /* LOGIN PANEL GRID */
        <div className="min-h-screen grid grid-cols-1 lg:grid-cols-12 relative overflow-hidden bg-slate-950" id="login-layout">
          <video
            ref={loginVideoRef}
            src={loginBackgroundVideo}
            className="login-bg-video absolute inset-0 h-full w-full object-cover"
            autoPlay
            muted
            playsInline
            preload="auto"
	            onEnded={(event) => {
	              event.currentTarget.pause();
	            }}
	          />

	          <div className="hidden lg:block lg:col-span-7"></div>

          {/* Login Panel */}
          <div className="lg:col-span-5 flex items-center justify-center px-4 py-6 sm:p-12 relative z-10">
            <div className="login-card w-full space-y-7 bg-white/94 backdrop-blur-md border border-white/80 p-6 sm:p-8 rounded-3xl shadow-xl shadow-slate-900/12">
              <div className="flex justify-center">
                <BrandLogo width={190} height={64} className="max-w-full" />
              </div>

              <div className="text-center lg:text-left">
                <h2 className="text-slate-800 text-2xl font-black tracking-tight">Iniciar Sesión</h2>
              </div>

              {/* Login Form */}
              <form onSubmit={handleLogin} className="space-y-4">
                {loginError && (
                  <div className="bg-rose-50 border border-rose-200 text-rose-800 p-3 rounded-xl text-xs font-semibold flex items-center gap-2">
                    <AlertTriangle className="w-4.5 h-4.5 shrink-0 animate-bounce" />
                    <span>{loginError}</span>
                  </div>
                )}

                <div className="space-y-1">
                  <label className="text-xs font-bold text-slate-600 block">Usuario</label>
                  <input
                    type="text"
                    required
                    value={loginUser}
                    onChange={(e) => setLoginUser(e.target.value)}
                    placeholder="Ingrese su usuario..."
                    className="w-full glass-input rounded-xl px-3.5 py-2.5 text-sm text-slate-800 outline-hidden font-medium"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-bold text-slate-600 block">Contraseña</label>
                  <input
                    type="password"
                    required
                    value={loginPass}
                    onChange={(e) => setLoginPass(e.target.value)}
                    placeholder="Ingrese su contraseña..."
                    className="w-full glass-input rounded-xl px-3.5 py-2.5 text-sm text-slate-800 outline-hidden font-medium"
                  />
                </div>

                <button
                  type="submit"
                  className="w-full bg-gradient-to-r from-fuchsia-600 via-purple-600 to-indigo-600 hover:opacity-90 active:scale-[0.98] text-white font-bold text-sm rounded-xl py-3 shadow-md hover:shadow-lg transition-all cursor-pointer"
                >
                  Ingresar
                </button>
              </form>
            </div>
          </div>
        </div>
      ) : (
        /* MAIN APPLICATION LAYOUT */
        <div className="min-h-screen flex flex-col lg:flex-row" id="app-layout">
          
          {/* Sidebar */}
          <aside className="w-full lg:w-[360px] bg-white border-r border-slate-200 text-slate-700 shrink-0 shadow-sm">
            <div className="flex h-full min-h-0 lg:min-h-screen">
              <div className="w-24 bg-slate-950 text-white flex flex-col items-center py-4 gap-4">
                <div className="w-14 h-14 rounded-2xl bg-white flex items-center justify-center shadow-sm overflow-hidden">
                  <div className="w-12 h-12 overflow-hidden flex items-center justify-start">
                    <BrandLogo width={144} height={48} className="max-w-none object-left" />
                  </div>
                </div>
                <div className="flex-1 w-full px-2 space-y-2">
                  {userHasAreaAccess(activeUser, 'seleccion') && (
                    <button
                      onClick={() => { setCurrentView('seleccion'); setSelectionView(getSelectionViewForUser(activeUser)); setSelectedSessionId(null); }}
                      className={`group w-full rounded-2xl px-2 py-3 flex flex-col items-center gap-1 text-[10px] font-black transition ${
                        currentView === 'seleccion' ? 'bg-white text-slate-950 shadow-lg' : 'text-white/65 hover:bg-white/10 hover:text-white'
                      }`}
                      title="Selección"
                    >
                      <BriefcaseBusiness className="w-5 h-5" />
                      <span>Selección</span>
                    </button>
                  )}
                  {userHasAreaAccess(activeUser, 'formacion') && (
                    <button
                      onClick={() => {
                        setCurrentView(getFormationViewForUser(activeUser));
                        setSelectedSessionId(null);
                      }}
                      className={`group w-full rounded-2xl px-2 py-3 flex flex-col items-center gap-1 text-[10px] font-black transition ${
                        currentView !== 'seleccion' && !currentView.startsWith('comercial-') && !(['usuarios', 'reportes', 'auditoria'].includes(currentView) && userHasAreaAccess(activeUser, 'administrador')) ? 'bg-white text-slate-950 shadow-lg' : 'text-white/65 hover:bg-white/10 hover:text-white'
                      }`}
                      title="Formación"
                    >
                      <BookOpen className="w-5 h-5" />
                      <span>Formación</span>
                    </button>
                  )}
                  {userHasAreaAccess(activeUser, 'comercial') && (
                    <button
                      onClick={() => { setCurrentView(getCommercialViewForUser(activeUser)); setSelectedSessionId(null); }}
                      className={`group w-full rounded-2xl px-2 py-3 flex flex-col items-center gap-1 text-[10px] font-black transition ${
                        currentView.startsWith('comercial-') ? 'bg-white text-slate-950 shadow-lg' : 'text-white/65 hover:bg-white/10 hover:text-white'
                      }`}
                      title="Gestión Comercial"
                    >
                      <Handshake className="w-5 h-5" />
                      <span>Comercial</span>
                    </button>
                  )}
                  {userHasAreaAccess(activeUser, 'administrador') && (
                    <button
                      onClick={() => { setCurrentView(getAdminViewForUser(activeUser)); setSelectedSessionId(null); }}
                      className={`group w-full rounded-2xl px-2 py-3 flex flex-col items-center gap-1 text-[10px] font-black transition ${
                        ['usuarios', 'reportes', 'auditoria'].includes(currentView) ? 'bg-white text-slate-950 shadow-lg' : 'text-white/65 hover:bg-white/10 hover:text-white'
                      }`}
                      title="Administrador"
                    >
                      <Settings className="w-5 h-5" />
                      <span>Admin</span>
                    </button>
                  )}
                </div>
                <button
                  onClick={handleLogout}
                  className="w-12 h-12 rounded-2xl bg-white/10 hover:bg-rose-500/90 text-white flex items-center justify-center transition"
                  title="Cerrar sesión"
                >
                  <LogOut className="w-5 h-5" />
                </button>
              </div>

              <div className="flex-1 min-w-0 bg-white flex flex-col">
                <div className="p-5 border-b border-slate-200">
                  <div className="flex justify-between items-start gap-3">
                    <div className="min-w-0">
                      <p className="text-[10px] font-black uppercase tracking-widest text-fuchsia-600">
                        {currentView === 'seleccion'
                          ? 'Módulo Selección'
                          : currentView.startsWith('comercial-')
                            ? 'Gestión Comercial'
                          : ['usuarios', 'reportes', 'auditoria'].includes(currentView) && userHasAreaAccess(activeUser, 'administrador')
                            ? 'Módulo Administrador'
                            : 'Módulo Formación'}
                      </p>
                      <h2 className="mt-1 text-lg font-black text-slate-950 truncate">
                        {currentView === 'seleccion'
                          ? 'Selección Masiva'
                          : currentView.startsWith('comercial-')
                            ? 'Gestión Comercial'
                          : ['usuarios', 'reportes', 'auditoria'].includes(currentView) && userHasAreaAccess(activeUser, 'administrador')
                            ? 'Administración'
                            : 'Formación y Desarrollo'}
                      </h2>
                    </div>
                    <span className="bg-slate-50 text-[10px] text-slate-500 px-2 py-0.5 rounded font-mono font-bold border border-slate-200">v1.1</span>
                  </div>
                </div>

                <div className="p-4 border-b border-slate-200 bg-slate-50/75 flex items-center gap-3">
                  <div className="bg-gradient-to-r from-indigo-600 to-violet-600 w-10 h-10 rounded-xl flex items-center justify-center font-bold text-white text-sm shadow-sm">
                    {activeUser.nombre.substring(0, 2).toUpperCase()}
                  </div>
                  <div className="truncate text-xs">
                    <p className="font-bold text-slate-900 truncate">{activeUser.nombre}</p>
                    <p className="text-[10px] text-slate-500 truncate mt-0.5">{activeUser.rol}</p>
                  </div>
                </div>

                <nav className="flex-1 p-4 space-y-5 overflow-y-auto" id="sidebar-nav">
                  {(() => {
                    const inSelection = currentView === 'seleccion' && userHasAreaAccess(activeUser, 'seleccion');
                    const inAdmin = ['usuarios', 'reportes', 'auditoria'].includes(currentView) && userHasAreaAccess(activeUser, 'administrador');
                    const inCommercial = currentView.startsWith('comercial-') && userHasAreaAccess(activeUser, 'comercial');
                    const activeArea: UserArea = inSelection ? 'seleccion' : inAdmin ? 'administrador' : inCommercial ? 'comercial' : 'formacion';
                    const selectionGroups = [
                      { title: 'Monitoreo', items: [['dashboard', 'Dashboard de Selección', LayoutDashboard]] },
                      {
                        title: 'Operación',
                        items: [
                          ['convocatorias', 'Convocatorias', BriefcaseBusiness],
                          ['postulantes', 'Postulantes', Users],
                          ['seguimientos', 'Seguimientos', Clock],
                          ['agenda', 'Agenda y Citaciones', CalendarCheck],
                          ['evaluaciones', 'Entrevistas y Evaluaciones', ClipboardCheck],
                          ['aptos', 'Aptos para Capacitación', UserCheck],
                          ['base', 'Base de Postulantes', Users],
                          ['asignacion', 'Asignación a Capacitación', BookOpen],
                          ['historial', 'Historial de Selección', FileText],
                        ],
                      },
                      {
                        title: 'Configuración y reportes',
                        items: [
                          ['automatizaciones', 'Automatizaciones', Settings],
                          ['catalogos', 'Catálogos', Settings],
                          ['configuracion', 'Configuración', Settings],
                          ['reportes', 'Reportes', FileSpreadsheet],
                          ['auditoria', 'Auditoría', FileText],
                        ],
                      },
                    ];
                    const formationGroups = [
                      { title: 'Monitoreo', items: [['dashboard', 'Dashboard de Formación', LayoutDashboard, ['Administrador', 'Analista', 'Coordinador', 'Sistemas', 'Formador']]] },
                      {
                        title: activeUser.rol === 'Formador' ? 'Aula FDR' : 'Operación FDR',
                        items: [
                          ['capacitaciones', activeUser.rol === 'Formador' ? 'Mis Capacitaciones' : 'Registro de Capacitaciones', BookOpen, ['Administrador', 'Analista', 'Coordinador', 'Sistemas', 'Formador', 'Reclutador']],
                          ['asistencia', 'Control de Asistencia', CalendarCheck, ['Administrador', 'Analista', 'Coordinador', 'Sistemas', 'Formador', 'Reclutador']],
                          ['altas', 'Confirmación de Altas', Award, ['Administrador', 'Analista', 'Coordinador', 'Sistemas', 'Formador', 'Reclutador']],
                          ['reaperturas', activeUser.rol === 'Formador' ? 'Solicitudes enviadas' : 'Reaperturas', Clock, ['Administrador', 'Analista', 'Formador']],
                        ],
                      },
                      {
                        title: 'Encuestas',
                        items: [
                          ['encuestas', 'Encuestas de Satisfacción', ClipboardCheck, ['Administrador', 'Analista', 'Coordinador', 'Sistemas', 'Formador', 'Reclutador']],
                        ],
                      },
                      {
                        title: 'Certificación',
                        items: [
                          ['certificacion', 'Centro de Certificación', ShieldCheck, ['Administrador', 'Coordinador', 'Formador']],
                        ],
                      },
                      {
                        title: 'Medición',
                        items: [
                          ['prospectos', 'Prospectos', BriefcaseBusiness, ['Administrador', 'Formador']],
                          ['variables', 'Medición de Variables', Calculator, ['Administrador']],
                          ['rotacion', 'Rotación', Calculator, ['Administrador']],
                        ],
                      },
                      {
                        title: 'Reportes',
                        items: [
                          ['reportes', 'Reportes Exportables', FileSpreadsheet, ['Administrador', 'Analista', 'Coordinador', 'Sistemas']],
                        ],
                      },
                    ];
                    const adminGroups = [
                      {
                        title: 'Administración',
                        items: [
                          ['usuarios', 'Usuarios', Users],
                          ['reportes', 'Reportes Exportables', FileSpreadsheet],
                          ['auditoria', 'Auditoría del Sistema', FileText],
                        ],
                      },
                    ];
                    const commercialGroups = [{ title: 'Gestión Comercial', items: [
                      ['dashboard', 'Dashboard Comercial', LayoutDashboard, ['Administrador']],
                      ['ventas', 'Ventas', BriefcaseBusiness, ['Administrador']],
                      ['postventa', 'Postventa', Handshake, ['Administrador']],
                      ['datos', 'Gestión de Datos', FileSpreadsheet, ['Administrador']],
                    ] }];
                    const groups = inSelection ? selectionGroups : inAdmin ? adminGroups : inCommercial ? commercialGroups : formationGroups;
                    return groups.map((group) => {
                      const visibleItems = group.items.filter((item) => {
                        const roles = item[3] as string[] | undefined;
                        const moduleId = String(item[0]);
                        const explicitlyAssigned = userHasExplicitModuleAccess(activeUser, activeArea, moduleId);
                        return (explicitlyAssigned || inSelection || inAdmin || !roles || roles.includes(activeUser.rol)) &&
                          userHasModuleAccess(activeUser, activeArea, String(item[0]));
                      });
                      if (visibleItems.length === 0) return null;
                      return (
                        <div key={group.title}>
                          <p className="px-3 mb-2 text-[10px] font-black uppercase tracking-widest text-slate-400">{group.title}</p>
                          <div className="space-y-1">
                            {visibleItems.map(([view, label, Icon]) => {
                              const MenuIcon = Icon as typeof Users;
                              const isActive = inSelection ? currentView === 'seleccion' && selectionView === view : inCommercial ? currentView === `comercial-${String(view)}` : currentView === view;
                              const pendingReopens = view === 'reaperturas' ? reopens.filter(r => r.estado === 'pendiente').length : 0;
                              return (
                                <button
                                  key={String(view)}
                                  onClick={() => {
                                    if (inSelection) {
                                      setCurrentView('seleccion');
                                      setSelectionView(view as SelectionViewMode);
                                    } else if (inCommercial) {
                                      setCurrentView(`comercial-${String(view)}`);
                                    } else {
                                      setCurrentView(String(view));
                                    }
                                    setSelectedSessionId(null);
                                  }}
                                  className={`w-full flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl text-xs font-semibold transition-all ${
                                    isActive ? 'bg-gradient-to-r from-fuchsia-600 to-indigo-600 text-white font-bold shadow-sm' : 'text-slate-600 hover:bg-slate-50 hover:text-slate-950'
                                  }`}
                                >
                                  <span className="flex items-center gap-3 min-w-0">
                                    <MenuIcon className="w-4 h-4 shrink-0" />
                                    <span className="truncate">{String(label)}</span>
                                  </span>
                                  {pendingReopens > 0 && <span className="bg-amber-600 text-white font-bold px-1.5 py-0.5 rounded-md text-[9px]">{pendingReopens}</span>}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      );
                    });
                  })()}
                </nav>
              </div>
            </div>
          </aside>
          {/* Main content viewport */}
          <main className="flex-1 flex flex-col min-w-0 overflow-y-auto">
            
            {/* Top Navigation / Simulated Clock Controller Header */}
            <header className="glass-header px-4 sm:px-6 py-4 flex flex-col md:flex-row md:items-center md:justify-between gap-4 sticky top-0 z-40">
              <div>
	                <span className="text-[10px] text-indigo-600 font-bold uppercase tracking-widest font-mono">
                    {currentView === 'seleccion'
                      ? 'Área Selección'
                      : ['usuarios', 'reportes', 'auditoria'].includes(currentView) && userHasAreaAccess(activeUser, 'administrador')
                        ? 'Área Administrador'
                        : 'Área Formación'}
                  </span>
	                <h2 className="text-slate-900 text-lg font-black leading-tight tracking-tight">
                    {currentView === 'seleccion'
                      ? 'Selección | Convocatorias y Postulantes'
                      : ['usuarios', 'reportes', 'auditoria'].includes(currentView) && userHasAreaAccess(activeUser, 'administrador')
                        ? 'Administrador | Gestión y Reportes'
                        : APP_NAME}
                  </h2>
              </div>

              {/* FECHA Y HORA OFICIAL */}
              <div className="bg-white border border-slate-200 rounded-2xl px-4 py-2.5 flex items-center gap-3 shadow-xs">
                <Clock3 className="w-4 h-4 text-slate-500 shrink-0" />
                <div className="text-xs">
                  <span className="block text-[10px] font-bold text-slate-400 uppercase">Fecha y Hora (Perú/Lima)</span>
                  <span className="font-mono text-xs font-bold text-slate-700 mt-0.5 block">
                    {getPeruNow().formatted}
                  </span>
                </div>
              </div>
            </header>

            {/* View Port Content */}
            <div className={`w-full mx-auto space-y-6 p-4 sm:p-6 ${currentView === 'asistencia' && activeSession ? 'max-w-none' : 'max-w-7xl'}`}>
              {platformLoading && (
                <div role="status" className="bg-white border border-slate-200 rounded-xl px-4 py-3 text-sm font-semibold text-slate-600 shadow-xs">
                  Cargando información de la plataforma...
                </div>
              )}

              {platformError && (
                <div role="alert" className="bg-rose-50 border border-rose-200 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-sm text-rose-800">
                  <span>{platformError}</span>
                  <button
                    type="button"
                    onClick={() => setPlatformReloadKey((value) => value + 1)}
                    className="self-start sm:self-auto rounded-lg bg-rose-700 px-3 py-2 text-xs font-bold text-white hover:bg-rose-800"
                  >
                    Reintentar
                  </button>
                </div>
              )}

              {platformLoaded && !platformLoading && !platformError && <>
              {/* If "asistencia" is clicked but no session is selected, guide them to pick one */}
              {currentView === 'asistencia' && !selectedSessionId && userHasModuleAccess(activeUser, 'formacion', 'asistencia') && (
                <div className="space-y-4">
                  <div className="bg-white p-6 rounded-2xl border border-slate-100 shadow-xs">
                    <h3 className="text-slate-800 font-extrabold text-base mb-2">Paso 1: Seleccione la Capacitación a calificar</h3>
                    <p className="text-slate-500 text-xs">Por favor, diríjase a la pestaña "Registro de Capacitaciones" o "Mis Capacitaciones" y presione el botón de "Ver Asistencias" para abrir la cuadrícula de marcas diaria.</p>
                  </div>
                  <Capacitaciones
                    sessions={sessions}
                    ojtModules={ojtModules}
                    confirmations={confirmations}
                    participants={participants}
                    attendance={attendance}
                    surveys={surveys}
                    responses={responses}
                    currentUser={activeUser}
                    trainers={trainersList}
                    recruiters={recruitersList}
                    onAddSession={handleAddSession}
                    onDeleteSession={handleDeleteSession}
                    onViewAttendance={handleViewAttendance}
                    onAssignOjt={handleAssignOjt}
                    onUpdateOjtModule={handleUpdateOjtModule}
                    onDeleteOjtModule={handleDeleteOjtModule}
                    onCloseCampaign={handleCloseCampaign}
                    onRefreshSurveyProgress={refreshSurveyProgress}
                    onUpdateSession={handleUpdateSession}
                    onAppendParticipants={handleAppendParticipants}
                  />
                </div>
              )}

              {currentView === 'seleccion' && userHasAreaAccess(activeUser, 'seleccion') && (
                <Seleccion
                  currentUser={activeUser}
                  users={users}
                  initialView={selectionView}
                  onPlatformDataChanged={() => setPlatformReloadKey((value) => value + 1)}
                />
              )}

              {/* View 1: General Dashboard */}
              {currentView === 'dashboard' && platformLoaded && !platformLoading && !platformError && (permissions[activeUser.rol]?.canViewDashboard || userHasModuleAccess(activeUser, 'formacion', 'dashboard')) && (
                <Dashboard
                  sessions={sessions}
                  participants={participants}
                  attendance={attendance}
                  confirmations={confirmations}
                  reopens={reopens}
                  trainers={trainersList}
                  recruiters={recruitersList}
                  currentUser={activeUser}
                  onViewDetail={handleViewAttendance}
                />
              )}

              {/* View 2: Sessions List */}
              {currentView === 'capacitaciones' && userHasModuleAccess(activeUser, 'formacion', 'capacitaciones') && (
                <Capacitaciones
                  sessions={sessions}
                  ojtModules={ojtModules}
                  confirmations={confirmations}
                  participants={participants}
                  attendance={attendance}
                  surveys={surveys}
                  responses={responses}
                  currentUser={activeUser}
                  trainers={trainersList}
                  recruiters={recruitersList}
                  onAddSession={handleAddSession}
                  onDeleteSession={handleDeleteSession}
                  onViewAttendance={handleViewAttendance}
                  onAssignOjt={handleAssignOjt}
                  onUpdateOjtModule={handleUpdateOjtModule}
                  onDeleteOjtModule={handleDeleteOjtModule}
                  onCloseCampaign={handleCloseCampaign}
                  onRefreshSurveyProgress={refreshSurveyProgress}
                  onUpdateSession={handleUpdateSession}
                  onAppendParticipants={handleAppendParticipants}
                  onAuditLog={addAuditLog}
                />
              )}

              {/* View 3: Grid Daily Attendance Control */}
              {currentView === 'asistencia' && activeSession && userHasModuleAccess(activeUser, 'formacion', 'asistencia') && (
                <AttendanceControl
                  key={activeSession.id}
                  session={activeSession}
                  phase={attendancePhase}
                  ojtClosed={isOperationalOjtClosed(activeSession, ojtModules.find((module) => module.id === activeSession.ojt_module_id)?.estado)}
                  participants={participants}
                  attendance={attendance}
                  confirmations={confirmations}
                  reopens={reopens}
                  currentUser={activeUser}
                  simulatedTime={simTime}
                  onSaveAttendance={handleSaveAttendance}
                  onSaveAttendanceShift={handleSaveAttendanceShift}
                  onBulkAttendance={handleBulkAttendance}
                  onRequestReopen={handleRequestReopen}
                  onGradeSaved={(id, { evaluaciones, evaluacion_nota, observacion_evaluacion }) => {
                    setParticipants(previous => previous.map(person => person.id === id
                      ? { ...person, evaluaciones, evaluacion_nota, observacion_evaluacion } : person));
                  }}
                  onUpdateParticipantOutcome={handleUpdateParticipantOutcome}
                  onUpdateParticipantDetails={handleUpdateParticipantDetails}
                  onDeleteParticipant={handleDeleteParticipant}
                  onGoBack={() => { setSelectedSessionId(null); setCurrentView('capacitaciones'); }}
                  onAttemptLockedEdit={handleAttemptLockedEdit}
                />
              )}

              {/* View 4: Operation Confirmed Altas */}
              {currentView === 'altas' && userHasModuleAccess(activeUser, 'formacion', 'altas') && (
                <AltaConfirmation
                  sessions={sessions}
                  participants={participants}
                  confirmations={confirmations}
                  attendance={attendance}
                  currentUser={activeUser}
                  coordinators={users.filter((user) => user.rol === 'Coordinador' && user.estado === 'Activo')}
                  onSaveConfirmation={handleSaveConfirmation}
                  onDeleteConfirmation={handleDeleteConfirmation}
                  onAuditLog={addAuditLog}
                />
              )}

              {/* View 5: Reopens requests lists */}
              {currentView === 'reaperturas' && userHasModuleAccess(activeUser, 'formacion', 'reaperturas') && (
                <Reaperturas
                  reopens={reopens}
                  currentUser={activeUser}
                  onApproveRequest={handleApproveRequest}
                  onRejectRequest={handleRejectRequest}
                />
              )}

              {/* View 6: Users Management */}
              {currentView === 'usuarios' && userHasModuleAccess(activeUser, 'administrador', 'usuarios') && (
                <Usuarios
                  users={users}
                  currentUser={activeUser}
                  onAddUser={handleAddUser}
                  onUpdateUser={handleUpdateUser}
                  onDeleteUser={handleDeleteUser}
                  onResetPassword={handleResetUserPassword}
                />
              )}

              {/* View 7: Reportes Exportables */}
              {currentView === 'reportes' && (
                userHasModuleAccess(activeUser, 'formacion', 'reportes') ||
                userHasModuleAccess(activeUser, 'administrador', 'reportes')
              ) && (
                <Reportes
                  sessions={sessions}
                  participants={participants}
                  attendance={attendance}
                  confirmations={confirmations}
                  currentUser={activeUser}
                  onAuditLog={addAuditLog}
                />
              )}

              {/* View 8: Audit Log view */}
              {currentView === 'auditoria' && userHasModuleAccess(activeUser, 'administrador', 'auditoria') && (
                <Auditoria logs={logs} />
              )}

              {/* View 9: Satisfaction Surveys Panel */}
              {currentView === 'encuestas' && userHasModuleAccess(activeUser, 'formacion', 'encuestas') && (
                <Encuestas
                  surveys={surveys}
                  responses={responses}
                  sessions={sessions}
                  participants={participants}
                  attendance={attendance}
                  ojtModules={ojtModules}
                  users={users}
                  currentUser={activeUser}
                  onUpdateSurveyStatus={handleUpdateSurveyStatus}
                  onAddSurvey={handleAddSurvey}
                  onUpdateSurveyAssignments={handleUpdateSurveyAssignments}
                  onAuditLog={addAuditLog}
                  onOpenPublicSurvey={handleOpenPublicSurvey}
                  onOpenOjtTraining={(sessionId) => handleViewAttendance(sessionId, 'ojt')}
                />
              )}

              {currentView === 'certificacion' && userHasModuleAccess(activeUser, 'formacion', 'certificacion') && (
                <Suspense fallback={<p role="status" className="text-sm text-slate-500">Cargando Centro de Certificación…</p>}>
                  <CertificationCenter currentUser={activeUser} />
                </Suspense>
              )}

              {currentView === 'variables' && userHasModuleAccess(activeUser, 'formacion', 'variables') && (
                <TrainingVariables
                  currentUser={activeUser}
                  users={users}
                />
              )}

              {currentView === 'rotacion' && userHasModuleAccess(activeUser, 'formacion', 'rotacion') && (
                <Rotacion currentUser={activeUser} />
              )}

              {currentView === 'prospectos' && userHasModuleAccess(activeUser, 'formacion', 'prospectos') && (
                <Prospectos
                  currentUser={activeUser}
                  users={users}
                  sessions={sessions}
                  participants={participants}
                  attendance={attendance}
                />
              )}

              {currentView.startsWith('comercial-') && userHasAreaAccess(activeUser, 'comercial') && (
                <GestionComercial
                  currentUser={activeUser}
                  initialView={currentView.replace('comercial-', '') as 'dashboard' | 'ventas' | 'postventa' | 'datos'}
                />
              )}
              </>}

              {platformLoaded && !platformLoading && !platformError && !canRenderCurrentView && (
                <div role="alert" className="bg-white border border-amber-200 rounded-xl p-6 shadow-xs">
                  <h3 className="text-base font-extrabold text-slate-900">No hay un módulo disponible</h3>
                  <p className="mt-2 text-sm text-slate-600">
                    Tu sesión es válida, pero este módulo no está asignado a tu usuario. Contacta al administrador para revisar tus permisos.
                  </p>
                </div>
              )}

            </div>
          </main>
        </div>
      )}
    </div>
  );
}

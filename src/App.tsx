import { useCallback, useEffect, useRef, useState } from 'react';
import {
  onAuthStateChanged,
  signOut,
  type User as FirebaseUser,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { RefreshCw } from 'lucide-react';
import {
  createDefaultExam,
  generateExamCode,
  LIMITS,
  OPTIONS,
  type AppTab,
  type Exam,
  type ExamQuestion,
  type ExamResult,
  type OptionLetter,
  type ToastMessage,
} from './types';
import {
  auth,
  db,
  formatFirebaseUserLabel,
  handleFirestoreError,
  OperationType,
  testConnection,
} from './lib/firebase';
import { ErrorBoundary } from './components/ErrorBoundary';
import { TopBar } from './components/TopBar';
import { ExamBuilderTab } from './components/ExamBuilderTab';
import { ScannerTab, type SaveResultOptions } from './components/ScannerTab';
import { ResultsTab } from './components/ResultsTab';
import { GuideTab } from './components/GuideTab';
import { ExamsModal } from './components/ExamsModal';
import { ShareExamModal } from './components/ShareExamModal';
import { LoginScreen } from './components/LoginScreen';
import { decodeExamTransferInput, decodeExamsTransferInput } from './lib/transfer';
import {
  deleteExamSheetPhotos,
  deleteSheetPhoto,
  saveSheetPhoto,
} from './lib/photoStore';

const STORAGE_EXAMS_KEY = 'prova_flash_exams_v1';
const STORAGE_ACTIVE_KEY = 'prova_flash_active_exam_v1';
const STORAGE_RESULTS_KEY = 'prova_flash_results_v1';

function sanitizeExamCode(rawId?: string): string {
  const cleaned = (rawId || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '');
  if (/^[A-Z0-9-]{3,32}$/.test(cleaned)) {
    return cleaned;
  }
  return generateExamCode();
}

function sanitizeSafeId(rawId?: string): string {
  const cleaned = (rawId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
  if (/^[a-zA-Z0-9_-]{1,64}$/.test(cleaned)) {
    return cleaned;
  }
  return crypto.randomUUID();
}

function sanitizeOwnerId(rawOwner?: string): string {
  const cleaned = (rawOwner || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
  if (cleaned.length >= 1 && cleaned.length <= 128) {
    return cleaned;
  }
  return 'professor';
}

function sanitizeQuestions(rawQuestions: unknown): ExamQuestion[] {
  const list = Array.isArray(rawQuestions) ? rawQuestions.slice(0, LIMITS.QUESTIONS_MAX) : [];
  if (list.length === 0) {
    return createDefaultExam('professor').questions;
  }
  return list.map((item, idx) => {
    const q = (item && typeof item === 'object' ? item : {}) as Partial<ExamQuestion>;
    const opt = (q.answer || 'A').toString().toUpperCase();
    const answer: OptionLetter = (OPTIONS as readonly string[]).includes(opt)
      ? (opt as OptionLetter)
      : 'A';
    return {
      num: idx + 1,
      type: q.type === 'open' ? 'open' : 'objective',
      answer,
      expectedAnswer: (q.expectedAnswer || '')
        .toString()
        .toUpperCase()
        .slice(0, LIMITS.OPEN_ANSWER_MAX),
    };
  });
}

function sanitizeExamPayload(exam: Exam, ownerId: string): Exam {
  return {
    id: sanitizeExamCode(exam.id),
    ownerId: sanitizeOwnerId(ownerId),
    title: (exam.title || 'Avaliação').trim().slice(0, LIMITS.TITLE_MAX) || 'Avaliação',
    subject: (exam.subject || 'Geral').trim().slice(0, LIMITS.SUBJECT_MAX) || 'Geral',
    studentClass: (exam.studentClass || 'Turma A').trim().slice(0, LIMITS.CLASS_MAX) || 'Turma A',
    totalScore: Math.min(
      LIMITS.TOTAL_SCORE_MAX,
      Math.max(LIMITS.TOTAL_SCORE_MIN, Number(exam.totalScore) || 10)
    ),
    questions: sanitizeQuestions(exam.questions),
    updatedAtMs: exam.updatedAtMs || Date.now(),
  };
}

function isUnmodifiedDefaultExam(exam: Exam): boolean {
  return (
    exam.title === 'Avaliação Diagnóstica' &&
    exam.subject === 'Conhecimentos Gerais' &&
    exam.studentClass === 'Turma A' &&
    exam.questions.length === 10 &&
    exam.questions.every(
      (q, idx) => q.type === 'objective' && !q.expectedAnswer && q.answer === OPTIONS[idx % 5]
    )
  );
}

function loadLocalExams(): Exam[] {
  try {
    const raw = localStorage.getItem(STORAGE_EXAMS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map((ex) => sanitizeExamPayload(ex as Exam, (ex as Exam)?.ownerId || 'professor'));
      }
    }
  } catch {
    // fallback
  }
  return [createDefaultExam('professor')];
}

function loadLocalResults(): ExamResult[] {
  try {
    const raw = localStorage.getItem(STORAGE_RESULTS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // fallback
  }
  return [];
}

function parseSharedExamFromHash(): Exam | null {
  if (typeof window === 'undefined') return null;
  if (!window.location.hash.startsWith('#import=')) return null;
  return decodeExamTransferInput(window.location.hash);
}

function timestampToMs(val: unknown): number {
  if (val instanceof Timestamp) return val.toMillis();
  if (typeof val === 'number') return val;
  if (val && typeof val === 'object' && 'toMillis' in val && typeof (val as { toMillis: () => number }).toMillis === 'function') {
    return (val as { toMillis: () => number }).toMillis();
  }
  return Date.now();
}

function buildExamCreateDoc(clean: Exam, uid: string) {
  return {
    id: clean.id,
    ownerId: uid,
    title: clean.title,
    subject: clean.subject,
    studentClass: clean.studentClass,
    totalScore: clean.totalScore,
    questions: clean.questions.map((q) => ({
      num: q.num,
      type: q.type,
      answer: q.answer,
      expectedAnswer: q.expectedAnswer,
    })),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
}

function buildExamUpdateDoc(clean: Exam) {
  return {
    title: clean.title,
    subject: clean.subject,
    studentClass: clean.studentClass,
    totalScore: clean.totalScore,
    questions: clean.questions.map((q) => ({
      num: q.num,
      type: q.type,
      answer: q.answer,
      expectedAnswer: q.expectedAnswer,
    })),
    updatedAt: serverTimestamp(),
  };
}

function buildResultCreateDoc(record: ExamResult, uid: string) {
  const totalQuestions = Math.min(100, Math.max(1, Math.round(record.totalQuestions || record.answers.length || 1)));
  const correctCount = Math.min(100, Math.max(0, Math.round(record.correctCount || 0)));
  const wrongCount = Math.min(100, Math.max(0, Math.round(record.wrongCount || 0)));
  const answers = (Array.isArray(record.answers) && record.answers.length > 0
    ? record.answers.slice(0, 30)
    : [{ num: 1, type: 'objective' as const, selected: '', writtenText: '', openScore: 0, feedback: '', expectedAnswer: '' }]
  ).map((a, idx) => ({
    num: Number(a.num) || idx + 1,
    type: a.type === 'open' ? 'open' : 'objective',
    selected: (a.selected || '').toString().slice(0, 4),
    writtenText: (a.writtenText || '').toString().slice(0, LIMITS.OPEN_ANSWER_MAX),
    openScore: Number(a.openScore) || 0,
    feedback: (a.feedback || '').toString().slice(0, 200),
    expectedAnswer: (a.expectedAnswer || '').toString().slice(0, LIMITS.OPEN_ANSWER_MAX),
  }));

  return {
    id: sanitizeSafeId(record.id),
    examId: sanitizeExamCode(record.examId),
    ownerId: uid,
    studentName: (record.studentName || 'ALUNO SEM NOME').trim().slice(0, LIMITS.STUDENT_NAME_MAX) || 'ALUNO SEM NOME',
    studentCode: (record.studentCode || '').trim().slice(0, LIMITS.STUDENT_CODE_MAX),
    score: Math.min(1000, Math.max(0, Number(record.score) || 0)),
    totalScore: Math.min(1000, Math.max(1, Number(record.totalScore) || 10)),
    correctCount,
    wrongCount,
    totalQuestions,
    answers,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
}

function WorkspaceApp() {
  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [serverSession, setServerSession] = useState<{ token: string; username: string } | null>(
    null
  );

  const [activeTab, setActiveTab] = useState<AppTab>('criar');
  const [exams, setExams] = useState<Exam[]>(() => loadLocalExams());
  const [activeExamId, setActiveExamId] = useState<string>(() => {
    const savedId = localStorage.getItem(STORAGE_ACTIVE_KEY);
    const localList = loadLocalExams();
    return savedId && localList.some((e) => e.id === savedId) ? savedId : localList[0]?.id || '';
  });
  const [results, setResults] = useState<ExamResult[]>(() => loadLocalResults());
  const [cloudExamIds, setCloudExamIds] = useState<Set<string>>(() => new Set());
  const [cloudLoadedOnce, setCloudLoadedOnce] = useState(false);
  const [isSavingCloud, setIsSavingCloud] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [examsModalOpen, setExamsModalOpen] = useState(false);
  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [autoOpenReport, setAutoOpenReport] = useState(false);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [confirmState, setConfirmState] = useState<{
    title: string;
    message: string;
    onConfirm: () => void;
  } | null>(null);

  const cloudExamIdsRef = useRef<Set<string>>(new Set());
  const dirtyExamIdsRef = useRef<Set<string>>(new Set());
  const deletedExamIdsRef = useRef<Set<string>>(new Set());
  const autoAttemptedRef = useRef<Set<string>>(new Set());
  const writeQueueRef = useRef<Map<string, Promise<void>>>(new Map());
  const examsRef = useRef<Exam[]>(exams);
  const resultsRef = useRef<ExamResult[]>(results);
  examsRef.current = exams;
  resultsRef.current = results;
  const saveTimerRef = useRef<number | null>(null);
  const migratedUidRef = useRef<string | null>(null);

  const activeUser = firebaseUser;
  const activeUid = activeUser?.uid || null;

  const notify = useCallback((message: string, type: ToastMessage['type'] = 'info') => {
    const id = crypto.randomUUID();
    setToasts((prev) => [...prev, { id, message, type }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  }, []);

  // 1. Startup connection validation & Firebase auth listener
  useEffect(() => {
    testConnection();
    const unsub = onAuthStateChanged(auth, (user) => {
      setFirebaseUser(user);
      setAuthReady(true);
      if (!user) {
        migratedUidRef.current = null;
        cloudExamIdsRef.current = new Set();
        autoAttemptedRef.current = new Set();
        setCloudExamIds(new Set());
        setCloudLoadedOnce(false);
        setSyncError(null);
      }
    });
    return () => unsub();
  }, []);

  // 2. Save exam helper (Serialized per examId; strictly matches firestore.rules)
  const persistExamToCloud = useCallback(
    async (examToSave: Exam, uid: string): Promise<boolean> => {
      const clean = sanitizeExamPayload(examToSave, uid);
      const path = `exams/${clean.id}`;
      const previous = writeQueueRef.current.get(clean.id) || Promise.resolve();

      let succeeded = false;
      const run = previous.catch(() => undefined).then(async () => {
        const alreadyInCloud = cloudExamIdsRef.current.has(clean.id);
        setIsSavingCloud(true);
        try {
          if (alreadyInCloud) {
            await updateDoc(doc(db, 'exams', clean.id), buildExamUpdateDoc(clean));
          } else {
            try {
              await setDoc(doc(db, 'exams', clean.id), buildExamCreateDoc(clean, uid));
            } catch (createErr) {
              const errCode =
                createErr && typeof createErr === 'object' && 'code' in createErr
                  ? String((createErr as { code: unknown }).code)
                  : '';
              if (errCode === 'permission-denied') {
                await updateDoc(doc(db, 'exams', clean.id), buildExamUpdateDoc(clean));
              } else {
                throw createErr;
              }
            }
            cloudExamIdsRef.current.add(clean.id);
            setCloudExamIds(new Set(cloudExamIdsRef.current));
          }
          dirtyExamIdsRef.current.delete(clean.id);
          setSyncError(null);
          succeeded = true;
        } catch (error) {
          const rawMsg = error instanceof Error ? error.message : String(error);
          setSyncError(`Erro ao salvar "${clean.title}" no Firebase: ${rawMsg}`);
          notify(`Falha ao sincronizar "${clean.title}": ${rawMsg}`, 'error');
          try {
            handleFirestoreError(
              error,
              alreadyInCloud ? OperationType.UPDATE : OperationType.WRITE,
              path
            );
          } catch {
            // logged by handleFirestoreError; surfaced via syncError + toast
          }
        } finally {
          setIsSavingCloud(false);
        }
      });

      writeQueueRef.current.set(clean.id, run);
      await run;
      return succeeded;
    },
    [notify]
  );

  // 3. One-time safe migration of local exams/results to Firestore on sign-in
  useEffect(() => {
    if (!authReady || !activeUid) return;
    if (migratedUidRef.current === activeUid) return;
    migratedUidRef.current = activeUid;

    let cancelled = false;
    (async () => {
      try {
        const cloudSnap = await getDocs(
          query(collection(db, 'exams'), where('ownerId', '==', activeUid), limit(50))
        );
        if (cancelled) return;

        const existingIds = new Set<string>();
        cloudSnap.forEach((d) => {
          if (!d.metadata.hasPendingWrites) {
            existingIds.add(d.id);
          }
        });
        existingIds.forEach((id) => cloudExamIdsRef.current.add(id));
        setCloudExamIds(new Set(cloudExamIdsRef.current));

        const localMap = new Map<string, Exam>();
        for (const ex of [...examsRef.current, ...loadLocalExams()]) {
          if (!deletedExamIdsRef.current.has(ex.id) && !localMap.has(ex.id)) {
            localMap.set(ex.id, ex);
          }
        }
        const localList = Array.from(localMap.values());
        const localResults = resultsRef.current.length > 0 ? resultsRef.current : loadLocalResults();
        const hasCustomLocalExam = localList.some((ex) => !isUnmodifiedDefaultExam(ex));

        const toUpload = localList
          .filter((ex) => {
            if (existingIds.has(ex.id)) return false;
            if (existingIds.size > 0 && isUnmodifiedDefaultExam(ex)) return false;
            if (hasCustomLocalExam && isUnmodifiedDefaultExam(ex)) return false;
            return true;
          })
          .slice(0, 30);

        if (toUpload.length === 0) {
          if (!cancelled) setCloudLoadedOnce(true);
          return;
        }

        toUpload.forEach((ex) => autoAttemptedRef.current.add(ex.id));

        let syncedCount = 0;
        for (const rawEx of toUpload) {
          if (cancelled) return;
          const clean = sanitizeExamPayload(rawEx, activeUid);
          const ok = await persistExamToCloud(clean, activeUid);
          if (!ok) continue;
          syncedCount += 1;

          const matchingResults = localResults
            .filter((r) => r.examId === rawEx.id || r.examId === clean.id)
            .slice(0, 50);
          if (matchingResults.length > 0) {
            const existingResSnap = await getDocs(
              query(
                collection(db, 'exams', clean.id, 'results'),
                where('ownerId', '==', activeUid),
                limit(200)
              )
            );
            const existingResIds = new Set(existingResSnap.docs.map((d) => d.id));
            for (const res of matchingResults) {
              const safeResId = sanitizeSafeId(res.id);
              if (existingResIds.has(safeResId)) continue;
              const payload = buildResultCreateDoc(
                { ...res, id: safeResId, examId: clean.id },
                activeUid
              );
              await setDoc(doc(db, 'exams', clean.id, 'results', safeResId), payload);
            }
          }
        }

        if (!cancelled) {
          setCloudExamIds(new Set(cloudExamIdsRef.current));
          setCloudLoadedOnce(true);
          if (syncedCount > 0) {
            notify(
              `${syncedCount} prova(s) sincronizada(s) com o Firebase! Agora aparece na Vercel e no celular.`,
              'success'
            );
          }
        }
      } catch (error) {
        if (!cancelled) {
          const msg = error instanceof Error ? error.message : String(error);
          setSyncError(`Erro ao sincronizar provas com o Firebase: ${msg}`);
          setCloudLoadedOnce(true);
          notify(`Falha ao sincronizar com o Firebase: ${msg}`, 'error');
          try {
            handleFirestoreError(error, OperationType.WRITE, 'exams');
          } catch {
            // logged by handleFirestoreError
          }
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [authReady, activeUid, notify, persistExamToCloud]);

  // 4. Real-time Firestore listener for Exams
  useEffect(() => {
    if (!authReady || !activeUid) return;

    const examsQuery = query(
      collection(db, 'exams'),
      where('ownerId', '==', activeUid),
      limit(50)
    );

    const unsubscribe = onSnapshot(
      examsQuery,
      { includeMetadataChanges: true },
      (snapshot) => {
        const cloudIds = new Set<string>();
        const cloudExams: Exam[] = [];

        snapshot.forEach((docSnap) => {
          const d = docSnap.data();
          const isServerConfirmed =
            !docSnap.metadata.hasPendingWrites || cloudExamIdsRef.current.has(docSnap.id);
          if (isServerConfirmed) {
            cloudIds.add(docSnap.id);
          }
          cloudExams.push(
            sanitizeExamPayload(
              {
                id: docSnap.id,
                ownerId: String(d.ownerId || activeUid),
                title: String(d.title || 'Avaliação'),
                subject: String(d.subject || 'Geral'),
                studentClass: String(d.studentClass || 'Turma A'),
                totalScore: Number(d.totalScore) || 10,
                questions: Array.isArray(d.questions) ? (d.questions as ExamQuestion[]) : [],
                updatedAtMs: timestampToMs(d.updatedAt || d.createdAt),
              },
              activeUid
            )
          );
        });

        cloudExamIdsRef.current = cloudIds;
        setCloudExamIds(cloudIds);
        if (!snapshot.metadata.fromCache) {
          setCloudLoadedOnce(true);
        }

        if (cloudExams.length > 0) {
          cloudExams.sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0));
          setExams((prev) => {
            const byId = new Map(prev.map((e) => [e.id, e]));
            const mergedCloud = cloudExams.map((cloudEx) =>
              dirtyExamIdsRef.current.has(cloudEx.id) && byId.has(cloudEx.id)
                ? byId.get(cloudEx.id)!
                : cloudEx
            );
            const localUnsynced = prev.filter(
              (e) =>
                !cloudIds.has(e.id) &&
                !deletedExamIdsRef.current.has(e.id) &&
                !isUnmodifiedDefaultExam(e)
            );
            return [...localUnsynced, ...mergedCloud];
          });
          setActiveExamId((prevActive) =>
            cloudExams.some((e) => e.id === prevActive) ||
            examsRef.current.some((e) => e.id === prevActive && !deletedExamIdsRef.current.has(e.id))
              ? prevActive
              : cloudExams[0].id
          );
        }
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, 'exams');
      }
    );

    return () => unsubscribe();
  }, [authReady, activeUid]);

  // 4b. Automatically upload any customized local exams that aren't in Firestore yet
  useEffect(() => {
    if (!authReady || !activeUid || !cloudLoadedOnce) return;

    const missing = exams.filter(
      (ex) =>
        !cloudExamIds.has(ex.id) &&
        !deletedExamIdsRef.current.has(ex.id) &&
        !isUnmodifiedDefaultExam(ex) &&
        !autoAttemptedRef.current.has(ex.id)
    );

    if (missing.length === 0) return;

    missing.forEach((ex) => autoAttemptedRef.current.add(ex.id));
    void (async () => {
      let uploaded = 0;
      for (const ex of missing.slice(0, 20)) {
        const ok = await persistExamToCloud(ex, activeUid);
        if (ok) uploaded += 1;
      }
      if (uploaded > 0) {
        notify(`${uploaded} prova(s) sincronizada(s) automaticamente com o Firebase.`, 'success');
      }
    })();
  }, [authReady, activeUid, cloudLoadedOnce, exams, cloudExamIds, persistExamToCloud, notify]);

  // 5. Real-time Firestore listener for Active Exam Results
  const activeExamInCloud = Boolean(activeExamId && cloudExamIds.has(activeExamId));
  useEffect(() => {
    if (!authReady || !activeUid || !activeExamId || !activeExamInCloud) return;

    const resultsPath = `exams/${activeExamId}/results`;
    const resultsQuery = query(
      collection(db, 'exams', activeExamId, 'results'),
      where('ownerId', '==', activeUid),
      limit(200)
    );

    const unsubscribe = onSnapshot(
      resultsQuery,
      (snapshot) => {
        const cloudResults: ExamResult[] = [];
        snapshot.forEach((docSnap) => {
          const d = docSnap.data();
          cloudResults.push({
            id: docSnap.id,
            examId: String(d.examId || activeExamId),
            ownerId: String(d.ownerId || activeUid),
            studentName: String(d.studentName || 'ALUNO SEM NOME'),
            studentCode: String(d.studentCode || ''),
            score: Number(d.score) || 0,
            totalScore: Number(d.totalScore) || 10,
            correctCount: Number(d.correctCount) || 0,
            wrongCount: Number(d.wrongCount) || 0,
            totalQuestions: Number(d.totalQuestions) || 1,
            answers: Array.isArray(d.answers) ? d.answers : [],
            createdAtMs: timestampToMs(d.createdAt || d.updatedAt),
          });
        });

        setResults((prev) => {
          const otherResults = prev.filter((r) => r.examId !== activeExamId);
          return [...cloudResults, ...otherResults];
        });
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, resultsPath);
      }
    );

    return () => unsubscribe();
  }, [authReady, activeUid, activeExamId, activeExamInCloud]);

  // 6. Import shared exam from URL hash (#import=...)
  useEffect(() => {
    const imported = parseSharedExamFromHash();
    if (imported) {
      const clean = sanitizeExamPayload(imported, activeUid || 'professor');
      setExams((prev) => {
        const filtered = prev.filter((e) => e.id !== clean.id);
        return [clean, ...filtered];
      });
      setActiveExamId(clean.id);
      window.history.replaceState(null, '', window.location.pathname);
      notify(`Prova "${clean.title}" (${clean.id}) carregada!`, 'success');
      if (activeUid) {
        void persistExamToCloud(clean, activeUid);
      }
    }
  }, [activeUid, notify, persistExamToCloud]);

  // 7. Local cache persistence
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_EXAMS_KEY, JSON.stringify(exams));
      if (activeExamId) localStorage.setItem(STORAGE_ACTIVE_KEY, activeExamId);
      localStorage.setItem(STORAGE_RESULTS_KEY, JSON.stringify(results));
    } catch {
      // ignore storage quota errors
    }
  }, [exams, activeExamId, results]);

  const activeExam = exams.find((e) => e.id === activeExamId) || exams[0];

  const handleSignOut = async () => {
    try {
      if (firebaseUser) {
        await signOut(auth);
      }
      setServerSession(null);
      notify('Você saiu da sua conta.', 'info');
    } catch {
      notify('Erro ao sair da conta.', 'error');
    }
  };

  const handleUpdateExam = (updated: Exam) => {
    const clean = sanitizeExamPayload(updated, activeUid || 'professor');
    setExams((prev) => prev.map((e) => (e.id === clean.id ? clean : e)));

    if (activeUid) {
      dirtyExamIdsRef.current.add(clean.id);
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        void persistExamToCloud(clean, activeUid);
      }, 1200);
    }
  };

  const handleSaveExamNow = async (examToSave: Exam) => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const clean = sanitizeExamPayload(examToSave, activeUid || 'professor');
    setExams((prev) => prev.map((e) => (e.id === clean.id ? clean : e)));
    if (activeUid) {
      await persistExamToCloud(clean, activeUid);
      notify(`Prova "${clean.title}" salva no Firebase.`, 'success');
    } else {
      notify(`Prova "${clean.title}" salva neste navegador.`, 'success');
    }
  };

  const handleCreateNewExam = () => {
    const created = createDefaultExam(activeUid || 'professor');
    created.title = `Nova Avaliação (${exams.length + 1})`;
    setExams((prev) => [created, ...prev]);
    setActiveExamId(created.id);
    if (activeUid) {
      void persistExamToCloud(created, activeUid);
      notify('Nova prova criada e salva no Firebase.', 'success');
    } else {
      notify('Nova prova criada localmente.', 'info');
    }
  };

  const handleDeleteExam = (examId: string) => {
    setConfirmState({
      title: 'Excluir prova',
      message: 'Deseja excluir esta prova da sua lista?',
      onConfirm: async () => {
        setConfirmState(null);
        deletedExamIdsRef.current.add(examId);
        if (activeUid && cloudExamIdsRef.current.has(examId)) {
          try {
            await deleteDoc(doc(db, 'exams', examId));
            cloudExamIdsRef.current.delete(examId);
            setCloudExamIds(new Set(cloudExamIdsRef.current));
          } catch (error) {
            handleFirestoreError(error, OperationType.DELETE, `exams/${examId}`);
          }
        }
        setExams((prev) => {
          const remaining = prev.filter((e) => e.id !== examId);
          if (remaining.length === 0) {
            const fresh = createDefaultExam(activeUid || 'professor');
            setActiveExamId(fresh.id);
            return [fresh];
          }
          if (activeExamId === examId) {
            setActiveExamId(remaining[0].id);
          }
          return remaining;
        });
        notify('Prova excluída.', 'info');
      },
    });
  };

  const handleSelectExamByCode = async (
    code: string,
    selectInUi = true
  ): Promise<Exam | null> => {
    const cleanCode = sanitizeExamCode(code);
    const found = examsRef.current.find((e) => e.id === cleanCode);
    if (found) {
      if (selectInUi) setActiveExamId(found.id);
      return found;
    }

    if (activeUid) {
      try {
        const snap = await getDocs(
          query(collection(db, 'exams'), where('ownerId', '==', activeUid), limit(100))
        );
        const matched = snap.docs.find((d) => d.id === cleanCode);
        if (matched) {
          const d = matched.data();
          const loaded = sanitizeExamPayload(
            {
              id: matched.id,
              ownerId: activeUid,
              title: String(d.title || 'Avaliação'),
              subject: String(d.subject || 'Geral'),
              studentClass: String(d.studentClass || 'Turma A'),
              totalScore: Number(d.totalScore) || 10,
              questions: Array.isArray(d.questions) ? (d.questions as ExamQuestion[]) : [],
              updatedAtMs: timestampToMs(d.updatedAt || d.createdAt),
            },
            activeUid
          );
          cloudExamIdsRef.current.add(loaded.id);
          setCloudExamIds(new Set(cloudExamIdsRef.current));
          setExams((prev) => [loaded, ...prev.filter((e) => e.id !== loaded.id)]);
          if (selectInUi) setActiveExamId(loaded.id);
          return loaded;
        }
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, `exams/${cleanCode}`);
      }
    }

    return null;
  };

  const handleSaveResult = async (
    resultInput: Omit<ExamResult, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>,
    options?: SaveResultOptions
  ): Promise<boolean> => {
    const resultId = crypto.randomUUID();
    const record: ExamResult = {
      ...resultInput,
      id: resultId,
      ownerId: activeUid || serverSession?.username || 'professor',
      createdAtMs: Date.now(),
    };

    if (options?.photoDataUrl) {
      await saveSheetPhoto(resultId, record.examId, options.photoDataUrl, record.studentName);
    }

    if (activeUid) {
      const targetExam = examsRef.current.find((e) => e.id === record.examId) || activeExam;
      if (targetExam && !cloudExamIdsRef.current.has(targetExam.id)) {
        await persistExamToCloud(targetExam, activeUid);
      }
      const path = `exams/${record.examId}/results/${resultId}`;
      try {
        await setDoc(
          doc(db, 'exams', record.examId, 'results', resultId),
          buildResultCreateDoc(record, activeUid)
        );
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, path);
      }
    }

    setResults((prev) => [record, ...prev.filter((r) => r.id !== resultId)]);
    if (!options?.silent) {
      notify(`Nota de ${record.studentName} salva!`, 'success');
    }
    return true;
  };

  const handleDeleteResult = (resultId: string) => {
    setConfirmState({
      title: 'Excluir nota',
      message: 'Deseja remover o resultado deste aluno?',
      onConfirm: async () => {
        setConfirmState(null);
        const target = results.find((r) => r.id === resultId);
        const examId = target?.examId || activeExam?.id;
        if (activeUid && examId) {
          try {
            await deleteDoc(doc(db, 'exams', examId, 'results', resultId));
          } catch (error) {
            handleFirestoreError(error, OperationType.DELETE, `exams/${examId}/results/${resultId}`);
          }
        }
        await deleteSheetPhoto(resultId);
        setResults((prev) => prev.filter((r) => r.id !== resultId));
        notify('Nota removida.', 'info');
      },
    });
  };

  const handleClearExamResults = () => {
    if (!activeExam) return;
    setConfirmState({
      title: 'Limpar notas da turma',
      message: `Deseja apagar todas as notas salvas para "${activeExam.title}"?`,
      onConfirm: async () => {
        setConfirmState(null);
        if (activeUid) {
          try {
            const snap = await getDocs(
              query(
                collection(db, 'exams', activeExam.id, 'results'),
                where('ownerId', '==', activeUid),
                limit(200)
              )
            );
            const batch = writeBatch(db);
            snap.forEach((docSnap) => batch.delete(docSnap.ref));
            await batch.commit();
          } catch (error) {
            handleFirestoreError(
              error,
              OperationType.DELETE,
              `exams/${activeExam.id}/results`
            );
          }
        }
        await deleteExamSheetPhotos(activeExam.id);
        setResults((prev) => prev.filter((r) => r.examId !== activeExam.id));
        notify('Resultados da turma apagados.', 'info');
      },
    });
  };

  const handleSyncAllToCloud = async () => {
    if (!activeUid) {
      notify('Faça login para sincronizar suas provas com o Firebase.', 'warning');
      return;
    }

    autoAttemptedRef.current.clear();
    setSyncError(null);

    const targets = examsRef.current.filter(
      (ex) => !cloudExamIdsRef.current.has(ex.id) || dirtyExamIdsRef.current.has(ex.id)
    );
    const listToSync = targets.length > 0 ? targets : examsRef.current;

    setIsSavingCloud(true);
    let count = 0;
    try {
      for (const ex of listToSync.slice(0, 30)) {
        const ok = await persistExamToCloud(ex, activeUid);
        if (!ok) continue;
        count += 1;

        const matchingResults = resultsRef.current
          .filter((r) => r.examId === ex.id)
          .slice(0, 50);
        if (matchingResults.length > 0) {
          const existingResSnap = await getDocs(
            query(
              collection(db, 'exams', ex.id, 'results'),
              where('ownerId', '==', activeUid),
              limit(200)
            )
          );
          const existingResIds = new Set(existingResSnap.docs.map((d) => d.id));
          for (const res of matchingResults) {
            const safeResId = sanitizeSafeId(res.id);
            if (existingResIds.has(safeResId)) continue;
            await setDoc(
              doc(db, 'exams', ex.id, 'results', safeResId),
              buildResultCreateDoc({ ...res, id: safeResId, examId: ex.id }, activeUid)
            );
          }
        }
      }
      if (count > 0) {
        notify(`${count} prova(s) sincronizada(s) com o Firebase!`, 'success');
      }
    } catch (error) {
      const rawMsg = error instanceof Error ? error.message : String(error);
      setSyncError(`Erro na sincronização com o Firebase: ${rawMsg}`);
      notify(`Falha ao sincronizar: ${rawMsg}`, 'error');
    } finally {
      setIsSavingCloud(false);
    }
  };

  const handleImportTransferCode = (rawInput: string): number => {
    const importedList = decodeExamsTransferInput(rawInput);
    if (importedList.length === 0) return 0;

    const cleanedList = importedList.map((item) =>
      sanitizeExamPayload(item, activeUid || 'professor')
    );

    setExams((prev) => {
      const importedIds = new Set(cleanedList.map((c) => c.id));
      const remaining = prev.filter((e) => !importedIds.has(e.id));
      return [...cleanedList, ...remaining];
    });
    setActiveExamId(cleanedList[0].id);

    if (activeUid) {
      void (async () => {
        for (const clean of cleanedList.slice(0, 30)) {
          await persistExamToCloud(clean, activeUid);
        }
      })();
    }

    if (cleanedList.length === 1) {
      notify(`Prova "${cleanedList[0].title}" (${cleanedList[0].id}) importada!`, 'success');
    } else {
      notify(`${cleanedList.length} provas importadas com sucesso!`, 'success');
    }
    return cleanedList.length;
  };

  const handleImportBackup = async (data: { exams?: Exam[]; results?: ExamResult[] }) => {
    const importedExams: Exam[] = [];
    if (Array.isArray(data.exams)) {
      for (const ex of data.exams) {
        if (ex?.id) {
          importedExams.push(sanitizeExamPayload(ex, activeUid || 'professor'));
        }
      }
      setExams((prev) => {
        const merged = [...prev];
        for (const clean of importedExams) {
          if (!merged.some((p) => p.id === clean.id)) {
            merged.unshift(clean);
          }
        }
        return merged;
      });
      if (activeUid) {
        for (const clean of importedExams.slice(0, 20)) {
          await persistExamToCloud(clean, activeUid);
        }
      }
    }

    if (Array.isArray(data.results)) {
      const validResults = data.results.filter((r) => Boolean(r?.id && r?.examId));
      setResults((prev) => {
        const merged = [...prev];
        for (const res of validResults) {
          if (!merged.some((p) => p.id === res.id)) {
            merged.unshift(res);
          }
        }
        return merged;
      });
      if (activeUid) {
        for (const res of validResults.slice(0, 50)) {
          const safeId = sanitizeSafeId(res.id);
          const examCode = sanitizeExamCode(res.examId);
          if (cloudExamIdsRef.current.has(examCode)) {
            try {
              await setDoc(
                doc(db, 'exams', examCode, 'results', safeId),
                buildResultCreateDoc({ ...res, id: safeId, examId: examCode }, activeUid)
              );
            } catch (error) {
              handleFirestoreError(
                error,
                OperationType.WRITE,
                `exams/${examCode}/results/${safeId}`
              );
            }
          }
        }
      }
    }
    notify('Backup restaurado com sucesso.', 'success');
  };

  const isAuthenticated = Boolean(activeUser || serverSession);
  const userLabel =
    formatFirebaseUserLabel(activeUser?.email) || serverSession?.username || null;

  if (!authReady) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="flex items-center gap-2.5 text-sm font-semibold text-slate-600">
          <div className="w-5 h-5 border-2 border-indigo-600 border-t-transparent rounded-full animate-spin" />
          <span>Carregando...</span>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <>
        <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-sm w-full pointer-events-none px-4 sm:px-0">
          {toasts.map((toast) => {
            const styles = {
              success: 'bg-emerald-700 text-white',
              error: 'bg-rose-700 text-white',
              warning: 'bg-amber-500 text-slate-950',
              info: 'bg-slate-900 text-white',
            };
            return (
              <div
                key={toast.id}
                className={`${styles[toast.type]} px-4 py-3 rounded-lg shadow-lg text-xs sm:text-sm font-medium pointer-events-auto`}
              >
                {toast.message}
              </div>
            );
          })}
        </div>
        <LoginScreen
          onAuthenticated={(token, username) => {
            setServerSession({ token, username });
            notify(`Bem-vindo, ${username}!`, 'success');
          }}
        />
      </>
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      {/* Toasts */}
      <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-sm w-full pointer-events-none px-4 sm:px-0">
        {toasts.map((toast) => {
          const styles = {
            success: 'bg-emerald-700 text-white',
            error: 'bg-rose-700 text-white',
            warning: 'bg-amber-500 text-slate-950',
            info: 'bg-slate-900 text-white',
          };
          return (
            <div
              key={toast.id}
              className={`${styles[toast.type]} px-4 py-3 rounded-lg shadow-lg text-xs sm:text-sm font-medium pointer-events-auto`}
            >
              {toast.message}
            </div>
          );
        })}
      </div>

      <TopBar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        userLabel={userLabel}
        onRequireLogin={() => void handleSignOut()}
        onSignOut={handleSignOut}
      />

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6 space-y-6">
        {activeUid && (syncError || (cloudLoadedOnce && exams.some((e) => !cloudExamIds.has(e.id) && !isUnmodifiedDefaultExam(e)))) && (
          <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs sm:text-sm text-amber-950">
              {syncError ? (
                <span>{syncError}</span>
              ) : (
                <>
                  <strong>
                    {exams.filter((e) => !cloudExamIds.has(e.id) && !isUnmodifiedDefaultExam(e)).length}{' '}
                    prova(s) feita(s) aqui
                  </strong>{' '}
                  aguardando envio para o Firebase.
                </>
              )}
            </div>
            <button
              type="button"
              disabled={isSavingCloud}
              onClick={handleSyncAllToCloud}
              className="px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white text-xs font-semibold flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isSavingCloud ? 'animate-spin' : ''}`} />
              <span>{isSavingCloud ? 'Enviando...' : 'Sincronizar Todas Agora'}</span>
            </button>
          </div>
        )}

        {activeTab === 'criar' && activeExam && (
          <ExamBuilderTab
            exam={activeExam}
            examsCount={exams.length}
            isSignedIn={Boolean(activeUser)}
            isSaving={isSavingCloud}
            onUpdateExam={handleUpdateExam}
            onSaveExam={handleSaveExamNow}
            onCreateNewExam={handleCreateNewExam}
            onOpenExamsModal={() => setExamsModalOpen(true)}
            onOpenShareModal={() => setShareModalOpen(true)}
            onNotify={notify}
          />
        )}

        {activeTab === 'corrigir' && activeExam && (
          <ScannerTab
            exam={activeExam}
            allExams={exams}
            onSelectExamByCode={handleSelectExamByCode}
            onSaveResult={handleSaveResult}
            onOpenReport={(targetExamId) => {
              if (targetExamId && examsRef.current.some((e) => e.id === targetExamId)) {
                setActiveExamId(targetExamId);
              }
              setAutoOpenReport(true);
              setActiveTab('resultados');
            }}
            onNotify={notify}
          />
        )}

        {activeTab === 'resultados' && activeExam && (
          <ResultsTab
            exam={activeExam}
            allExams={exams}
            results={results}
            autoOpenReport={autoOpenReport}
            onReportOpened={() => setAutoOpenReport(false)}
            onDeleteResult={handleDeleteResult}
            onClearExamResults={handleClearExamResults}
            onImportBackup={handleImportBackup}
            onGoToScanner={() => setActiveTab('corrigir')}
            onNotify={notify}
          />
        )}

        {activeTab === 'ajuda' && <GuideTab />}
      </main>

      <ExamsModal
        isOpen={examsModalOpen}
        exams={exams}
        activeExamId={activeExamId}
        cloudExamIds={cloudExamIds}
        isSignedIn={Boolean(activeUser)}
        isSyncing={isSavingCloud}
        onSelectExam={(id) => setActiveExamId(id)}
        onDeleteExam={handleDeleteExam}
        onSyncAllToCloud={handleSyncAllToCloud}
        onImportTransferCode={handleImportTransferCode}
        onNotify={notify}
        onClose={() => setExamsModalOpen(false)}
      />

      {activeExam && (
        <ShareExamModal
          isOpen={shareModalOpen}
          exam={activeExam}
          onClose={() => setShareModalOpen(false)}
          onNotify={notify}
        />
      )}

      {confirmState && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-xl max-w-sm w-full p-5 border border-slate-200 space-y-4">
            <h2 className="text-base font-bold text-slate-900">{confirmState.title}</h2>
            <p className="text-xs text-slate-600 leading-relaxed">{confirmState.message}</p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmState(null)}
                className="px-4 py-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold transition-colors"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={confirmState.onConfirm}
                className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold transition-colors"
              >
                Confirmar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <WorkspaceApp />
    </ErrorBoundary>
  );
}

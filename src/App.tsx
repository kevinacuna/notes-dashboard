import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckSquare,
  ClipboardCopy,
  FileAudio,
  FileText,
  LayoutTemplate,
  ListChecks,
  LogIn,
  LogOut,
  Megaphone,
  Plus,
  RotateCcw,
  Search,
  Share2,
  Smartphone,
  Square,
  Trash2,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import { NewSessionPanel } from './components/NewSessionPanel';
import { ShareWorkspaceModal } from './components/ShareWorkspaceModal';
import type {
  ImprovementCategory,
  ImprovementItem,
  PlaybookBlock,
} from './data/transcriptions';
import { deleteLocalAudioBlob, getLocalAudioUrl } from './lib/audioCache';
import {
  deleteCloudSession,
  loadUserCompletedIds,
  loadUserSessions,
  saveUserCompletedIds,
  signInWithGoogle,
  signOutUser,
  subscribeToAuth,
  type CloudSession,
} from './lib/firebase';

type CategoryFilter = 'all' | ImprovementCategory;
type SessionViewMode = 'structured' | 'raw';

const CATEGORY_LABELS: Record<ImprovementCategory, string> = {
  app: 'Aplicación',
  presentation: 'Presentación y ventas',
  landing: 'Landing y precios',
};

function formatSessionAsText(session: CloudSession): string {
  const header = `${session.title}\n${session.subtitle}\nOrigen: ${session.sourceFileName}\n${'='.repeat(60)}`;
  const body = session.segments
    .map((seg) => {
      const quoteBlock = seg.quote ? `\n  Cita: ${seg.quote}` : '';
      return `\n[${seg.topic}] — ${seg.speaker}\n${seg.text}${quoteBlock}`;
    })
    .join('\n');
  return `${header}\n${body}`;
}

export default function App() {
  const [activeView, setActiveView] = useState<string>('mejoras');
  const [sessionViewMode, setSessionViewMode] = useState<SessionViewMode>('structured');
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [cloudSessions, setCloudSessions] = useState<CloudSession[]>([]);
  const [audioUrls, setAudioUrls] = useState<Record<string, string>>({});
  const [isLoadingCloud, setIsLoadingCloud] = useState(false);
  const [isNewModalOpen, setIsNewModalOpen] = useState(false);
  const [isShareModalOpen, setIsShareModalOpen] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [completedIds, setCompletedIds] = useState<string[]>([]);

  useEffect(() => {
    const unsubscribe = subscribeToAuth((currentUser) => {
      setUser(currentUser);
      setAuthReady(true);
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!authReady) return;
    if (!user) {
      setCloudSessions([]);
      setCompletedIds([]);
      setAudioUrls({});
      return;
    }

    let cancelled = false;
    setIsLoadingCloud(true);

    void Promise.all([
      loadUserSessions(user.uid, user.email),
      loadUserCompletedIds(user.uid),
    ])
      .then(async ([sessions, cloudCompleted]) => {
        if (cancelled) return;
        setCloudSessions(sessions);
        setCompletedIds(cloudCompleted ?? []);

        if (sessions.length > 0) {
          setActiveView((prev) =>
            sessions.some((s) => s.id === prev) ? prev : sessions[0].id,
          );
        }

        const cachedUrls: Record<string, string> = {};
        await Promise.all(
          sessions.map(async (session) => {
            if (session.sourceType === 'audio') {
              const url = await getLocalAudioUrl(session.id);
              if (url) {
                cachedUrls[session.id] = url;
              }
            }
          }),
        );
        if (!cancelled) {
          setAudioUrls(cachedUrls);
        }
      })
      .catch((err) => {
        console.error('Error cargando datos de Firebase:', err);
      })
      .finally(() => {
        if (!cancelled) setIsLoadingCloud(false);
      });

    return () => {
      cancelled = true;
    };
  }, [authReady, user]);

  const ownedSessions = useMemo(
    () => (user ? cloudSessions.filter((s) => s.ownerId === user.uid) : []),
    [cloudSessions, user],
  );

  const sharedWithMeSessions = useMemo(
    () => (user ? cloudSessions.filter((s) => s.ownerId !== user.uid) : []),
    [cloudSessions, user],
  );

  const allImprovements: ImprovementItem[] = useMemo(
    () => cloudSessions.flatMap((cs) => cs.improvements),
    [cloudSessions],
  );

  const allPlaybookBlocks: PlaybookBlock[] = useMemo(
    () => cloudSessions.flatMap((cs) => cs.playbookBlocks),
    [cloudSessions],
  );

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const currentSession = useMemo(
    () => cloudSessions.find((s) => s.id === activeView) ?? null,
    [cloudSessions, activeView],
  );

  const isCurrentSessionOwner = Boolean(
    user && currentSession && currentSession.ownerId === user.uid,
  );

  const filteredSegments = useMemo(() => {
    if (!currentSession) return [];
    if (!normalizedQuery) return currentSession.segments;
    return currentSession.segments.filter(
      (s) =>
        s.topic.toLowerCase().includes(normalizedQuery) ||
        s.speaker.toLowerCase().includes(normalizedQuery) ||
        s.text.toLowerCase().includes(normalizedQuery) ||
        (s.quote && s.quote.toLowerCase().includes(normalizedQuery)),
    );
  }, [currentSession, normalizedQuery]);

  const filteredImprovements = useMemo(() => {
    return allImprovements.filter((item) => {
      const matchesCat = categoryFilter === 'all' || item.category === categoryFilter;
      if (!matchesCat) return false;
      if (!normalizedQuery) return true;
      return (
        item.title.toLowerCase().includes(normalizedQuery) ||
        item.situation.toLowerCase().includes(normalizedQuery) ||
        item.action.toLowerCase().includes(normalizedQuery) ||
        item.impact.toLowerCase().includes(normalizedQuery) ||
        item.audioSource.toLowerCase().includes(normalizedQuery)
      );
    });
  }, [allImprovements, categoryFilter, normalizedQuery]);

  const countsBySession = useMemo(() => {
    const map: Record<string, number> = {};
    for (const session of cloudSessions) {
      if (!normalizedQuery) {
        map[session.id] = session.segments.length;
      } else {
        map[session.id] = session.segments.filter(
          (s) =>
            s.topic.toLowerCase().includes(normalizedQuery) ||
            s.speaker.toLowerCase().includes(normalizedQuery) ||
            s.text.toLowerCase().includes(normalizedQuery) ||
            (s.quote && s.quote.toLowerCase().includes(normalizedQuery)),
        ).length;
      }
    }
    return map;
  }, [cloudSessions, normalizedQuery]);

  const toggleCompleted = (id: string) => {
    if (!user) return;
    setCompletedIds((prev) => {
      const next = prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id];
      void saveUserCompletedIds(user.uid, next).catch((err) => {
        console.error('No se pudo sincronizar el checklist en Firebase:', err);
      });
      return next;
    });
  };

  const handleSignIn = async () => {
    setAuthError(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      setAuthError(
        err instanceof Error
          ? err.message
          : 'No se pudo iniciar sesión con Google. Intenta nuevamente.',
      );
    }
  };

  const handleSignOut = async () => {
    setAuthError(null);
    try {
      await signOutUser();
      setActiveView('mejoras');
    } catch (err) {
      console.error('Error al cerrar sesión:', err);
    }
  };

  const handleSessionsCreated = (newSessions: CloudSession[]) => {
    if (newSessions.length === 0) return;
    setCloudSessions((prev) => [...prev, ...newSessions]);
    setAudioUrls((prev) => {
      const next = { ...prev };
      for (const s of newSessions) {
        if (s.localAudioUrl) {
          next[s.id] = s.localAudioUrl;
        }
      }
      return next;
    });
    setIsNewModalOpen(false);
    setActiveView(newSessions[0].id);
    setSessionViewMode('structured');
  };

  const handleUpdatedSharing = (updatedMap: Record<string, string[]>) => {
    setCloudSessions((prev) =>
      prev.map((s) =>
        updatedMap[s.id] ? { ...s, sharedWithEmails: updatedMap[s.id] } : s,
      ),
    );
  };

  const handleDeleteCloudSession = async (sessionId: string) => {
    try {
      await deleteCloudSession(sessionId);
      await deleteLocalAudioBlob(sessionId);
      setCloudSessions((prev) => {
        const remaining = prev.filter((s) => s.id !== sessionId);
        if (activeView === sessionId) {
          setActiveView(remaining.length > 0 ? remaining[0].id : 'mejoras');
        }
        return remaining;
      });
      setConfirmDeleteId(null);
    } catch (err) {
      console.error('No se pudo eliminar la sesión:', err);
    }
  };

  const handleCopy = async (text: string, id: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === id ? null : prev));
      }, 2000);
    } catch {
      // Fallback silencioso si el portapapeles está bloqueado
    }
  };

  const handleCopyCurrent = () => {
    if (currentSession) {
      handleCopy(formatSessionAsText(currentSession), 'current');
      return;
    }
    const summaryText = allImprovements
      .map(
        (imp) =>
          `[${CATEGORY_LABELS[imp.category]} · ${imp.audioSource}] ${imp.title}\n- Situación: ${imp.situation}\n- Acción: ${imp.action}\n- Impacto: ${imp.impact}`,
      )
      .join('\n\n');
    handleCopy(summaryText, 'current');
  };

  const handleCopyAll = () => {
    const fullText = cloudSessions.map(formatSessionAsText).join('\n\n\n');
    handleCopy(fullText, 'all');
  };

  const resetFilters = () => {
    setSearchQuery('');
    setCategoryFilter('all');
  };

  const completedCount = completedIds.filter((id) =>
    allImprovements.some((imp) => imp.id === id),
  ).length;
  const totalImprovements = allImprovements.length;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Barra superior única de 3 zonas */}
      <header className="sticky top-0 z-30 bg-white border-b border-slate-200">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="min-w-0 flex items-center gap-3">
            <div className="w-8 h-8 rounded-md bg-slate-900 text-white flex items-center justify-center font-display font-bold text-sm shrink-0">
              5T
            </div>
            <div className="min-w-0">
              <h1 className="text-sm sm:text-base font-semibold text-slate-900 truncate">
                Cinco Taps Notes
              </h1>
              <p className="text-xs text-slate-500 truncate hidden sm:block">
                Transcripción de audios, análisis de reuniones y espacio compartido
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setIsNewModalOpen(true)}
              className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs sm:text-sm font-medium rounded-md bg-slate-900 text-white hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Agregar audio / nota</span>
            </button>

            {ownedSessions.length > 0 && (
              <button
                type="button"
                onClick={() => setIsShareModalOpen(true)}
                className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs sm:text-sm font-medium rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
              >
                <Share2 className="w-4 h-4 text-slate-500" />
                <span className="hidden sm:inline">Compartir</span>
              </button>
            )}

            {cloudSessions.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={handleCopyCurrent}
                  className="hidden md:inline-flex whitespace-nowrap shrink-0 items-center gap-1.5 px-3 py-1.5 text-xs sm:text-sm font-medium rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  {copiedId === 'current' ? (
                    <>
                      <Check className="w-4 h-4 text-emerald-600" />
                      <span>Copiado</span>
                    </>
                  ) : (
                    <>
                      <ClipboardCopy className="w-4 h-4 text-slate-500" />
                      <span>{currentSession ? 'Copiar sesión' : 'Copiar mejoras'}</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleCopyAll}
                  className="hidden lg:inline-flex whitespace-nowrap shrink-0 items-center gap-1.5 px-3 py-1.5 text-xs sm:text-sm font-medium rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  {copiedId === 'all' ? (
                    <>
                      <Check className="w-4 h-4 text-emerald-600" />
                      <span>Todo copiado</span>
                    </>
                  ) : (
                    <>
                      <FileText className="w-4 h-4 text-slate-500" />
                      <span>Copiar todo</span>
                    </>
                  )}
                </button>
              </>
            )}

            {user ? (
              <button
                type="button"
                onClick={() => void handleSignOut()}
                title={`Sesión iniciada como ${user.email ?? user.displayName ?? 'usuario'}`}
                className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs sm:text-sm font-medium rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
              >
                <LogOut className="w-4 h-4 text-slate-500" />
                <span className="hidden sm:inline">Salir</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleSignIn()}
                className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs sm:text-sm font-medium rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
              >
                <LogIn className="w-4 h-4 text-slate-500" />
                <span>Entrar</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Cuerpo principal con barra lateral fija en escritorio */}
      <div className="max-w-7xl w-full mx-auto px-4 sm:px-6 py-6 flex-1 grid grid-cols-1 lg:grid-cols-[264px_minmax(0,1fr)] gap-6 items-start">
        {/* Navegación lateral y buscador */}
        <aside className="bg-white border border-slate-200 rounded-lg p-4 space-y-5 lg:sticky lg:top-22">
          <div>
            <label htmlFor="search-transcript" className="sr-only">
              Buscar en transcripciones y mejoras
            </label>
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="search-transcript"
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Buscar tema, frase o mejora..."
                className="w-full pl-9 pr-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-slate-400"
              />
            </div>
          </div>

          <nav aria-label="Secciones de la reunión" className="space-y-4">
            <div>
              <div className="flex items-center justify-between px-2 mb-1.5">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Tus audios y notas
                </p>
                {user && (
                  <button
                    type="button"
                    onClick={() => setIsNewModalOpen(true)}
                    className="text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                  >
                    + Nuevo
                  </button>
                )}
              </div>

              {!user ? (
                <div className="px-2 py-2 text-xs text-slate-500 space-y-2">
                  <p>Conecta tu cuenta para ver tus grabaciones o las compartidas contigo.</p>
                  <button
                    type="button"
                    onClick={() => void handleSignIn()}
                    className="w-full py-1.5 px-2.5 text-xs font-medium rounded-md border border-slate-300 text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    Conectar con Google
                  </button>
                </div>
              ) : isLoadingCloud ? (
                <p className="px-2 py-2 text-xs text-slate-500">Cargando desde Firebase...</p>
              ) : ownedSessions.length === 0 ? (
                <p className="px-2 py-2 text-xs text-slate-500">
                  No has subido sesiones propias todavía.
                </p>
              ) : (
                <div className="space-y-1">
                  {ownedSessions.map((session, idx) => {
                    const isActive = activeView === session.id;
                    const matchCount = countsBySession[session.id] ?? session.segments.length;
                    const Icon = session.sourceType === 'audio' ? FileAudio : FileText;
                    return (
                      <button
                        key={session.id}
                        type="button"
                        onClick={() => {
                          setActiveView(session.id);
                          setSessionViewMode('structured');
                        }}
                        className={`w-full text-left px-2.5 py-2 rounded-md text-sm transition-colors flex items-start justify-between gap-2 cursor-pointer ${
                          isActive
                            ? 'bg-slate-900 text-white'
                            : 'text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        <span className="flex items-start gap-2 min-w-0">
                          <Icon
                            className={`w-4 h-4 mt-0.5 shrink-0 ${
                              isActive ? 'text-amber-300' : 'text-slate-400'
                            }`}
                          />
                          <span className="min-w-0">
                            <span className="block font-medium truncate">
                              {String(idx + 1).padStart(2, '0')} · {session.title}
                            </span>
                            <span
                              className={`block text-xs truncate ${
                                isActive ? 'text-slate-300' : 'text-slate-500'
                              }`}
                            >
                              {session.sourceFileName}
                            </span>
                          </span>
                        </span>
                        <span
                          className={`font-mono text-xs tabular-nums shrink-0 mt-0.5 ${
                            isActive ? 'text-slate-300' : 'text-slate-400'
                          }`}
                        >
                          {matchCount}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {sharedWithMeSessions.length > 0 && (
              <div className="pt-3 border-t border-slate-200">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 px-2 mb-1.5">
                  Compartido contigo
                </p>
                <div className="space-y-1">
                  {sharedWithMeSessions.map((session, idx) => {
                    const isActive = activeView === session.id;
                    const matchCount = countsBySession[session.id] ?? session.segments.length;
                    const Icon = session.sourceType === 'audio' ? FileAudio : FileText;
                    return (
                      <button
                        key={session.id}
                        type="button"
                        onClick={() => {
                          setActiveView(session.id);
                          setSessionViewMode('structured');
                        }}
                        className={`w-full text-left px-2.5 py-2 rounded-md text-sm transition-colors flex items-start justify-between gap-2 cursor-pointer ${
                          isActive
                            ? 'bg-slate-900 text-white'
                            : 'text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        <span className="flex items-start gap-2 min-w-0">
                          <Icon
                            className={`w-4 h-4 mt-0.5 shrink-0 ${
                              isActive ? 'text-amber-300' : 'text-slate-400'
                            }`}
                          />
                          <span className="min-w-0">
                            <span className="block font-medium truncate">
                              {String(idx + 1).padStart(2, '0')} · {session.title}
                            </span>
                            <span
                              className={`block text-xs truncate ${
                                isActive ? 'text-slate-300' : 'text-slate-500'
                              }`}
                            >
                              Solo lectura
                            </span>
                          </span>
                        </span>
                        <span
                          className={`font-mono text-xs tabular-nums shrink-0 mt-0.5 ${
                            isActive ? 'text-slate-300' : 'text-slate-400'
                          }`}
                        >
                          {matchCount}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="pt-3 border-t border-slate-200">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 px-2 mb-1.5">
                Plan accionable
              </p>
              <button
                type="button"
                onClick={() => setActiveView('mejoras')}
                className={`w-full text-left px-2.5 py-2 rounded-md text-sm transition-colors flex items-center justify-between gap-2 cursor-pointer ${
                  activeView === 'mejoras'
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-700 hover:bg-slate-100'
                }`}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <ListChecks
                    className={`w-4 h-4 shrink-0 ${
                      activeView === 'mejoras' ? 'text-amber-300' : 'text-slate-400'
                    }`}
                  />
                  <span className="font-medium truncate">Síntesis de mejoras</span>
                </span>
                <span
                  className={`font-mono text-xs tabular-nums shrink-0 ${
                    activeView === 'mejoras' ? 'text-slate-300' : 'text-slate-400'
                  }`}
                >
                  {completedCount}/{totalImprovements}
                </span>
              </button>
            </div>
          </nav>

          {/* Resumen limpio de la cuenta */}
          <div className="pt-4 border-t border-slate-200 space-y-2 text-xs text-slate-600">
            <p className="font-semibold text-slate-800">Espacio de trabajo</p>
            <div className="flex justify-between gap-2">
              <span className="text-slate-500">Sesiones visibles</span>
              <span className="font-mono tabular-nums font-medium text-slate-800">
                {cloudSessions.length}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-slate-500">Mejoras extraídas</span>
              <span className="font-mono tabular-nums font-medium text-slate-800">
                {totalImprovements} acciones
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-slate-500">Cuenta</span>
              <span className="font-medium text-slate-800 text-right truncate max-w-[140px]">
                {user ? user.displayName || user.email || 'Conectada' : 'Sin conectar'}
              </span>
            </div>
          </div>
        </aside>

        {/* Área principal de contenido */}
        <main className="min-w-0 space-y-5">
          {authError && (
            <div className="bg-rose-50 border border-rose-200 rounded-lg p-3.5 text-xs sm:text-sm text-rose-800 flex items-center justify-between gap-3">
              <span>{authError}</span>
              <button
                type="button"
                onClick={() => setAuthError(null)}
                className="text-xs font-medium underline cursor-pointer shrink-0"
              >
                Cerrar
              </button>
            </div>
          )}

          {!user ? (
            <section className="bg-white border border-slate-200 rounded-lg p-8 sm:p-10 space-y-4">
              <p className="font-mono text-xs text-slate-500 uppercase tracking-wider">
                Espacio privado en Firebase
              </p>
              <h2 className="text-xl font-semibold text-slate-900">
                Sube audios o notas privadas y compártelos con tu equipo
              </h2>
              <p className="text-sm text-slate-600 max-w-2xl leading-relaxed">
                Tus archivos y transcripciones no viven en el código fuente. Inicia sesión con
                Google para subir tus grabaciones (una o varias a la vez), generar la transcripción
                estructurada y compartir el espacio con amigos invitados por correo.
              </p>
              <div className="pt-2">
                <button
                  type="button"
                  onClick={() => void handleSignIn()}
                  className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-md bg-slate-900 text-white hover:bg-slate-800 transition-colors cursor-pointer"
                >
                  <LogIn className="w-4 h-4" />
                  <span>Iniciar sesión con Google</span>
                </button>
              </div>
            </section>
          ) : isLoadingCloud ? (
            <section className="bg-white border border-slate-200 rounded-lg p-10 text-center text-sm text-slate-500">
              Cargando tus sesiones desde Firebase...
            </section>
          ) : cloudSessions.length === 0 ? (
            <section className="bg-white border border-slate-200 rounded-lg p-8 sm:p-10 space-y-4">
              <p className="font-mono text-xs text-slate-500 uppercase tracking-wider">
                Cuenta conectada · {user.email}
              </p>
              <h2 className="text-xl font-semibold text-slate-900">
                Tu espacio está listo para recibir audios o notas
              </h2>
              <p className="text-sm text-slate-600 max-w-2xl leading-relaxed">
                Haz clic en el botón de abajo para subir tus archivos de audio (puedes seleccionar
                varios a la vez), grabar una nota de voz o pegar apuntes. Luego podrás invitar a
                amigos desde el botón Compartir.
              </p>
              <div className="pt-2">
                <button
                  type="button"
                  onClick={() => setIsNewModalOpen(true)}
                  className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-md bg-slate-900 text-white hover:bg-slate-800 transition-colors cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>Subir audios o notas</span>
                </button>
              </div>
            </section>
          ) : currentSession ? (
            <>
              {/* Cabecera + Reproductor del audio activo */}
              <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <p className="font-mono text-xs text-slate-500 uppercase tracking-wider truncate">
                      {currentSession.sourceType === 'audio'
                        ? 'Audio procesado'
                        : 'Notas procesadas'}{' '}
                      · {currentSession.sourceFileName}
                      {!isCurrentSessionOwner ? ' · Compartido contigo (solo lectura)' : ''}
                    </p>
                    <h2 className="text-lg sm:text-xl font-semibold text-slate-900">
                      {currentSession.title}
                    </h2>
                    <p className="text-sm text-slate-600">{currentSession.focusSummary}</p>
                  </div>

                  {isCurrentSessionOwner && (
                    <div className="shrink-0 flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setIsShareModalOpen(true)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-200 text-slate-700 hover:bg-slate-50 cursor-pointer"
                      >
                        <Share2 className="w-3.5 h-3.5" />
                        <span>
                          Compartir
                          {currentSession.sharedWithEmails.length > 0
                            ? ` (${currentSession.sharedWithEmails.length})`
                            : ''}
                        </span>
                      </button>

                      {confirmDeleteId === currentSession.id ? (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void handleDeleteCloudSession(currentSession.id)}
                            className="px-2.5 py-1 text-xs font-medium rounded-md bg-rose-600 text-white hover:bg-rose-700 cursor-pointer"
                          >
                            Confirmar eliminar
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="px-2.5 py-1 text-xs font-medium rounded-md border border-slate-300 text-slate-700 hover:bg-slate-50 cursor-pointer"
                          >
                            Cancelar
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(currentSession.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-200 text-slate-600 hover:text-rose-700 hover:border-rose-200 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Eliminar</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {audioUrls[currentSession.id] ? (
                  <div className="pt-2 border-t border-slate-100">
                    <audio
                      key={currentSession.id}
                      controls
                      preload="metadata"
                      src={audioUrls[currentSession.id]}
                      className="w-full h-10"
                    >
                      Tu navegador no soporta la reproducción de audio.
                    </audio>
                  </div>
                ) : currentSession.sourceType === 'audio' ? (
                  <p className="pt-2 border-t border-slate-100 text-xs text-slate-500">
                    Transcripción y mejoras sincronizadas en Firebase. El audio se reproduce desde
                    el navegador donde fue subido.
                  </p>
                ) : null}
              </section>

              {/* Bloques de transcripción */}
              {filteredSegments.length === 0 ? (
                <section className="bg-white border border-slate-200 rounded-lg p-10 text-center space-y-3">
                  <p className="text-base font-medium text-slate-900">
                    Sin coincidencias en {currentSession.title}
                  </p>
                  <p className="text-sm text-slate-500">
                    No se encontraron fragmentos que coincidan con «{searchQuery}». Prueba con otra
                    palabra o revisa otro registro en la barra lateral.
                  </p>
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium rounded-md border border-slate-300 text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    <RotateCcw className="w-4 h-4" />
                    <span>Limpiar búsqueda</span>
                  </button>
                </section>
              ) : (
                <section className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-200">
                  <div className="px-5 py-3 flex flex-wrap items-center justify-between gap-3 bg-slate-50/70 rounded-t-lg">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setSessionViewMode('structured')}
                        className={`px-2.5 py-1 text-xs font-medium rounded-md cursor-pointer ${
                          sessionViewMode === 'structured'
                            ? 'bg-slate-900 text-white'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Por tema e interviniente
                      </button>
                      <button
                        type="button"
                        onClick={() => setSessionViewMode('raw')}
                        className={`px-2.5 py-1 text-xs font-medium rounded-md cursor-pointer ${
                          sessionViewMode === 'raw'
                            ? 'bg-slate-900 text-white'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Transcripción íntegra
                      </button>
                    </div>

                    <span className="font-mono text-xs tabular-nums text-slate-500">
                      {filteredSegments.length} intervenciones
                    </span>
                  </div>

                  {sessionViewMode === 'raw' ? (
                    <div className="p-5">
                      <p className="text-sm leading-relaxed text-slate-700 whitespace-pre-wrap">
                        {currentSession.rawTranscript}
                      </p>
                    </div>
                  ) : (
                    filteredSegments.map((segment, index) => {
                      const isPrimarySpeaker =
                        segment.speaker.toLowerCase().includes('asesor') ||
                        segment.speaker.toLowerCase().includes('cliente');
                      return (
                        <article
                          key={segment.id}
                          className="p-5 space-y-2.5 hover:bg-slate-50/60 transition-colors"
                        >
                          <div className="flex flex-wrap items-baseline justify-between gap-2">
                            <div className="flex flex-wrap items-baseline gap-2.5">
                              <span className="font-mono text-xs tabular-nums text-slate-400">
                                {String(index + 1).padStart(2, '0')}
                              </span>
                              <h4 className="text-sm font-semibold text-slate-900">
                                {segment.topic}
                              </h4>
                            </div>
                            <span
                              className={`text-xs font-medium ${
                                isPrimarySpeaker ? 'text-amber-700' : 'text-slate-600'
                              }`}
                            >
                              {segment.speaker}
                            </span>
                          </div>

                          <p className="text-sm leading-relaxed text-slate-700">{segment.text}</p>

                          {segment.quote && (
                            <blockquote className="mt-2 pt-2 border-t border-slate-100 text-sm italic text-slate-800">
                              {segment.quote}
                            </blockquote>
                          )}
                        </article>
                      );
                    })
                  )}
                </section>
              )}

              {/* Mejoras extraídas específicamente de esta sesión */}
              {currentSession.improvements.length > 0 && (
                <section className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-200">
                  <div className="px-5 py-3.5 flex items-center justify-between gap-4 bg-slate-50/70 rounded-t-lg">
                    <h3 className="text-sm font-semibold text-slate-800">
                      Mejoras detectadas en esta sesión
                    </h3>
                    <span className="font-mono text-xs tabular-nums text-slate-500">
                      {currentSession.improvements.length} acciones
                    </span>
                  </div>
                  {currentSession.improvements.map((item) => {
                    const checked = completedIds.includes(item.id);
                    return (
                      <div key={item.id} className="p-5 flex items-start gap-3">
                        <button
                          type="button"
                          onClick={() => toggleCompleted(item.id)}
                          aria-label={`Marcar "${item.title}" como ${
                            checked ? 'pendiente' : 'completada'
                          }`}
                          className="mt-0.5 text-slate-500 hover:text-slate-900 shrink-0 cursor-pointer"
                        >
                          {checked ? (
                            <CheckSquare className="w-5 h-5 text-emerald-600" />
                          ) : (
                            <Square className="w-5 h-5" />
                          )}
                        </button>
                        <div className="min-w-0 flex-1 space-y-2">
                          <div className="flex flex-wrap items-baseline justify-between gap-2">
                            <h4
                              className={`text-sm font-semibold ${
                                checked ? 'line-through text-slate-400' : 'text-slate-900'
                              }`}
                            >
                              {item.title}
                            </h4>
                            <span className="text-xs font-medium text-slate-500">
                              {CATEGORY_LABELS[item.category]}
                            </span>
                          </div>
                          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs sm:text-sm">
                            <div>
                              <p className="font-medium text-slate-500 text-xs">Situación</p>
                              <p className="text-slate-700 leading-relaxed">{item.situation}</p>
                            </div>
                            <div>
                              <p className="font-medium text-slate-500 text-xs">Acción</p>
                              <p className="text-slate-900 leading-relaxed">{item.action}</p>
                            </div>
                            <div>
                              <p className="font-medium text-slate-500 text-xs">Impacto</p>
                              <p className="text-slate-700 leading-relaxed">{item.impact}</p>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </section>
              )}

              {/* Tarjetas de estrategia si existen en esta sesión */}
              {currentSession.playbookBlocks.length > 0 && (
                <section className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {currentSession.playbookBlocks.map((block) => (
                    <div
                      key={block.id}
                      className="bg-white border border-slate-200 rounded-lg p-5 space-y-3"
                    >
                      <div>
                        <h3 className="text-sm font-semibold text-slate-900">{block.title}</h3>
                        <p className="text-xs text-slate-500 mt-0.5">{block.subtitle}</p>
                      </div>
                      <dl className="space-y-2.5 pt-2 border-t border-slate-100 text-xs sm:text-sm">
                        {block.points.map((pt) => (
                          <div key={pt.label} className="space-y-0.5">
                            <dt className="font-medium text-slate-900">{pt.label}</dt>
                            <dd className="text-slate-600 leading-relaxed">{pt.detail}</dd>
                          </div>
                        ))}
                      </dl>
                    </div>
                  ))}
                </section>
              )}
            </>
          ) : (
            /* Vista: Síntesis accionable global de mejoras */
            <>
              <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h2 className="text-lg sm:text-xl font-semibold text-slate-900">
                      Síntesis de mejoras: Aplicación, Presentación y Landing
                    </h2>
                    <p className="text-sm text-slate-600 mt-0.5">
                      Acciones acumuladas de tus sesiones y las compartidas contigo.
                    </p>
                  </div>

                  <div className="font-mono text-xs tabular-nums text-slate-600 shrink-0">
                    {completedCount} de {totalImprovements} completadas
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-slate-100">
                  {(
                    [
                      { id: 'all', label: 'Todas las áreas', icon: ListChecks },
                      { id: 'app', label: 'Mejoras de la aplicación', icon: Smartphone },
                      {
                        id: 'presentation',
                        label: 'Presentación y ventas',
                        icon: Megaphone,
                      },
                      { id: 'landing', label: 'Landing y precios', icon: LayoutTemplate },
                    ] as const
                  ).map((tab) => {
                    const Icon = tab.icon;
                    const active = categoryFilter === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setCategoryFilter(tab.id)}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs sm:text-sm font-medium rounded-md border transition-colors cursor-pointer ${
                          active
                            ? 'bg-slate-900 text-white border-slate-900'
                            : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5" />
                        <span>{tab.label}</span>
                      </button>
                    );
                  })}
                </div>
              </section>

              {filteredImprovements.length === 0 ? (
                <section className="bg-white border border-slate-200 rounded-lg p-10 text-center space-y-3">
                  <p className="text-base font-medium text-slate-900">
                    Sin mejoras coincidentes
                  </p>
                  <p className="text-sm text-slate-500">
                    No hay acciones registradas con los filtros actuales.
                  </p>
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium rounded-md border border-slate-300 text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    <RotateCcw className="w-4 h-4" />
                    <span>Restablecer filtros</span>
                  </button>
                </section>
              ) : (
                <section className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-200">
                  {filteredImprovements.map((item) => {
                    const checked = completedIds.includes(item.id);
                    return (
                      <div
                        key={item.id}
                        className={`p-5 transition-colors ${
                          checked ? 'bg-slate-50/80' : 'hover:bg-slate-50/40'
                        }`}
                      >
                        <div className="flex items-start gap-3">
                          <button
                            type="button"
                            onClick={() => toggleCompleted(item.id)}
                            aria-label={`Marcar "${item.title}" como ${
                              checked ? 'pendiente' : 'completada'
                            }`}
                            className="mt-0.5 text-slate-500 hover:text-slate-900 shrink-0 cursor-pointer"
                          >
                            {checked ? (
                              <CheckSquare className="w-5 h-5 text-emerald-600" />
                            ) : (
                              <Square className="w-5 h-5" />
                            )}
                          </button>

                          <div className="min-w-0 flex-1 space-y-2.5">
                            <div className="flex flex-wrap items-baseline justify-between gap-2">
                              <h3
                                className={`text-sm sm:text-base font-semibold ${
                                  checked ? 'line-through text-slate-400' : 'text-slate-900'
                                }`}
                              >
                                {item.title}
                              </h3>
                              <span className="text-xs font-medium text-slate-500">
                                {CATEGORY_LABELS[item.category]} · {item.audioSource}
                              </span>
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs sm:text-sm pt-1">
                              <div className="space-y-0.5">
                                <p className="font-medium text-slate-500 text-xs">
                                  Situación actual
                                </p>
                                <p className="text-slate-700 leading-relaxed">{item.situation}</p>
                              </div>
                              <div className="space-y-0.5">
                                <p className="font-medium text-slate-500 text-xs">
                                  Cambio propuesto
                                </p>
                                <p className="text-slate-900 leading-relaxed">{item.action}</p>
                              </div>
                              <div className="space-y-0.5">
                                <p className="font-medium text-slate-500 text-xs">
                                  Impacto esperado
                                </p>
                                <p className="text-slate-700 leading-relaxed">{item.impact}</p>
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </section>
              )}

              {allPlaybookBlocks.length > 0 && (
                <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  {allPlaybookBlocks.map((block) => (
                    <div
                      key={block.id}
                      className="bg-white border border-slate-200 rounded-lg p-5 space-y-3"
                    >
                      <div>
                        <h3 className="text-sm font-semibold text-slate-900">{block.title}</h3>
                        <p className="text-xs text-slate-500 mt-0.5">{block.subtitle}</p>
                      </div>
                      <dl className="space-y-2.5 pt-2 border-t border-slate-100 text-xs sm:text-sm">
                        {block.points.map((pt) => (
                          <div key={pt.label} className="space-y-0.5">
                            <dt className="font-medium text-slate-900">{pt.label}</dt>
                            <dd className="text-slate-600 leading-relaxed">{pt.detail}</dd>
                          </div>
                        ))}
                      </dl>
                    </div>
                  ))}
                </section>
              )}
            </>
          )}
        </main>
      </div>

      {isNewModalOpen && (
        <NewSessionPanel
          user={user}
          onSignIn={handleSignIn}
          onClose={() => setIsNewModalOpen(false)}
          onSessionsCreated={handleSessionsCreated}
        />
      )}

      {isShareModalOpen && ownedSessions.length > 0 && (
        <ShareWorkspaceModal
          ownedSessions={ownedSessions}
          onClose={() => setIsShareModalOpen(false)}
          onUpdatedSessions={handleUpdatedSharing}
        />
      )}
    </div>
  );
}

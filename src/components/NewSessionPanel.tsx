import { useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  FileAudio,
  FileText,
  Loader2,
  LogIn,
  Mic,
  Square,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import type {
  ImprovementItem,
  PlaybookBlock,
  SpeakerRole,
  TranscriptSegment,
} from '../data/transcriptions';
import { saveLocalAudioBlob } from '../lib/audioCache';
import { createCloudSession, type CloudSession } from '../lib/firebase';

interface NewSessionPanelProps {
  user: User | null;
  onSignIn: () => Promise<void>;
  onClose: () => void;
  onSessionsCreated: (sessions: CloudSession[]) => void;
}

interface ProcessApiResponse {
  rawTranscript: string;
  structured: {
    title: string;
    subtitle: string;
    focusSummary: string;
    segments: Array<{
      topic: string;
      speaker: string;
      text: string;
      quote?: string;
    }>;
    improvements: Array<{
      category: 'app' | 'presentation' | 'landing';
      title: string;
      situation: string;
      action: string;
      impact: string;
    }>;
    playbookBlocks: Array<{
      title: string;
      subtitle: string;
      points: Array<{
        label: string;
        detail: string;
      }>;
    }>;
  };
}

export function NewSessionPanel({
  user,
  onSignIn,
  onClose,
  onSessionsCreated,
}: NewSessionPanelProps) {
  const [mode, setMode] = useState<'audio' | 'notes'>('audio');
  const [title, setTitle] = useState('');
  const [notesContext, setNotesContext] = useState('');
  const [notesText, setNotesText] = useState('');
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [isProcessing, setIsProcessing] = useState(false);
  const [statusLabel, setStatusLabel] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (files.length > 0) {
      setSelectedFiles((prev) => [...prev, ...files]);
      setErrorMessage(null);
    }
    e.target.value = '';
  };

  const removeFileAt = (idx: number) => {
    setSelectedFiles((prev) => prev.filter((_, i) => i !== idx));
  };

  const startRecording = async () => {
    setErrorMessage(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      recordedChunksRef.current = [];

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) {
          recordedChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = () => {
        stream.getTracks().forEach((track) => track.stop());
        if (timerRef.current) {
          window.clearInterval(timerRef.current);
          timerRef.current = null;
        }
        const blob = new Blob(recordedChunksRef.current, {
          type: recorder.mimeType || 'audio/webm',
        });
        const ext = (recorder.mimeType || '').includes('mp4') ? 'm4a' : 'webm';
        const recordedFile = new File([blob], `nota-voz-${Date.now()}.${ext}`, {
          type: blob.type,
        });
        setSelectedFiles((prev) => [...prev, recordedFile]);
        setIsRecording(false);
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      setIsRecording(true);
      setRecordingSeconds(0);
      timerRef.current = window.setInterval(() => {
        setRecordingSeconds((prev) => prev + 1);
      }, 1000);
    } catch {
      setErrorMessage(
        'No se pudo acceder al micrófono. Verifica los permisos del navegador o selecciona un archivo de audio.',
      );
    }
  };

  const stopRecording = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
  };

  const formatTimer = (secs: number) => {
    const mins = Math.floor(secs / 60);
    const rem = secs % 60;
    return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  };

  const buildSessionPayload = (
    sessionId: string,
    ownerId: string,
    sourceType: 'audio' | 'notes',
    sourceFileName: string,
    apiResult: ProcessApiResponse,
    fallbackTitle: string,
    localAudioUrl?: string,
  ): CloudSession => {
    const finalTitle = apiResult.structured.title || fallbackTitle || 'Nueva sesión';

    const segments: TranscriptSegment[] = apiResult.structured.segments.map((seg, idx) => ({
      id: `${sessionId}-seg-${idx + 1}`,
      topic: seg.topic,
      speaker: seg.speaker as SpeakerRole,
      text: seg.text,
      ...(seg.quote ? { quote: seg.quote } : {}),
    }));

    const improvements: ImprovementItem[] = apiResult.structured.improvements.map((imp, idx) => ({
      id: `${sessionId}-imp-${idx + 1}`,
      category: imp.category,
      audioSource: finalTitle,
      title: imp.title,
      situation: imp.situation,
      action: imp.action,
      impact: imp.impact,
    }));

    const playbookBlocks: PlaybookBlock[] = (apiResult.structured.playbookBlocks || []).map(
      (blk, idx) => ({
        id: `${sessionId}-pb-${idx + 1}`,
        title: blk.title,
        subtitle: blk.subtitle,
        points: blk.points,
      }),
    );

    return {
      id: sessionId,
      ownerId,
      sharedWithEmails: [],
      title: finalTitle,
      subtitle: apiResult.structured.subtitle,
      sourceType,
      sourceFileName,
      focusSummary: apiResult.structured.focusSummary,
      rawTranscript: apiResult.rawTranscript,
      segments,
      improvements,
      playbookBlocks,
      createdAtMs: Date.now(),
      localAudioUrl,
    };
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    if (!user) {
      setErrorMessage('Inicia sesión con Google para procesar y guardar tus sesiones en Firebase.');
      return;
    }

    if (mode === 'audio' && selectedFiles.length === 0) {
      setErrorMessage('Selecciona o graba al menos un archivo de audio antes de continuar.');
      return;
    }

    if (mode === 'notes' && !notesText.trim()) {
      setErrorMessage('Escribe o pega las notas antes de continuar.');
      return;
    }

    setIsProcessing(true);
    const createdList: CloudSession[] = [];

    const parseApiResponse = async (res: Response): Promise<ProcessApiResponse> => {
      const rawBody = await res.text();
      let parsed: (ProcessApiResponse & { error?: string }) | null = null;
      try {
        parsed = JSON.parse(rawBody) as ProcessApiResponse & { error?: string };
      } catch {
        const trimmed = rawBody.trim().toLowerCase();
        if (trimmed.startsWith('<!doctype') || trimmed.startsWith('<html')) {
          throw new Error(
            'El servidor devolvió una página HTML en lugar de JSON. Si estás usando la URL publicada anterior, vuelve a publicar la app; si el archivo es muy grande, prueba con un audio menor a 20 MB.',
          );
        }
        throw new Error(`Respuesta inesperada del servidor (HTTP ${res.status}).`);
      }

      if (!res.ok) {
        throw new Error(parsed?.error || `Error del servidor (HTTP ${res.status}).`);
      }
      return parsed;
    };

    try {
      if (mode === 'audio') {
        for (let i = 0; i < selectedFiles.length; i += 1) {
          const file = selectedFiles[i];
          const prefix =
            selectedFiles.length > 1 ? `(${i + 1} de ${selectedFiles.length}) ` : '';
          setStatusLabel(`${prefix}Transcribiendo y analizando ${file.name}...`);

          const formData = new FormData();
          formData.append('audio', file);
          const suggestedTitle =
            selectedFiles.length > 1 && title.trim()
              ? `${title.trim()} · Parte ${i + 1}`
              : title.trim();
          if (suggestedTitle) formData.append('title', suggestedTitle);
          if (notesContext.trim()) formData.append('notesContext', notesContext.trim());

          const res = await fetch('/api/process-audio', {
            method: 'POST',
            body: formData,
          });

          const data = await parseApiResponse(res);

          setStatusLabel(`${prefix}Guardando en Firebase Firestore...`);
          const sessionId = `session-${Date.now()}-${i + 1}`;
          await saveLocalAudioBlob(sessionId, file);
          const localAudioUrl = URL.createObjectURL(file);

          const sessionObj = buildSessionPayload(
            sessionId,
            user.uid,
            'audio',
            file.name,
            data,
            suggestedTitle || file.name,
            localAudioUrl,
          );

          await createCloudSession({
            sessionId: sessionObj.id,
            ownerId: sessionObj.ownerId,
            title: sessionObj.title,
            subtitle: sessionObj.subtitle,
            sourceType: sessionObj.sourceType,
            sourceFileName: sessionObj.sourceFileName,
            focusSummary: sessionObj.focusSummary,
            rawTranscript: sessionObj.rawTranscript,
            segments: sessionObj.segments,
            improvements: sessionObj.improvements,
            playbookBlocks: sessionObj.playbookBlocks,
          });

          createdList.push(sessionObj);
        }
      } else {
        setStatusLabel('Analizando y estructurando tus notas...');
        const res = await fetch('/api/process-notes', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: title.trim() || undefined,
            notesText: notesText.trim(),
          }),
        });

        const data = await parseApiResponse(res);

        setStatusLabel('Guardando en Firebase Firestore...');
        const sessionId = `session-${Date.now()}`;
        const sessionObj = buildSessionPayload(
          sessionId,
          user.uid,
          'notes',
          'Notas escritas',
          data,
          title.trim() || 'Notas de reunión',
        );

        await createCloudSession({
          sessionId: sessionObj.id,
          ownerId: sessionObj.ownerId,
          title: sessionObj.title,
          subtitle: sessionObj.subtitle,
          sourceType: sessionObj.sourceType,
          sourceFileName: sessionObj.sourceFileName,
          focusSummary: sessionObj.focusSummary,
          rawTranscript: sessionObj.rawTranscript,
          segments: sessionObj.segments,
          improvements: sessionObj.improvements,
          playbookBlocks: sessionObj.playbookBlocks,
        });

        createdList.push(sessionObj);
      }

      onSessionsCreated(createdList);
    } catch (err) {
      if (createdList.length > 0) {
        onSessionsCreated(createdList);
      }
      setErrorMessage(
        err instanceof Error ? err.message : 'Ocurrió un error al procesar y guardar la sesión.',
      );
    } finally {
      setIsProcessing(false);
      setStatusLabel('');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="new-session-title"
    >
      <div className="bg-white border border-slate-200 rounded-lg max-w-xl w-full max-h-[90vh] overflow-y-auto">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div>
            <h2 id="new-session-title" className="text-base font-semibold text-slate-900">
              Agregar audios o notas
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Puedes subir uno o varios audios a la vez; se transcriben, estructuran y guardan en
              Firebase.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isProcessing}
            className="text-slate-400 hover:text-slate-700 p-1 rounded-md cursor-pointer disabled:opacity-50"
            aria-label="Cerrar"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {!user && (
            <div className="bg-slate-50 border border-slate-200 rounded-md p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="text-xs text-slate-700 space-y-0.5">
                <p className="font-semibold text-slate-900">Conecta tu cuenta de Google</p>
                <p>Necesitas iniciar sesión para guardar grabaciones y notas en tu Firebase.</p>
              </div>
              <button
                type="button"
                onClick={() => void onSignIn()}
                className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-slate-900 text-white hover:bg-slate-800 cursor-pointer"
              >
                <LogIn className="w-3.5 h-3.5" />
                <span>Iniciar sesión</span>
              </button>
            </div>
          )}

          {/* Selector de entrada */}
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => {
                setMode('audio');
                setErrorMessage(null);
              }}
              className={`px-3 py-2 text-sm font-medium rounded-md border flex items-center justify-center gap-2 transition-colors cursor-pointer ${
                mode === 'audio'
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
              }`}
            >
              <FileAudio className="w-4 h-4" />
              <span>Subir o grabar audio</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('notes');
                setErrorMessage(null);
              }}
              className={`px-3 py-2 text-sm font-medium rounded-md border flex items-center justify-center gap-2 transition-colors cursor-pointer ${
                mode === 'notes'
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
              }`}
            >
              <FileText className="w-4 h-4" />
              <span>Pegar o escribir notas</span>
            </button>
          </div>

          <div>
            <label htmlFor="session-title" className="block text-xs font-medium text-slate-700 mb-1">
              Título opcional (o prefijo si subes varios audios)
            </label>
            <input
              id="session-title"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={140}
              placeholder="Ej. Reunión con cliente · Mejoras app y ventas"
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-slate-400"
            />
          </div>

          {mode === 'audio' ? (
            <div className="space-y-3">
              <div className="border border-dashed border-slate-300 rounded-md p-4 bg-slate-50/70 space-y-3">
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept="audio/*,.m4a,.mp3,.wav,.ogg,.webm"
                  onChange={handleFileChange}
                  className="hidden"
                />

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={isRecording || isProcessing}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs sm:text-sm font-medium rounded-md border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
                  >
                    <Upload className="w-4 h-4" />
                    <span>Elegir uno o varios audios</span>
                  </button>

                  {!isRecording ? (
                    <button
                      type="button"
                      onClick={() => void startRecording()}
                      disabled={isProcessing}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs sm:text-sm font-medium rounded-md border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
                    >
                      <Mic className="w-4 h-4 text-rose-600" />
                      <span>Grabar con micrófono</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={stopRecording}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs sm:text-sm font-medium rounded-md bg-rose-600 text-white hover:bg-rose-700 cursor-pointer"
                    >
                      <Square className="w-3.5 h-3.5 fill-current" />
                      <span className="font-mono tabular-nums">
                        Detener ({formatTimer(recordingSeconds)})
                      </span>
                    </button>
                  )}
                </div>

                {selectedFiles.length > 0 ? (
                  <ul className="divide-y divide-slate-200 bg-white border border-slate-200 rounded-md">
                    {selectedFiles.map((file, idx) => (
                      <li
                        key={`${file.name}-${idx}`}
                        className="px-3 py-2 flex items-center justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0">
                          <p className="font-mono text-slate-800 truncate">{file.name}</p>
                          <p className="text-slate-500 font-mono tabular-nums">
                            {(file.size / (1024 * 1024)).toFixed(2)} MB
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => removeFileAt(idx)}
                          disabled={isProcessing}
                          className="text-slate-400 hover:text-rose-600 p-1 cursor-pointer disabled:opacity-50"
                          aria-label={`Quitar ${file.name}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs text-slate-500">
                    Formatos admitidos: .m4a, .mp3, .wav, .ogg o .webm (máximo 50 MB por archivo).
                  </p>
                )}
              </div>

              <div>
                <label
                  htmlFor="audio-context"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Contexto o intervinientes (opcional)
                </label>
                <input
                  id="audio-context"
                  type="text"
                  value={notesContext}
                  onChange={(e) => setNotesContext(e.target.value)}
                  maxLength={300}
                  placeholder="Ej. Reunión con cliente sobre mejoras de aplicación, presentación y landing"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-slate-400"
                />
              </div>
            </div>
          ) : (
            <div>
              <label htmlFor="raw-notes" className="block text-xs font-medium text-slate-700 mb-1">
                Notas o minuta de reunión
              </label>
              <textarea
                id="raw-notes"
                rows={7}
                value={notesText}
                onChange={(e) => setNotesText(e.target.value)}
                maxLength={75000}
                placeholder="Pega aquí tus apuntes, transcripciones sin formato o feedback del cliente..."
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-slate-400 resize-y"
              />
            </div>
          )}

          {errorMessage && (
            <div className="p-3 rounded-md bg-rose-50 border border-rose-200 text-xs text-rose-800">
              {errorMessage}
            </div>
          )}

          {isProcessing && statusLabel && (
            <div className="p-3 rounded-md bg-slate-50 border border-slate-200 text-xs text-slate-700 flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin text-slate-700 shrink-0" />
              <span>{statusLabel}</span>
            </div>
          )}

          <div className="pt-2 border-t border-slate-200 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isProcessing}
              className="px-3.5 py-2 text-sm font-medium rounded-md border border-slate-300 text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={isProcessing || isRecording || !user}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium rounded-md bg-slate-900 text-white hover:bg-slate-800 cursor-pointer disabled:opacity-50"
            >
              {isProcessing ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Procesando...</span>
                </>
              ) : (
                <span>
                  {mode === 'audio' && selectedFiles.length > 1
                    ? `Procesar ${selectedFiles.length} audios`
                    : 'Procesar y guardar'}
                </span>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

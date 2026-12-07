import { useState, type FormEvent } from 'react';
import { Check, Copy, Loader2, Trash2, UserPlus, Users, X } from 'lucide-react';
import { normalizeEmailList, updateSessionSharing, type CloudSession } from '../lib/firebase';

interface ShareWorkspaceModalProps {
  ownedSessions: CloudSession[];
  onClose: () => void;
  onUpdatedSessions: (updatedMap: Record<string, string[]>) => void;
}

export function ShareWorkspaceModal({
  ownedSessions,
  onClose,
  onUpdatedSessions,
}: ShareWorkspaceModalProps) {
  const initialEmails = normalizeEmailList(
    ownedSessions.flatMap((s) => s.sharedWithEmails ?? []),
  );
  const [emails, setEmails] = useState<string[]>(initialEmails);
  const [newEmail, setNewEmail] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const shareUrl = typeof window !== 'undefined' ? window.location.origin : '';

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      // Ignorar si el portapapeles está bloqueado
    }
  };

  const syncEmailsAcrossOwnedSessions = async (nextList: string[]) => {
    setIsSaving(true);
    setErrorMessage(null);
    try {
      const clean = normalizeEmailList(nextList);
      await Promise.all(
        ownedSessions.map((s) => updateSessionSharing(s.id, clean)),
      );
      const updatedMap: Record<string, string[]> = {};
      for (const s of ownedSessions) {
        updatedMap[s.id] = clean;
      }
      setEmails(clean);
      onUpdatedSessions(updatedMap);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'No se pudieron actualizar los permisos compartidos.',
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleAddEmail = async (e: FormEvent) => {
    e.preventDefault();
    const candidate = newEmail.trim().toLowerCase();
    if (!candidate || !candidate.includes('@')) {
      setErrorMessage('Ingresa un correo de Google válido.');
      return;
    }
    if (emails.length >= 10) {
      setErrorMessage('Puedes compartir hasta con 10 correos por espacio.');
      return;
    }
    if (emails.includes(candidate)) {
      setNewEmail('');
      return;
    }
    const next = [...emails, candidate];
    setNewEmail('');
    await syncEmailsAcrossOwnedSessions(next);
  };

  const handleRemoveEmail = async (emailToRemove: string) => {
    const next = emails.filter((e) => e !== emailToRemove);
    await syncEmailsAcrossOwnedSessions(next);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="share-workspace-title"
    >
      <div className="bg-white border border-slate-200 rounded-lg max-w-lg w-full">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <Users className="w-5 h-5 text-slate-700" />
            <div>
              <h2 id="share-workspace-title" className="text-base font-semibold text-slate-900">
                Compartir espacio con amigos
              </h2>
              <p className="text-xs text-slate-500">
                Acceso de lectura sincronizado en Firebase para tus {ownedSessions.length} sesiones.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isSaving}
            className="text-slate-400 hover:text-slate-700 p-1 rounded-md cursor-pointer disabled:opacity-50"
            aria-label="Cerrar"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-5">
          {/* Paso 1: Invitar por correo Google */}
          <form onSubmit={handleAddEmail} className="space-y-2">
            <label htmlFor="invite-email" className="block text-xs font-medium text-slate-700">
              1. Invita a tus amigos por su correo de Google (máximo 10)
            </label>
            <div className="flex items-center gap-2">
              <input
                id="invite-email"
                type="email"
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                placeholder="amigo@gmail.com"
                disabled={isSaving}
                className="flex-1 px-3 py-2 text-sm border border-slate-200 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-slate-400"
              />
              <button
                type="submit"
                disabled={isSaving || !newEmail.trim()}
                className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium rounded-md bg-slate-900 text-white hover:bg-slate-800 cursor-pointer disabled:opacity-50"
              >
                {isSaving ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <UserPlus className="w-4 h-4" />
                )}
                <span>Invitar</span>
              </button>
            </div>
          </form>

          {errorMessage && (
            <div className="p-3 rounded-md bg-rose-50 border border-rose-200 text-xs text-rose-800">
              {errorMessage}
            </div>
          )}

          {/* Lista de colaboradores invitados */}
          <div className="space-y-2">
            <p className="text-xs font-medium text-slate-700">
              Personas con acceso ({emails.length}/10)
            </p>
            {emails.length === 0 ? (
              <p className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-md p-3">
                Todavía no hay invitados. Tus sesiones son privadas solo para tu cuenta.
              </p>
            ) : (
              <ul className="divide-y divide-slate-200 border border-slate-200 rounded-md">
                {emails.map((email) => (
                  <li
                    key={email}
                    className="px-3 py-2 flex items-center justify-between gap-2 text-sm"
                  >
                    <span className="text-slate-800 truncate">{email}</span>
                    <button
                      type="button"
                      onClick={() => void handleRemoveEmail(email)}
                      disabled={isSaving}
                      className="text-slate-400 hover:text-rose-600 p-1 cursor-pointer disabled:opacity-50"
                      aria-label={`Quitar acceso a ${email}`}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Paso 2: Copiar enlace de la app */}
          <div className="pt-3 border-t border-slate-200 space-y-2">
            <p className="text-xs font-medium text-slate-700">
              2. Envíales el enlace de la aplicación publicada
            </p>
            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                value={shareUrl}
                className="flex-1 px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-md text-slate-700"
              />
              <button
                type="button"
                onClick={() => void handleCopyUrl()}
                className="whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 cursor-pointer"
              >
                {copiedLink ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Copiado</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copiar enlace</span>
                  </>
                )}
              </button>
            </div>
            <p className="text-xs text-slate-500">
              Cuando abran el enlace e inicien sesión con su cuenta de Google, verán
              automáticamente tus transcripciones, mejoras y estrategias en modo lectura.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

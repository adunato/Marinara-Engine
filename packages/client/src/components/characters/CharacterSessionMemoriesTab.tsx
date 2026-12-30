import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, Check, Eraser, Loader2, Pencil, Trash2, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useCharacter, useUpdateCharacter } from "../../hooks/use-characters";
import { showConfirmDialog } from "../../lib/app-dialogs";

interface CharacterSessionMemoriesTabProps {
  characterId: string;
}

type ExtensionRecord = Record<string, unknown>;

function isRecord(value: unknown): value is ExtensionRecord {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function getExtensions(value: unknown): ExtensionRecord {
  if (!isRecord(value)) return {};
  const data = typeof value.data === "string" ? parseJson(value.data) : value.data;
  return isRecord(data) && isRecord(data.extensions) ? data.extensions : {};
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function dateLabel(value: unknown, unknownLabel: string) {
  if (typeof value !== "string" || !value.trim()) return unknownLabel;
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function CharacterSessionMemoriesTab({ characterId }: CharacterSessionMemoriesTabProps) {
  const { t } = useTranslation();
  const characterQuery = useCharacter(characterId);
  const updateCharacter = useUpdateCharacter();
  const mutationQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [draftSummary, setDraftSummary] = useState("");
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const extensions = useMemo(() => getExtensions(characterQuery.data), [characterQuery.data]);
  const memories = useMemo(
    () => (Array.isArray(extensions.characterMemories) ? extensions.characterMemories : []),
    [extensions.characterMemories],
  );
  const savingEnabled = extensions.characterMemoriesEnabled !== false;

  useEffect(() => {
    if (editingIndex !== null && editingIndex >= memories.length) {
      setEditingIndex(null);
      setDraftSummary("");
    }
  }, [editingIndex, memories.length]);

  const persistExtensions = useCallback(
    (patch: ExtensionRecord, action: string) => {
      setPendingAction(action);
      setError(null);
      const next = mutationQueueRef.current
        .catch(() => undefined)
        .then(() =>
          // Like the summaries scenes save themselves, this is no new version of the card. The open
          // editor picks the change up from the refreshed character, unsaved edits included.
          updateCharacter.mutateAsync({ id: characterId, data: { extensions: patch }, skipVersionSnapshot: true }),
        );
      mutationQueueRef.current = next.then(
        () => undefined,
        () => undefined,
      );
      return next
        .catch((mutationError) => {
          const message = errorMessage(mutationError, t("ui.characters.sessionsmemories.saveFailed"));
          setError(message);
          toast.error(message);
          throw mutationError;
        })
        .finally(() => setPendingAction(null));
    },
    [characterId, t, updateCharacter],
  );

  const startEditing = (index: number) => {
    const entry = memories[index];
    if (!isRecord(entry) || typeof entry.summary !== "string") return;
    setEditingIndex(index);
    setDraftSummary(entry.summary);
    setError(null);
  };

  const saveSummary = async () => {
    if (editingIndex === null || !draftSummary.trim()) return;
    const entry = memories[editingIndex];
    if (!isRecord(entry)) return;
    const nextMemories = memories.map((memory, index) =>
      index === editingIndex ? { ...entry, summary: draftSummary.trim() } : memory,
    );
    try {
      await persistExtensions({ characterMemories: nextMemories }, `edit-${editingIndex}`);
      setEditingIndex(null);
      setDraftSummary("");
      toast.success(t("ui.characters.sessionsmemories.saved"));
    } catch {
      // The error is shown in the tab and as a toast by persistExtensions.
    }
  };

  const deleteMemory = async (index: number) => {
    if (
      !(await showConfirmDialog({
        title: t("ui.characters.sessionsmemories.delete"),
        message: t("ui.characters.sessionsmemories.deleteConfirmation"),
        confirmLabel: t("ui.characters.sessionsmemories.delete"),
        tone: "destructive",
      }))
    )
      return;
    try {
      await persistExtensions(
        { characterMemories: memories.filter((_memory, memoryIndex) => memoryIndex !== index) },
        `delete-${index}`,
      );
      if (editingIndex === index) {
        setEditingIndex(null);
        setDraftSummary("");
      }
      toast.success(t("ui.characters.sessionsmemories.deleted"));
    } catch {
      // The error is shown in the tab and as a toast by persistExtensions.
    }
  };

  const clearMemories = async () => {
    if (
      !memories.length ||
      !(await showConfirmDialog({
        title: t("ui.characters.sessionsmemories.clearAll"),
        message: t("ui.characters.sessionsmemories.clearConfirmation"),
        confirmLabel: t("ui.characters.sessionsmemories.clearAll"),
        tone: "destructive",
      }))
    )
      return;
    try {
      await persistExtensions({ characterMemories: [] }, "clear");
      setEditingIndex(null);
      setDraftSummary("");
      toast.success(t("ui.characters.sessionsmemories.cleared"));
    } catch {
      // The error is shown in the tab and as a toast by persistExtensions.
    }
  };

  const setSavingEnabled = async (enabled: boolean) => {
    try {
      await persistExtensions({ characterMemoriesEnabled: enabled }, "toggle");
      toast.success(t("ui.characters.sessionsmemories.settingSaved"));
    } catch {
      // The error is shown in the tab and as a toast by persistExtensions.
    }
  };

  if (characterQuery.isLoading) {
    return (
      <div className="flex min-h-64 items-center justify-center">
        <Loader2 className="animate-spin text-[var(--primary)]" />
      </div>
    );
  }

  if (characterQuery.isError) {
    return (
      <div
        role="alert"
        className="flex items-center gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-600"
      >
        <AlertTriangle size="1rem" />
        {t("ui.characters.sessionsmemories.loadFailed")}
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pb-8">
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--sidebar)]/20 p-4">
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-semibold">{t("ui.characters.sessionsmemories.title")}</h2>
            <p className="mt-1 text-xs text-[var(--muted-foreground)]">
              {t("ui.characters.sessionsmemories.description")}
            </p>
          </div>
          <label className="inline-flex items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              checked={savingEnabled}
              onChange={(event) => void setSavingEnabled(event.target.checked)}
              disabled={pendingAction !== null}
              className="size-4 accent-[var(--primary)]"
            />
            {t("ui.characters.sessionsmemories.enableSaving")}
          </label>
        </div>
        <p className="mt-2 text-xs text-[var(--muted-foreground)]">
          {t("ui.characters.sessionsmemories.settingDescription")}
        </p>
      </section>

      {error && (
        <div role="alert" className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-600">
          {error}
        </div>
      )}

      <section className="rounded-2xl border border-[var(--border)] bg-[var(--sidebar)]/20 p-4">
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-semibold">{t("ui.characters.sessionsmemories.listTitle")}</h3>
            <p className="text-xs text-[var(--muted-foreground)]">
              {t("ui.characters.sessionsmemories.count", { count: memories.length })}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void clearMemories()}
            disabled={!memories.length || pendingAction !== null}
            className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/30 px-2.5 py-1.5 text-xs font-medium text-red-600 hover:bg-red-500/10 disabled:opacity-50"
          >
            {pendingAction === "clear" ? (
              <Loader2 size="0.75rem" className="animate-spin" />
            ) : (
              <Eraser size="0.75rem" />
            )}
            {t("ui.characters.sessionsmemories.clearAll")}
          </button>
        </div>

        {memories.length === 0 ? (
          <p className="rounded-lg bg-[var(--accent)]/20 px-3 py-3 text-sm text-[var(--muted-foreground)]">
            {t("ui.characters.sessionsmemories.empty")}
          </p>
        ) : (
          <div className="space-y-3">
            {memories.map((memory, index) => {
              const entry = isRecord(memory) ? memory : null;
              const summary =
                typeof entry?.summary === "string" ? entry.summary : t("ui.characters.sessionsmemories.malformed");
              const canEdit = typeof entry?.summary === "string";
              const source =
                typeof entry?.from === "string" && entry.from.trim()
                  ? entry.from
                  : t("ui.characters.sessionsmemories.unknownSource");
              return (
                <article key={index} className="rounded-xl border border-[var(--border)] bg-[var(--background)] p-3">
                  {editingIndex === index ? (
                    <textarea
                      value={draftSummary}
                      onChange={(event) => setDraftSummary(event.target.value)}
                      rows={4}
                      aria-label={t("ui.characters.sessionsmemories.summary")}
                      className="min-h-24 w-full resize-y rounded-lg border border-[var(--border)] bg-[var(--accent)]/20 px-2.5 py-2 text-sm outline-none focus:border-[var(--primary)]"
                    />
                  ) : (
                    <p
                      className={
                        entry ? "whitespace-pre-wrap text-sm" : "text-sm italic text-[var(--muted-foreground)]"
                      }
                    >
                      {summary}
                    </p>
                  )}
                  <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-[var(--muted-foreground)]">
                    <span>{t("ui.characters.sessionsmemories.source", { source })}</span>
                    <span aria-hidden="true">·</span>
                    <span>{dateLabel(entry?.createdAt, t("ui.characters.sessionsmemories.unknownDate"))}</span>
                    {!entry && (
                      <span className="inline-flex items-center gap-1 text-amber-600">
                        <AlertTriangle size="0.75rem" />
                        {t("ui.characters.sessionsmemories.malformedLabel")}
                      </span>
                    )}
                    <span className="ml-auto flex items-center gap-1">
                      {editingIndex === index ? (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingIndex(null);
                              setDraftSummary("");
                            }}
                            disabled={pendingAction !== null}
                            className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium hover:bg-[var(--accent)] disabled:opacity-50"
                          >
                            <X size="0.75rem" />
                            {t("ui.characters.sessionsmemories.cancel")}
                          </button>
                          <button
                            type="button"
                            onClick={() => void saveSummary()}
                            disabled={!draftSummary.trim() || pendingAction !== null}
                            className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium text-[var(--primary)] hover:bg-[var(--accent)] disabled:opacity-50"
                          >
                            {pendingAction === `edit-${index}` ? (
                              <Loader2 size="0.75rem" className="animate-spin" />
                            ) : (
                              <Check size="0.75rem" />
                            )}
                            {t("ui.characters.sessionsmemories.save")}
                          </button>
                        </>
                      ) : (
                        canEdit && (
                          <button
                            type="button"
                            onClick={() => startEditing(index)}
                            disabled={pendingAction !== null}
                            className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium hover:bg-[var(--accent)] disabled:opacity-50"
                          >
                            <Pencil size="0.75rem" />
                            {t("ui.characters.sessionsmemories.edit")}
                          </button>
                        )
                      )}
                      <button
                        type="button"
                        onClick={() => void deleteMemory(index)}
                        disabled={pendingAction !== null}
                        aria-label={t("ui.characters.sessionsmemories.delete")}
                        className="inline-flex rounded-md p-1 text-red-500 hover:bg-red-500/10 disabled:opacity-50"
                      >
                        {pendingAction === `delete-${index}` ? (
                          <Loader2 size="0.75rem" className="animate-spin" />
                        ) : (
                          <Trash2 size="0.75rem" />
                        )}
                      </button>
                    </span>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

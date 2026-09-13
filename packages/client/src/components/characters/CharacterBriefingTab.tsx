import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Loader2, Save, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { useTranslation } from "react-i18next";
import { useConnections } from "../../hooks/use-connections";
import { useCharacters, usePersonas } from "../../hooks/use-characters";
import { useLorebooks } from "../../hooks/use-lorebooks";
import {
  useCharacterBriefing,
  useGenerateCharacterBriefing,
  useSaveCharacterBriefing,
} from "../../hooks/use-character-briefing";
import {
  activeCharacterBriefingReferenceQueryRange,
  serializeCharacterBriefingReference,
  type CharacterBriefingEntityType,
} from "@marinara-engine/shared";

type EntitySuggestion = {
  type: CharacterBriefingEntityType;
  id: string;
  label: string;
  detail?: string;
};

const ENTITY_TYPES: CharacterBriefingEntityType[] = ["persona", "character", "lorebook"];

function renderInstruction(source: string, start: number, end: number): ReactNode[] {
  const parts: ReactNode[] = [];
  const instruction = source.slice(start, end);
  const referencePattern = /\$\[(character|persona|lorebook):[^|\]\s]+\|(?:\\.|[^\]])*\]/g;
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = referencePattern.exec(instruction))) {
    if (match.index > cursor) parts.push(instruction.slice(cursor, match.index));
    parts.push(
      <mark
        key={`reference-${start + match.index}`}
        data-briefing-syntax="reference"
        className="rounded bg-[color-mix(in_srgb,var(--primary)_22%,transparent)] text-[var(--foreground)]"
      >
        {match[0]}
      </mark>,
    );
    cursor = match.index + match[0].length;
  }
  if (cursor < instruction.length) parts.push(instruction.slice(cursor));
  return parts;
}

/** Render-only syntax treatment; the textarea remains the source of truth. */
function highlightSource(source: string): ReactNode {
  const nodes: ReactNode[] = [];
  let cursor = 0;
  let slotIndex = 0;
  while (cursor < source.length) {
    const start = source.indexOf("[[", cursor);
    if (start < 0) {
      nodes.push(source.slice(cursor));
      break;
    }
    if (start > cursor) nodes.push(source.slice(cursor, start));
    const end = source.indexOf("]]", start + 2);
    const instructionEnd = end < 0 ? source.length : end + 2;
    nodes.push(
      <mark
        key={`instruction-${slotIndex++}`}
        data-briefing-syntax={end < 0 ? "instruction-incomplete" : "instruction"}
        className="rounded bg-[color-mix(in_srgb,var(--accent)_28%,transparent)] text-[var(--foreground)]"
      >
        [[{renderInstruction(source, start + 2, end < 0 ? source.length : end)}]{end < 0 ? "" : "]]"}
      </mark>,
    );
    cursor = instructionEnd;
  }
  return nodes;
}

function suggestionDetail(item: Record<string, unknown>, type: CharacterBriefingEntityType): string | undefined {
  const fields =
    type === "persona" ? ["comment", "creator"] : type === "lorebook" ? ["category", "description"] : ["comment"];
  const detail = fields
    .map((field) => (typeof item[field] === "string" ? item[field] : ""))
    .find((value) => value.trim());
  return detail?.trim() || undefined;
}

function readSerializedRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function nonEmptyText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function characterSuggestionLabel(item: Record<string, unknown>): string {
  const card = readSerializedRecord(item.data);
  return nonEmptyText(card?.name) ?? nonEmptyText(item.name) ?? String(item.id);
}

export function CharacterBriefingTab({ characterId }: { characterId: string }) {
  const { t } = useTranslation();
  const { data: state } = useCharacterBriefing(characterId);
  const { data: connections } = useConnections();
  const { data: characters } = useCharacters();
  const { data: personas } = usePersonas();
  const { data: lorebooks } = useLorebooks(undefined, { includeHidden: true });
  const save = useSaveCharacterBriefing();
  const generate = useGenerateCharacterBriefing();
  const [source, setSource] = useState("");
  const [connectionId, setConnectionId] = useState("");
  const [latestBriefing, setLatestBriefing] = useState("");
  const [injectionEnabled, setInjectionEnabled] = useState(true);
  const [caret, setCaret] = useState(0);
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [dismissedQuery, setDismissedQuery] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!state) return;
    setSource(state.sourceTemplate);
    setConnectionId(state.generationConnectionId ?? "");
    setLatestBriefing(state.latestBriefing ?? "");
    setInjectionEnabled(state.injectionEnabled);
  }, [state]);

  const query = activeCharacterBriefingReferenceQueryRange(source, caret);
  const suggestionsByType = useMemo(() => {
    if (!query) return new Map<CharacterBriefingEntityType, EntitySuggestion[]>();
    const needle = query.query.toLowerCase();
    const rows: Record<CharacterBriefingEntityType, EntitySuggestion[]> = {
      persona: ((personas ?? []) as unknown as Array<Record<string, unknown>>)
        .filter((item) =>
          `${String(item.name ?? "")} ${String(item.comment ?? "")} ${String(item.creator ?? "")}`
            .toLowerCase()
            .includes(needle),
        )
        .map((item) => ({
          type: "persona",
          id: String(item.id),
          label: String(item.name ?? item.id),
          detail: suggestionDetail(item, "persona"),
        })),
      character: ((characters ?? []) as Array<Record<string, unknown>>)
        .filter((item) =>
          `${characterSuggestionLabel(item)} ${String(item.comment ?? "")}`.toLowerCase().includes(needle),
        )
        .filter((item) => String(item.id) !== characterId)
        .map((item) => ({
          type: "character",
          id: String(item.id),
          label: characterSuggestionLabel(item),
          detail: suggestionDetail(item, "character"),
        })),
      lorebook: ((lorebooks ?? []) as unknown as Array<Record<string, unknown>>)
        .filter((item) =>
          `${String(item.name ?? "")} ${String(item.category ?? "")} ${String(item.description ?? "")}`
            .toLowerCase()
            .includes(needle),
        )
        .map((item) => ({
          type: "lorebook",
          id: String(item.id),
          label: String(item.name ?? item.id),
          detail: suggestionDetail(item, "lorebook"),
        })),
    };
    return new Map(ENTITY_TYPES.map((type) => [type, rows[type]]));
  }, [characterId, characters, lorebooks, personas, query]);
  const suggestions = ENTITY_TYPES.flatMap((type) => suggestionsByType.get(type) ?? []);

  useEffect(() => {
    setHighlightedIndex((index) => (suggestions.length ? Math.min(index, suggestions.length - 1) : 0));
  }, [suggestions.length, query?.query]);

  const persist = async () => {
    await save.mutateAsync({
      characterId,
      patch: {
        sourceTemplate: source,
        generationConnectionId: connectionId || null,
        latestBriefing,
        injectionEnabled,
      },
    });
  };
  const runGeneration = async () => {
    try {
      await persist();
      await generate.mutateAsync({ characterId });
      toast.success(t("characterBriefing.updated"));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("characterBriefing.generateFailed"));
    }
  };
  const insertSuggestion = (item: EntitySuggestion) => {
    const element = textareaRef.current;
    if (!element || !query) return;
    const token = serializeCharacterBriefingReference(item.type, item.id, item.label);
    const next = `${source.slice(0, query.startOffset)}${token}${source.slice(query.endOffsetExclusive)}`;
    const nextCaret = query.startOffset + token.length;
    setSource(next);
    setCaret(nextCaret);
    setDismissedQuery(null);
    requestAnimationFrame(() => {
      element.focus();
      element.setSelectionRange(nextCaret, nextCaret);
    });
  };
  const onEditorKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!query || suggestions.length === 0) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      setHighlightedIndex((index) => (index + delta + suggestions.length) % suggestions.length);
    } else if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      insertSuggestion(suggestions[highlightedIndex]!);
    } else if (event.key === "Escape") {
      event.preventDefault();
      setDismissedQuery(query.query);
    }
  };
  const languageConnections = (
    (connections ?? []) as Array<{ id: string; name: string; provider?: string; model?: string }>
  ).filter((item) => !["image_generation", "video_generation", "audio"].includes(item.provider ?? ""));
  const pickerVisible = query !== null && query.query !== dismissedQuery && suggestions.length > 0;

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-lg font-semibold">{t("characterBriefing.title")}</h2>
        <p className="text-sm text-[var(--muted-foreground)]">{t("characterBriefing.help")}</p>
      </div>
      <label className="block space-y-1.5 text-sm font-medium">
        {t("characterBriefing.sourceTemplate")}
        <div className="relative overflow-visible">
          <pre
            aria-hidden="true"
            data-briefing-syntax-layer="true"
            className="pointer-events-none absolute inset-0 m-0 min-h-[12rem] overflow-hidden whitespace-pre-wrap break-words rounded-xl border border-transparent bg-[var(--secondary)] p-3 font-mono text-sm leading-normal"
          >
            {highlightSource(source)}
            {source.endsWith("\n") ? " " : ""}
          </pre>
          <textarea
            ref={textareaRef}
            value={source}
            onChange={(event) => {
              setSource(event.target.value);
              setCaret(event.target.selectionStart ?? 0);
              setDismissedQuery(null);
            }}
            onSelect={(event) => {
              setCaret(event.currentTarget.selectionStart ?? 0);
              setDismissedQuery(null);
            }}
            onClick={(event) => {
              setCaret(event.currentTarget.selectionStart ?? 0);
              setDismissedQuery(null);
            }}
            onKeyUp={(event) => setCaret(event.currentTarget.selectionStart ?? 0)}
            onKeyDown={onEditorKeyDown}
            rows={12}
            spellCheck={false}
            data-briefing-source-editor="true"
            className="relative z-10 w-full resize-y rounded-xl border border-[var(--border)] bg-transparent p-3 font-mono text-sm leading-normal text-transparent caret-[var(--foreground)] selection:bg-[color-mix(in_srgb,var(--primary)_35%,transparent)]"
          />
          {pickerVisible && (
            <div
              role="listbox"
              aria-label={t("characterBriefing.entityPicker")}
              data-briefing-picker="true"
              className="absolute left-2 right-2 top-full z-30 mt-1 max-h-72 overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--card)] p-1.5 shadow-xl"
              onMouseDown={(event) => event.preventDefault()}
            >
              {ENTITY_TYPES.map((type) => {
                const items = suggestionsByType.get(type) ?? [];
                if (items.length === 0) return null;
                return (
                  <div
                    key={type}
                    role="group"
                    aria-label={t(`characterBriefing.${type}s`)}
                    data-briefing-picker-group={type}
                  >
                    <div className="px-2 pb-1 pt-1.5 text-[0.68rem] font-semibold uppercase tracking-wide text-[var(--muted-foreground)]">
                      {t(`characterBriefing.${type}s`)}
                    </div>
                    {items.map((item) => {
                      const itemIndex = suggestions.indexOf(item);
                      const active = itemIndex === highlightedIndex;
                      return (
                        <button
                          type="button"
                          role="option"
                          aria-selected={active}
                          key={`${item.type}:${item.id}`}
                          onMouseEnter={() => setHighlightedIndex(itemIndex)}
                          onPointerDown={(event) => event.preventDefault()}
                          onClick={() => insertSuggestion(item)}
                          className={`flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left text-xs ${active ? "bg-[var(--accent)]" : "hover:bg-[var(--accent)]"}`}
                        >
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium">{item.label}</span>
                            {item.detail && (
                              <span className="block truncate text-[var(--muted-foreground)]">{item.detail}</span>
                            )}
                          </span>
                          <span className="shrink-0 text-[0.65rem] text-[var(--muted-foreground)]">{item.type}</span>
                        </button>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </label>
      <label className="block space-y-1.5 text-sm font-medium">
        {t("characterBriefing.connection")}
        <select
          value={connectionId}
          onChange={(event) => setConnectionId(event.target.value)}
          className="w-full rounded-lg border border-[var(--border)] bg-[var(--background)] p-2"
        >
          <option value="">{t("characterBriefing.defaultConnection")}</option>
          {languageConnections.map((item) => (
            <option key={item.id} value={item.id}>
              {item.model
                ? t("characterBriefing.connectionWithModel", { name: item.name, model: item.model })
                : item.name}
            </option>
          ))}
        </select>
      </label>
      <label className="flex items-start justify-between gap-3 rounded-lg border border-[var(--border)] p-3 text-sm">
        <span>
          <span className="block font-medium">{t("characterBriefing.injectionEnabled")}</span>
          <span className="mt-1 block text-xs font-normal text-[var(--muted-foreground)]">
            {t("characterBriefing.injectionHelp")}
          </span>
        </span>
        <input
          type="checkbox"
          role="switch"
          checked={injectionEnabled}
          onChange={(event) => setInjectionEnabled(event.target.checked)}
          className="mt-0.5 h-4 w-4 accent-[var(--primary)]"
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={save.isPending || generate.isPending}
          onClick={() => void persist()}
          className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] px-3 py-2 text-sm"
        >
          {save.isPending ? <Loader2 className="animate-spin" size="0.9rem" /> : <Save size="0.9rem" />}
          {t("characterBriefing.save")}
        </button>
        <button
          type="button"
          disabled={save.isPending || generate.isPending}
          onClick={() => void runGeneration()}
          className="inline-flex items-center gap-2 rounded-lg bg-[var(--primary)] px-3 py-2 text-sm text-white"
        >
          {generate.isPending ? <Loader2 className="animate-spin" size="0.9rem" /> : <Sparkles size="0.9rem" />}
          {t("characterBriefing.generate")}
        </button>
      </div>
      <section className="space-y-1.5">
        <h3 className="text-sm font-semibold">{t("characterBriefing.latest")}</h3>
        <textarea
          value={latestBriefing}
          onChange={(event) => setLatestBriefing(event.target.value)}
          rows={16}
          placeholder={t("characterBriefing.empty")}
          aria-label={t("characterBriefing.latest")}
          className="w-full resize-y rounded-xl border border-[var(--border)] bg-[var(--card)] p-3 text-sm"
        />
        {state?.latestGeneratedAt && (
          <p className="text-xs text-[var(--muted-foreground)]">
            {t("characterBriefing.lastGenerated", { date: new Date(state.latestGeneratedAt).toLocaleString() })}
          </p>
        )}
      </section>
    </div>
  );
}

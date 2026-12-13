import { useState, useEffect, useLayoutEffect, useCallback, useRef, useMemo } from 'react';
import { EditorView } from '@codemirror/view';
import Sidebar from './components/Sidebar';
import Editor, { type EditorHandle } from './components/Editor';
import MarkdownPreviewPanel from './components/MarkdownPreviewPanel';
import SheetEditor from './components/SheetEditor';
import { emptySheetDoc, serializeSheetDoc } from '../shared/sheet';
import BacklinksPanel from './components/BacklinksPanel';
import GraphView from './components/GraphView';
import CommandPalette from './components/CommandPalette';
import HelpView from './components/HelpView';
import MenuBar from './components/MenuBar';
import WorkspaceSwitcher from './components/WorkspaceSwitcher';
import NewVaultWorkspaceDialog from './components/NewVaultWorkspaceDialog';
import MarkdownHelper from './components/MarkdownHelper';
import SettingsView from './components/SettingsView';
import RemoteUpdateIndicator from './components/RemoteUpdateIndicator';
import { ClassicSidebarLayout } from './layouts/ClassicSidebarLayout';
import { IdeLayout } from './layouts/IdeLayout';
import { TopNavLayout } from './layouts/TopNavLayout';
import SidebarEdgePeek from './components/SidebarEdgePeek';
import EditorTabBar from './components/EditorTabBar';
import {
  categoryColorStorageKey,
  categoryPathFromTags,
  countNotesInCategorySubtree,
  GENERAL_PATH,
  isArchiveCategoryPath,
  isValidDemoteParent,
  normalizePath,
  pathNestedUnderParent,
  promoteCategoryPath,
  UNASSIGNED_PATH,
} from './categoryPath';
import { colorForCategoryPath, readCategoryColors, readCategoryColorStamps } from './categoryColors';
import { readCategorySortModes } from './categorySort';
import { buildEffectiveCategoryColors, getSuggestedCategorySwatches } from './categoryColorPalette';
import { gatherLocalStoragePreferences } from './uiPreferencesSync';
import { applyThemeToDocument, DEFAULT_THEME_ID, getTheme } from './theme/themes';
import { applyMarkdownOverridesToDocument, mergeMarkdownLayers } from './editor/markdownOverrides';
import type { CategorySortMode, LlmSettingsFile, MnemoUiPreferences, Note, NoteListItem } from '../shared/types';
import { shouldShowSummaryMenuItems } from '../shared/llmProfile';
import { vaultFingerprint } from '../shared/types';
import { decodeFileTabPath, encodeFileTabId, fileTabBasename, isFileTabId } from '../shared/fileTabId';
import { NoteSaveQueue, type NoteSaveStatus } from './noteSaveQueue';
import { remapCategoryKeys } from '../shared/categoryMutation';

type RightPanel = 'none' | 'graph' | 'markdown-help' | 'markdown-preview';

/** Compare notes for visible editor state (ignore ref). */
function sameOpenNoteSnapshot(a: Note, b: Note): boolean {
  if (a.filePath !== b.filePath) return false;
  if (a.body !== b.body || a.title !== b.title || a.modified !== b.modified) return false;
  if (a.hideHeader !== b.hideHeader) return false;
  if (a.tags.length !== b.tags.length) return false;
  for (let i = 0; i < a.tags.length; i++) if (a.tags[i] !== b.tags[i]) return false;
  if (a.links.length !== b.links.length) return false;
  for (let i = 0; i < a.links.length; i++) if (a.links[i] !== b.links[i]) return false;
  return true;
}

/** IDE tab strip: leftmost = most recently *opened* (new tab or note opened from list). Selecting an already-open tab does not reorder. */
function mruOpenTabIds(prev: string[], id: string): string[] {
  const rest = prev.filter((x) => x !== id);
  return [id, ...rest];
}
type ActiveTab = 'note' | 'help';
type LayoutOverride = 'inherit' | 'sidebar' | 'top' | 'ide';

function loadPref(key: string, def: boolean): boolean {
  const v = localStorage.getItem(`mnemo.${key}`);
  return v === null ? def : v === 'true';
}
function savePref(key: string, val: boolean): void {
  localStorage.setItem(`mnemo.${key}`, String(val));
}

function readThemeId(): string {
  return localStorage.getItem('mnemo.themeId') ?? DEFAULT_THEME_ID;
}

function readLayoutOverride(): LayoutOverride {
  const v = localStorage.getItem('mnemo.layoutOverride');
  if (v === 'sidebar' || v === 'top' || v === 'ide') return v;
  return 'inherit';
}

export default function App() {
  const [vaultNotes, setVaultNotes] = useState<NoteListItem[]>([]);
  const [notes, setNotes] = useState<NoteListItem[]>([]);
  const [activeNote, setActiveNote] = useState<Note | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [rightPanel, setRightPanel] = useState<RightPanel>('none');
  const [showCommandPalette, setShowCommandPalette] = useState(false);
  const [showSidebar, setShowSidebar] = useState(() => loadPref('showSidebar', true));
  const [showNoteHeader, setShowNoteHeader] = useState(() => loadPref('showNoteHeader', true));
  const [showLineNumbers, setShowLineNumbers] = useState(() => loadPref('showLineNumbers', true));
  /** Stable #ref in sidebar / graph — off by default (CLI-oriented) */
  const [showNoteRefs, setShowNoteRefs] = useState(() => loadPref('showNoteRefs', false));
  const [categoryColors, setCategoryColors] = useState<Record<string, string>>(readCategoryColors);
  const [categoryColorStamps, setCategoryColorStamps] = useState<Record<string, number>>(readCategoryColorStamps);
  const [categorySortModes, setCategorySortModes] = useState<Record<string, CategorySortMode>>(readCategorySortModes);
  const [activeTab, setActiveTab] = useState<ActiveTab>('note');
  const [saveSignal, setSaveSignal] = useState(0);
  const [saveState, setSaveState] = useState<{
    noteId: string;
    status: NoteSaveStatus;
    error?: string;
  } | null>(null);
  /** Bumps on explicit ↻ / Reload Note List so the editor replaces its buffer from DB. */
  const [editorReloadNonce, setEditorReloadNonce] = useState(0);
  /** Brief flash when a background poll applies newer server content to the open note. */
  const [remotePollIndicatorVisible, setRemotePollIndicatorVisible] = useState(false);
  const remotePollIndicatorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [showNewVaultDialog, setShowNewVaultDialog] = useState(false);
  const [vaultSwitcherNonce, setVaultSwitcherNonce] = useState(0);
  const [themeId, setThemeId] = useState(readThemeId);
  const [layoutOverride, setLayoutOverride] = useState<LayoutOverride>(readLayoutOverride);
  const [sidebarGrouped, setSidebarGrouped] = useState(() => localStorage.getItem('mnemo.grouped') !== 'false');
  const [sidebarIncludeSubfolders, setSidebarIncludeSubfolders] = useState(
    () => localStorage.getItem('mnemo.categoryScopeSubtree') !== 'false',
  );
  const [autoColorCategories, setAutoColorCategories] = useState(
    () => localStorage.getItem('mnemo.autoColorCategories') !== 'false',
  );
  const [prefsReady, setPrefsReady] = useState(false);
  const [markdownGlobal, setMarkdownGlobal] = useState<Record<string, string>>({});
  const [markdownByTheme, setMarkdownByTheme] = useState<Record<string, Record<string, string>>>({});
  const [editorSpellcheck, setEditorSpellcheck] = useState(true);
  const [editorAutocomplete, setEditorAutocomplete] = useState(true);
  const [editorLivePreview, setEditorLivePreview] = useState(true);
  const [editorFormatToolbar, setEditorFormatToolbar] = useState(true);
  const [llmSettings, setLlmSettings] = useState<LlmSettingsFile>({
    profiles: [],
  });

  const themeDef = useMemo(() => getTheme(themeId), [themeId]);

  const effectiveLayout = useMemo(() => {
    if (layoutOverride === 'inherit') return themeDef.layout;
    return layoutOverride;
  }, [layoutOverride, themeDef.layout]);

  const categoryPathsForColors = useMemo(
    () => vaultNotes.map((n) => categoryPathFromTags(n.tags, vaultNotes)),
    [vaultNotes],
  );

  const resolvedCategoryColors = useMemo(
    () => buildEffectiveCategoryColors(categoryColors, themeDef, categoryPathsForColors, autoColorCategories),
    [categoryColors, themeDef, categoryPathsForColors, autoColorCategories],
  );

  const categoryColorSwatches = useMemo(() => getSuggestedCategorySwatches(themeDef), [themeDef]);

  /** Stable fingerprint so the editor can repaint when Markdown CSS vars on :root change. */
  const markdownPaintKey = useMemo(
    () => JSON.stringify(mergeMarkdownLayers(themeId, markdownGlobal, markdownByTheme)),
    [themeId, markdownGlobal, markdownByTheme],
  );

  // Keep a stable ref to activeNote for use in callbacks/effects
  const activeNoteRef = useRef<Note | null>(null);
  useEffect(() => {
    activeNoteRef.current = activeNote;
  }, [activeNote]);
  const effectiveLayoutRef = useRef(effectiveLayout);
  useEffect(() => {
    effectiveLayoutRef.current = effectiveLayout;
  }, [effectiveLayout]);
  const searchQueryRef = useRef(searchQuery);
  useEffect(() => {
    searchQueryRef.current = searchQuery;
  }, [searchQuery]);
  const vaultNotesRef = useRef(vaultNotes);
  useEffect(() => {
    vaultNotesRef.current = vaultNotes;
  }, [vaultNotes]);
  const notesRef = useRef(notes);
  useEffect(() => {
    notesRef.current = notes;
  }, [notes]);
  const [openTabIds, setOpenTabIds] = useState<string[]>([]);
  /** When tabs reference notes in another tenant, list() is empty but read(id) works — cache titles for the tab strip. */
  const [ideTabTitleOverrides, setIdeTabTitleOverrides] = useState<Record<string, string>>({});
  const openTabIdsRef = useRef(openTabIds);
  useEffect(() => {
    openTabIdsRef.current = openTabIds;
  }, [openTabIds]);
  const fileCapabilitiesRef = useRef(new Map<string, string>());

  const readExternalFile = useCallback(async (absPath: string): Promise<string | null> => {
    const existing = fileCapabilitiesRef.current.get(absPath);
    if (existing) {
      const body = await window.mnemo.file.read(existing);
      if (body !== null) return body;
      fileCapabilitiesRef.current.delete(absPath);
    }
    const access = await window.mnemo.file.authorizePath(absPath);
    if (!access) return null;
    fileCapabilitiesRef.current.set(access.path, access.capabilityId);
    return access.body;
  }, []);

  const writeExternalFile = useCallback(async (absPath: string, body: string): Promise<boolean> => {
    let capability = fileCapabilitiesRef.current.get(absPath);
    if (!capability) {
      const access = await window.mnemo.file.authorizePath(absPath);
      if (!access) return false;
      capability = access.capabilityId;
      fileCapabilitiesRef.current.set(access.path, capability);
    }
    if (await window.mnemo.file.write(capability, body)) return true;
    fileCapabilitiesRef.current.delete(absPath);
    const renewed = await window.mnemo.file.authorizePath(absPath);
    if (!renewed) return false;
    fileCapabilitiesRef.current.set(renewed.path, renewed.capabilityId);
    return window.mnemo.file.write(renewed.capabilityId, body);
  }, []);

  /** Last seen DB fingerprint — updated after list sync so polling can detect remote/Turso changes. */
  const lastVaultFingerprintRef = useRef<string>('');

  const editorRef = useRef<EditorHandle | null>(null);
  const allowWindowCloseRef = useRef(false);
  const saveQueueRef = useRef<NoteSaveQueue | null>(null);
  if (!saveQueueRef.current) {
    saveQueueRef.current = new NoteSaveQueue(
      input => window.mnemo.notes.save(input),
      event => {
        setSaveState({ noteId: event.noteId, status: event.status, error: event.error });
        if (!event.result) return;
        const { note, listItem } = event.result;
        const nextVault = [listItem, ...vaultNotesRef.current.filter(item => item.id !== note.id)];
        vaultNotesRef.current = nextVault;
        setVaultNotes(nextVault);
        setNotes(previous =>
          previous.some(item => item.id === note.id)
            ? [listItem, ...previous.filter(item => item.id !== note.id)]
            : previous,
        );
        if (activeNoteRef.current?.id === note.id) setActiveNote(note);
      },
    );
  }
  useEffect(() => {
    if (activeNote && !activeNote.filePath) {
      saveQueueRef.current!.seedRevision(activeNote.id, activeNote.modified);
    }
  }, [activeNote]);
  /** After New Note, focus title once the editor for that id is mounted (when header is visible). */
  const focusTitleForNoteIdRef = useRef<string | null>(null);
  const [previewBody, setPreviewBody] = useState('');
  const handleEditorLiveBody = useCallback((body: string) => {
    setPreviewBody(body);
  }, []);

  useEffect(() => {
    if (!activeNote) {
      setPreviewBody('');
      return;
    }
    setPreviewBody(activeNote.body);
  }, [activeNote?.id]);

  useEffect(() => {
    const id = focusTitleForNoteIdRef.current;
    if (!id) return;
    if (activeNote?.id !== id) {
      focusTitleForNoteIdRef.current = null;
      return;
    }
    if (!showNoteHeader || activeNote.hideHeader) {
      focusTitleForNoteIdRef.current = null;
      return;
    }
    // Run after Editor mount’s setTimeout(0) body focus so title wins for new notes (effect order vs child Editor is not guaranteed).
    const t = window.setTimeout(() => {
      focusTitleForNoteIdRef.current = null;
      if (activeNoteRef.current?.id !== id) return;
      editorRef.current?.focusTitle();
    }, 10);
    return () => clearTimeout(t);
  }, [activeNote?.id, activeNote?.hideHeader, showNoteHeader]);

  useLayoutEffect(() => {
    applyThemeToDocument(themeDef);
    document.documentElement.setAttribute('data-layout', effectiveLayout);
    applyMarkdownOverridesToDocument(mergeMarkdownLayers(themeId, markdownGlobal, markdownByTheme));
  }, [themeDef, effectiveLayout, themeId, markdownGlobal, markdownByTheme]);

  useEffect(() => {
    localStorage.setItem('mnemo.themeId', themeId);
  }, [themeId]);

  useEffect(() => {
    if (layoutOverride === 'inherit') {
      localStorage.removeItem('mnemo.layoutOverride');
    } else {
      localStorage.setItem('mnemo.layoutOverride', layoutOverride);
    }
  }, [layoutOverride]);

  // Persist UI prefs
  useEffect(() => {
    savePref('showSidebar', showSidebar);
  }, [showSidebar]);
  useEffect(() => {
    savePref('showNoteHeader', showNoteHeader);
  }, [showNoteHeader]);
  useEffect(() => {
    savePref('showLineNumbers', showLineNumbers);
  }, [showLineNumbers]);
  useEffect(() => {
    savePref('showNoteRefs', showNoteRefs);
  }, [showNoteRefs]);

  useEffect(() => {
    localStorage.setItem('mnemo.grouped', String(sidebarGrouped));
  }, [sidebarGrouped]);

  useEffect(() => {
    localStorage.setItem('mnemo.categoryScopeSubtree', String(sidebarIncludeSubfolders));
  }, [sidebarIncludeSubfolders]);

  useEffect(() => {
    localStorage.setItem('mnemo.autoColorCategories', String(autoColorCategories));
  }, [autoColorCategories]);

  useEffect(() => {
    localStorage.setItem('mnemo.categorySortModes', JSON.stringify(categorySortModes));
  }, [categorySortModes]);

  useEffect(() => {
    try {
      localStorage.setItem('mnemo.ideTabIds', JSON.stringify(openTabIds));
    } catch {
      /* quota */
    }
  }, [openTabIds]);

  /** Apply merged UI prefs (disk + Turso app_kv when connected). Used at boot and after remote sync. */
  const applyMergedPreferences = useCallback((file: MnemoUiPreferences) => {
    if (file.themeId !== undefined) setThemeId(file.themeId);
    if (file.layoutOverride !== undefined) setLayoutOverride(file.layoutOverride);
    if (file.showSidebar !== undefined) setShowSidebar(file.showSidebar);
    if (file.showNoteHeader !== undefined) setShowNoteHeader(file.showNoteHeader);
    if (file.showLineNumbers !== undefined) setShowLineNumbers(file.showLineNumbers);
    if (file.showNoteRefs !== undefined) setShowNoteRefs(file.showNoteRefs);
    if (file.grouped !== undefined) setSidebarGrouped(file.grouped);
    if (file.categoryScopeSubtree !== undefined) setSidebarIncludeSubfolders(file.categoryScopeSubtree);
    if (file.autoColorCategories !== undefined) setAutoColorCategories(file.autoColorCategories);
    if (file.categorySortModes !== undefined) setCategorySortModes(file.categorySortModes);
    if (file.categoryColors !== undefined) {
      try {
        localStorage.setItem('mnemo.categoryColors', JSON.stringify(file.categoryColors));
      } catch {
        /* quota */
      }
      setCategoryColors(file.categoryColors);
    }
    if (file.categoryColorStamps !== undefined) {
      try {
        localStorage.setItem('mnemo.categoryColorStamps', JSON.stringify(file.categoryColorStamps));
      } catch {
        /* quota */
      }
      setCategoryColorStamps(file.categoryColorStamps);
    }
    if (file.markdownGlobal !== undefined) setMarkdownGlobal(file.markdownGlobal);
    if (file.markdownByTheme !== undefined) setMarkdownByTheme(file.markdownByTheme);
    if (file.editorSpellcheck !== undefined) setEditorSpellcheck(file.editorSpellcheck);
    if (file.editorAutocomplete !== undefined) setEditorAutocomplete(file.editorAutocomplete);
    if (file.editorLivePreview !== undefined) setEditorLivePreview(file.editorLivePreview);
    if (file.editorFormatToolbar !== undefined) setEditorFormatToolbar(file.editorFormatToolbar);
    if (file.ideTabIds !== undefined) {
      setOpenTabIds(file.ideTabIds.length > 0 ? file.ideTabIds : []);
    }
  }, []);

  const refreshMergedPreferencesFromStore = useCallback(async () => {
    try {
      const file = await window.mnemo.preferences.read();
      if (Object.keys(file).length > 0) applyMergedPreferences(file);
    } catch {
      /* ignore */
    }
  }, [applyMergedPreferences]);

  useEffect(() => {
    void window.mnemo.llm
      .read()
      .then(setLlmSettings)
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!showSettings) {
      void window.mnemo.llm
        .read()
        .then(setLlmSettings)
        .catch(() => {});
    }
  }, [showSettings]);

  const showSummaryMenuItems = useMemo(() => shouldShowSummaryMenuItems(llmSettings), [llmSettings]);
  const showSummaryMenuItemsRef = useRef(showSummaryMenuItems);
  showSummaryMenuItemsRef.current = showSummaryMenuItems;

  const handleEditorSpellcheckChange = useCallback((v: boolean) => {
    setEditorSpellcheck(v);
    void window.mnemo.preferences.save({ editorSpellcheck: v });
  }, []);

  const handleEditorAutocompleteChange = useCallback((v: boolean) => {
    setEditorAutocomplete(v);
    void window.mnemo.preferences.save({ editorAutocomplete: v });
  }, []);

  const handleEditorLivePreviewChange = useCallback((v: boolean) => {
    setEditorLivePreview(v);
    void window.mnemo.preferences.save({ editorLivePreview: v });
  }, []);

  const handleEditorFormatToolbarChange = useCallback((v: boolean) => {
    setEditorFormatToolbar(v);
    void window.mnemo.preferences.save({ editorFormatToolbar: v });
  }, []);

  const LAST_STORE_TYPE_KEY = 'mnemo.lastStoreType';

  /** Load ui-preferences.json (MCP + disk); bootstrap file from localStorage if missing. */
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const file = await window.mnemo.preferences.read();
        if (cancelled) return;

        let storeType: 'turso' | 'local';
        try {
          storeType = await window.mnemo.config.storeType();
        } catch {
          storeType = 'local';
        }
        const prevStoreType = localStorage.getItem(LAST_STORE_TYPE_KEY) as 'turso' | 'local' | null;
        const storeBackendChanged = prevStoreType != null && prevStoreType !== storeType;

        if (storeBackendChanged) {
          // e.g. remote credentials removed → local SQLite; old IDE tab UUIDs are not valid for this vault
          setOpenTabIds([]);
          try {
            localStorage.removeItem('mnemo.ideTabIds');
          } catch {
            /* quota */
          }
          const rest = { ...file };
          delete rest.ideTabIds;
          if (Object.keys(file).length > 0) {
            applyMergedPreferences(rest);
          } else {
            await window.mnemo.preferences.save(gatherLocalStoragePreferences());
          }
          void window.mnemo.preferences.save({ ideTabIds: [] });
        } else if (Object.keys(file).length > 0) {
          applyMergedPreferences(file);
        } else {
          await window.mnemo.preferences.save(gatherLocalStoragePreferences());
        }

        try {
          localStorage.setItem(LAST_STORE_TYPE_KEY, storeType);
        } catch {
          /* quota */
        }
      } finally {
        if (!cancelled) setPrefsReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [applyMergedPreferences]);

  /** Sync full snapshot to disk for MCP / CLI (same as mnemo://preferences). */
  useEffect(() => {
    if (!prefsReady) return;
    const t = setTimeout(() => {
      void window.mnemo.preferences.save({
        themeId,
        layoutOverride,
        showSidebar,
        showNoteHeader,
        showLineNumbers,
        showNoteRefs,
        editorSpellcheck,
        editorAutocomplete,
        editorLivePreview,
        editorFormatToolbar,
        grouped: sidebarGrouped,
        categoryScopeSubtree: sidebarIncludeSubfolders,
        autoColorCategories,
        categoryColors,
        categoryColorStamps,
        categorySortModes,
        markdownGlobal,
        markdownByTheme,
        ideTabIds: openTabIds,
      });
    }, 400);
    return () => clearTimeout(t);
  }, [
    prefsReady,
    themeId,
    layoutOverride,
    showSidebar,
    showNoteHeader,
    showLineNumbers,
    showNoteRefs,
    editorSpellcheck,
    editorAutocomplete,
    editorLivePreview,
    editorFormatToolbar,
    sidebarGrouped,
    sidebarIncludeSubfolders,
    autoColorCategories,
    categoryColors,
    categoryColorStamps,
    categorySortModes,
    markdownGlobal,
    markdownByTheme,
    openTabIds,
  ]);

  const handleMarkdownThemeChange = useCallback((tid: string, v: Record<string, string>) => {
    setMarkdownByTheme((prev) => {
      const next = { ...prev };
      if (Object.keys(v).length === 0) delete next[tid];
      else next[tid] = v;
      return next;
    });
  }, []);

  const handleSetCategoryColor = useCallback((path: string, color: string | null) => {
    const key = categoryColorStorageKey(path);
    const now = Date.now();
    setCategoryColors((prev) => {
      const next = { ...prev };
      if (color == null) {
        delete next[key];
      } else {
        next[key] = color;
      }
      try {
        localStorage.setItem('mnemo.categoryColors', JSON.stringify(next));
      } catch {
        /* ignore quota */
      }
      return next;
    });
    setCategoryColorStamps((prev) => {
      const next = { ...prev, [key]: now };
      try {
        localStorage.setItem('mnemo.categoryColorStamps', JSON.stringify(next));
      } catch {
        /* ignore quota */
      }
      return next;
    });
  }, []);

  const handleSetCategorySortMode = useCallback((path: string, mode: CategorySortMode | null) => {
    const key = categoryColorStorageKey(path);
    setCategorySortModes((prev) => {
      const next = { ...prev };
      if (mode === null) delete next[key];
      else next[key] = mode;
      return next;
    });
  }, []);

  const captureVaultFingerprint = useCallback(async () => {
    try {
      const snap = await window.mnemo.notes.vaultSnapshot();
      lastVaultFingerprintRef.current = vaultFingerprint(snap);
    } catch {
      /* ignore */
    }
  }, []);

  const flashRemotePollIndicator = useCallback(() => {
    if (remotePollIndicatorTimerRef.current) clearTimeout(remotePollIndicatorTimerRef.current);
    setRemotePollIndicatorVisible(true);
    remotePollIndicatorTimerRef.current = setTimeout(() => {
      setRemotePollIndicatorVisible(false);
      remotePollIndicatorTimerRef.current = null;
    }, 2000);
  }, []);

  useEffect(
    () => () => {
      if (remotePollIndicatorTimerRef.current) clearTimeout(remotePollIndicatorTimerRef.current);
    },
    [],
  );

  const loadNotes = useCallback(async () => {
    const list = await window.mnemo.notes.list();
    vaultNotesRef.current = list;
    setVaultNotes(list);
    setNotes(list);
    await captureVaultFingerprint();
  }, [captureVaultFingerprint]);

  const handleWorkspaceChanged = useCallback(async () => {
    fileCapabilitiesRef.current.clear();
    setVaultSwitcherNonce((n) => n + 1);
    setActiveNote(null);
    setOpenTabIds([]);
    await loadNotes();
    await refreshMergedPreferencesFromStore();
    // Drop note tabs that do not exist in this vault (defense in depth vs stale prefs / cloud KV).
    setOpenTabIds((prev) => {
      const ids = new Set(vaultNotesRef.current.map((n) => n.id));
      return prev.filter((id) => isFileTabId(id) || ids.has(id));
    });
  }, [loadNotes, refreshMergedPreferencesFromStore]);

  /**
   * Reload sidebar/search lists from DB. Auto-refresh does not reload the open note body (avoids clobbering unsaved edits).
   * Manual refresh passes `reloadActiveNote` to pull the current note from Turso/DB.
   */
  const syncNotesFromStore = useCallback(
    async (opts?: { reloadActiveNote?: boolean }) => {
      const list = await window.mnemo.notes.list();
      vaultNotesRef.current = list;
      setVaultNotes(list);
      const q = searchQueryRef.current.trim();
      if (q) {
        const results = await window.mnemo.notes.search(q);
        setNotes(results);
      } else {
        setNotes(list);
      }
      await captureVaultFingerprint();
      if (opts?.reloadActiveNote) {
        const cur = activeNoteRef.current;
        if (cur) {
          if (cur.filePath && isFileTabId(cur.id)) {
            const raw = await readExternalFile(cur.filePath);
            if (raw !== null) {
              setActiveNote({
                ...cur,
                body: raw,
                title: fileTabBasename(cur.filePath),
                modified: new Date().toISOString(),
              });
            }
          } else {
            const n = await window.mnemo.notes.read(cur.id);
            if (n) setActiveNote(n);
            else setActiveNote(null);
          }
        }
      }
    },
    [captureVaultFingerprint, readExternalFile],
  );

  /** Poll DB for changes (e.g. another device or MCP): refresh lists, then pull open note if the editor has no unsaved edits. */
  useEffect(() => {
    const tick = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const snap = await window.mnemo.notes.vaultSnapshot();
        const fp = vaultFingerprint(snap);
        if (fp !== lastVaultFingerprintRef.current) {
          await syncNotesFromStore();
          await refreshMergedPreferencesFromStore();
          await window.mnemo.workspaceProfiles.list();
          setVaultSwitcherNonce((n) => n + 1);
          const cur = activeNoteRef.current;
          if (cur && !cur.filePath && editorRef.current && !editorRef.current.isDirty()) {
            const n = await window.mnemo.notes.read(cur.id);
            if (n && !sameOpenNoteSnapshot(cur, n)) {
              setActiveNote(n);
              flashRemotePollIndicator();
            }
          }
        }
      } catch {
        /* offline / transient */
      }
    };
    const id = window.setInterval(tick, 12000);
    const onVis = () => {
      void tick();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [syncNotesFromStore, flashRemotePollIndicator, refreshMergedPreferencesFromStore]);

  const handleRenameCategory = useCallback(
    async (oldPath: string, newPath: string) => {
      const oldNorm = normalizePath(oldPath) || GENERAL_PATH;
      const oldKey = categoryColorStorageKey(oldNorm);
      const newKey = categoryColorStorageKey(newPath);
      if (oldKey === newKey) return;

      /** Move every note in this folder and under `oldNorm/…` (rename to Unassigned only affects the exact folder). */
      const migrateSubtreePrefix = newKey !== UNASSIGNED_PATH;
      if (editorRef.current?.isDirty() && !(await editorRef.current.flush())) return;

      const result = await window.mnemo.notes.moveCategory({
        sourcePath: oldNorm,
        targetPath: newKey,
        includeDescendants: migrateSubtreePrefix,
      });
      if (result.failures.length) {
        window.alert(`${result.failures.length} of ${result.requested} notes could not be fully updated.`);
      }

      setCategoryColors((prev) => {
        const next = remapCategoryKeys(
          prev, oldKey, newKey, migrateSubtreePrefix, result.affected !== result.requested,
        );
        try {
          localStorage.setItem('mnemo.categoryColors', JSON.stringify(next));
        } catch {
          /* ignore quota */
        }
        return next;
      });

      setCategoryColorStamps((prev) => {
        const next = remapCategoryKeys(
          prev, oldKey, newKey, migrateSubtreePrefix, result.affected !== result.requested,
        );
        try {
          localStorage.setItem('mnemo.categoryColorStamps', JSON.stringify(next));
        } catch {
          /* ignore quota */
        }
        return next;
      });

      setCategorySortModes((prev) => remapCategoryKeys(
        prev, oldKey, newKey, migrateSubtreePrefix, result.affected !== result.requested,
      ));

      await loadNotes();
      const activeId = activeNoteRef.current?.id;
      const activeChange = result.changes.find(change => change.id === activeId);
      if (activeChange) {
        setActiveNote(prev => prev && prev.id === activeChange.id
          ? { ...prev, tags: activeChange.tags, modified: activeChange.modified }
          : prev);
      }
    },
    [loadNotes],
  );

  const handlePromoteCategory = useCallback(
    async (path: string) => {
      const next = promoteCategoryPath(path);
      if (next === null) return;
      await handleRenameCategory(path, next);
    },
    [handleRenameCategory],
  );

  const handleDemoteCategory = useCallback(
    async (path: string, parentPath: string) => {
      if (!isValidDemoteParent(path, parentPath)) return;
      const next = pathNestedUnderParent(path, parentPath);
      if (categoryColorStorageKey(path) === categoryColorStorageKey(next)) return;
      await handleRenameCategory(path, next);
    },
    [handleRenameCategory],
  );

  useEffect(() => {
    loadNotes();
  }, [loadNotes]);

  const handleSelectNote = useCallback(
    async (id: string) => {
      const previous = activeNoteRef.current;
      if (previous && previous.id !== id && editorRef.current?.isDirty()) {
        const saved = await editorRef.current.flush();
        if (!saved) return;
      }
      if (isFileTabId(id)) {
        const abs = decodeFileTabPath(id);
        if (!abs) return;
        const raw = await readExternalFile(abs);
        if (raw === null) {
          setOpenTabIds((prev) => prev.filter((x) => x !== id));
          return;
        }
        const now = new Date().toISOString();
        const tabId = encodeFileTabId(abs);
        setActiveNote({
          id: tabId,
          ref: 0,
          title: fileTabBasename(abs),
          body: raw,
          tags: [],
          created: now,
          modified: now,
          tenantId: 'default',
          links: [],
          hideHeader: false,
          kind: 'markdown',
          filePath: abs,
        });
        if (effectiveLayoutRef.current === 'ide') {
          setOpenTabIds((prev) => {
            if (prev.includes(tabId)) return prev;
            return mruOpenTabIds(prev, tabId);
          });
        }
        window.setTimeout(() => editorRef.current?.focus(), 0);
        return;
      }
      const note = await window.mnemo.notes.read(id);
      if (note) saveQueueRef.current!.seedRevision(note.id, note.modified);
      setActiveNote(note);
      if (effectiveLayoutRef.current === 'ide') {
        setOpenTabIds((prev) => {
          if (prev.includes(id)) return prev;
          return mruOpenTabIds(prev, id);
        });
      }
      // Same note id does not remount Editor; click may leave focus on the sidebar so keys never reach CodeMirror (esp. Windows).
      window.setTimeout(() => editorRef.current?.focus(), 0);
    },
    [readExternalFile],
  );

  const handleArchiveCategory = useCallback(
    async (folderPath: string) => {
      const fp = normalizePath(folderPath) || GENERAL_PATH;
      if (isArchiveCategoryPath(fp)) return;
      const nMove = countNotesInCategorySubtree(vaultNotesRef.current, fp);
      if (nMove === 0) return;
      if (!window.confirm(`Move ${nMove} note(s) from “${fp}” (including subfolders) under Archive/…?`)) {
        return;
      }
      if (editorRef.current?.isDirty() && !(await editorRef.current.flush())) return;
      const targetPath = `Archive/${fp}`;
      const result = await window.mnemo.notes.moveCategory({
        sourcePath: fp,
        targetPath,
        includeDescendants: true,
      });
      if (result.failures.length) {
        window.alert(`${result.failures.length} of ${result.requested} notes could not be fully archived.`);
      }

      setCategoryColors((prev) => {
        const next = remapCategoryKeys(prev, fp, targetPath, true, result.affected !== result.requested);
        try {
          localStorage.setItem('mnemo.categoryColors', JSON.stringify(next));
        } catch {
          /* ignore */
        }
        return next;
      });
      setCategoryColorStamps((prev) => {
        const next = remapCategoryKeys(prev, fp, targetPath, true, result.affected !== result.requested);
        try {
          localStorage.setItem('mnemo.categoryColorStamps', JSON.stringify(next));
        } catch {
          /* ignore */
        }
        return next;
      });
      setCategorySortModes((prev) =>
        remapCategoryKeys(prev, fp, targetPath, true, result.affected !== result.requested),
      );

      await loadNotes();
      const activeId = activeNoteRef.current?.id;
      const activeChange = result.changes.find(change => change.id === activeId);
      if (activeChange) {
        setActiveNote(prev => prev && prev.id === activeChange.id
          ? { ...prev, tags: activeChange.tags, modified: activeChange.modified }
          : prev);
      }
    },
    [loadNotes],
  );

  const handleDeleteCategory = useCallback(
    async (folderPath: string) => {
      const fp = normalizePath(folderPath) || GENERAL_PATH;
      const list = vaultNotesRef.current;
      const ids: string[] = [];
      for (const n of list) {
        const cur = categoryPathFromTags(n.tags, list);
        if (cur === fp || cur.startsWith(`${fp}/`)) ids.push(n.id);
      }
      if (ids.length === 0) return;
      if (
        !window.confirm(`Permanently delete ${ids.length} note(s) in “${fp}” and subfolders? This cannot be undone.`)
      ) {
        return;
      }
      const result = await window.mnemo.notes.deleteMany(ids);
      if (result.failures.length) {
        window.alert(`${result.failures.length} of ${result.requested} notes could not be fully deleted.`);
      }
      const del = new Set(result.affectedIds);
      const beforeTabs = openTabIdsRef.current;
      const nextTabIds = beforeTabs.filter((x) => !del.has(x));
      setOpenTabIds(nextTabIds);

      setCategoryColors((prev) => {
        const next = result.affected === result.requested ? remapCategoryKeys(prev, fp, null) : prev;
        try {
          localStorage.setItem('mnemo.categoryColors', JSON.stringify(next));
        } catch {
          /* ignore */
        }
        return next;
      });
      setCategoryColorStamps((prev) => {
        const next = result.affected === result.requested ? remapCategoryKeys(prev, fp, null) : prev;
        try {
          localStorage.setItem('mnemo.categoryColorStamps', JSON.stringify(next));
        } catch {
          /* ignore */
        }
        return next;
      });
      setCategorySortModes((prev) =>
        result.affected === result.requested ? remapCategoryKeys(prev, fp, null) : prev,
      );

      await loadNotes();
      const activeId = activeNoteRef.current?.id;
      if (activeId && del.has(activeId)) {
        activeNoteRef.current = null;
        setActiveNote(null);
        if (effectiveLayoutRef.current === 'ide' && nextTabIds.length > 0) {
          const tidx = beforeTabs.indexOf(activeId);
          const pickIdx = Math.min(Math.max(0, tidx <= 0 ? 0 : tidx - 1), nextTabIds.length - 1);
          await handleSelectNote(nextTabIds[pickIdx]!);
        }
      }
    },
    [loadNotes, handleSelectNote],
  );

  const navigateNoteByDelta = useCallback(
    async (delta: number) => {
      const q = searchQueryRef.current.trim();
      const ide = effectiveLayoutRef.current === 'ide';
      if (ide) {
        const ids = openTabIdsRef.current;
        if (ids.length === 0) return;
        const curId = activeNoteRef.current?.id;
        let idx = curId ? ids.indexOf(curId) : -1;
        if (idx < 0) idx = delta > 0 ? -1 : 0;
        const nextIdx = (idx + delta + ids.length) % ids.length;
        await handleSelectNote(ids[nextIdx]!);
        return;
      }
      const list = q ? notesRef.current : vaultNotesRef.current;
      if (list.length === 0) return;
      const curId = activeNoteRef.current?.id;
      let idx = curId ? list.findIndex((n) => n.id === curId) : -1;
      if (idx < 0) idx = delta > 0 ? -1 : 0;
      const nextIdx = (idx + delta + list.length) % list.length;
      const id = list[nextIdx]!.id;
      await handleSelectNote(id);
    },
    [handleSelectNote],
  );

  const handleCreateNote = useCallback(async () => {
    if (editorRef.current?.isDirty() && !(await editorRef.current.flush())) return;
    const note = await window.mnemo.notes.create({
      title: 'Untitled',
      body: '',
      tags: [],
    });
    saveQueueRef.current!.seedRevision(note.id, note.modified);
    await loadNotes();
    if (showNoteHeader && !note.hideHeader) {
      focusTitleForNoteIdRef.current = note.id;
    }
    setActiveNote(note);
    if (effectiveLayoutRef.current === 'ide') {
      setOpenTabIds((prev) => mruOpenTabIds(prev, note.id));
    }
  }, [loadNotes, showNoteHeader]);

  const handleCreateSheet = useCallback(async () => {
    if (editorRef.current?.isDirty() && !(await editorRef.current.flush())) return;
    const note = await window.mnemo.notes.create({
      title: 'Untitled spreadsheet',
      body: serializeSheetDoc(emptySheetDoc()),
      tags: [],
      kind: 'sheet',
    });
    saveQueueRef.current!.seedRevision(note.id, note.modified);
    await loadNotes();
    if (showNoteHeader && !note.hideHeader) focusTitleForNoteIdRef.current = note.id;
    setActiveNote(note);
    if (effectiveLayoutRef.current === 'ide') {
      setOpenTabIds((prev) => mruOpenTabIds(prev, note.id));
    }
  }, [loadNotes, showNoteHeader]);

  const handleCloseAllTabs = useCallback(async () => {
    if (editorRef.current?.isDirty() && !(await editorRef.current.flush())) return;
    setOpenTabIds([]);
    setActiveNote(null);
  }, []);

  const handleCloseTabsToRight = useCallback(
    async (fromId: string) => {
      const cur = openTabIdsRef.current;
      const idx = cur.indexOf(fromId);
      if (idx < 0) return;
      const nextIds = cur.slice(0, idx + 1);
      if (nextIds.length === cur.length) return;
      const activeId = activeNoteRef.current?.id;
      if (activeId && !nextIds.includes(activeId)) {
        if (editorRef.current?.isDirty() && !(await editorRef.current.flush())) return;
        await handleSelectNote(fromId);
      }
      setOpenTabIds(nextIds);
    },
    [handleSelectNote],
  );

  const handleCloseTab = useCallback(
    async (id: string) => {
      if (activeNoteRef.current?.id === id && editorRef.current?.isDirty()) {
        if (!(await editorRef.current.flush())) return;
      }
      const cur = openTabIdsRef.current;
      const nextIds = cur.filter((x) => x !== id);
      setOpenTabIds(nextIds);
      if (activeNoteRef.current?.id !== id) return;
      if (nextIds.length === 0) {
        setActiveNote(null);
        return;
      }
      const idx = cur.indexOf(id);
      const pick = idx <= 0 ? 0 : idx - 1;
      const nextId = nextIds[Math.min(pick, nextIds.length - 1)]!;
      await handleSelectNote(nextId);
    },
    [handleSelectNote],
  );

  // Global keyboard shortcuts (after navigate helper). Capture phase so CodeMirror doesn't eat Ctrl+, / Alt+Shift+F first.
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F11') {
        e.preventDefault();
        void window.mnemo.toggleFullscreen();
        return;
      }
      if (showCommandPalette || showSettings || activeTab === 'help') {
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'Tab') {
        e.preventDefault();
        void navigateNoteByDelta(e.shiftKey ? -1 : 1);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === 'PageDown' || e.key === 'PageUp')) {
        e.preventDefault();
        void navigateNoteByDelta(e.key === 'PageDown' ? 1 : -1);
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        const t = e.target as HTMLElement | null;
        if (t?.closest?.('input, textarea, [contenteditable=true]')) return;
        e.preventDefault();
        void navigateNoteByDelta(e.key === 'ArrowDown' ? 1 : -1);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'O' || e.key === 'o')) {
        e.preventDefault();
        void (async () => {
          const files = await window.mnemo.file.open();
          if (files && files.length > 0) {
            for (const f of files) {
              fileCapabilitiesRef.current.set(f.path, f.capabilityId);
              await handleSelectNote(encodeFileTabId(f.path));
            }
          }
        })();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'p') {
        e.preventDefault();
        setShowCommandPalette(true);
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'g') {
        e.preventDefault();
        setRightPanel((p) => (p === 'graph' ? 'none' : 'graph'));
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'm') {
        e.preventDefault();
        setRightPanel((p) => (p === 'markdown-help' ? 'none' : 'markdown-help'));
      }
      const mod = e.ctrlKey || e.metaKey;
      const inCodeMirror = (e.target as HTMLElement | null)?.closest?.('.cm-editor') != null;
      if (mod && e.shiftKey && (e.key === 'C' || e.key === 'c')) {
        if (inCodeMirror && showSummaryMenuItemsRef.current && activeTab === 'note') {
          e.preventDefault();
          void editorRef.current?.copyAsSummary(false);
          return;
        }
      }
      if (mod && e.shiftKey && (e.key === 'V' || e.key === 'v')) {
        if (inCodeMirror && showSummaryMenuItemsRef.current && activeTab === 'note') {
          e.preventDefault();
          void editorRef.current?.pasteAsSummary(false);
          return;
        }
        e.preventDefault();
        setRightPanel((p) => (p === 'markdown-preview' ? 'none' : 'markdown-preview'));
      }
      if (mod && e.altKey && !e.shiftKey && (e.key === 'C' || e.key === 'c')) {
        if (inCodeMirror && showSummaryMenuItemsRef.current && activeTab === 'note') {
          e.preventDefault();
          void editorRef.current?.copyAsSummary(true);
          return;
        }
      }
      if (mod && e.altKey && !e.shiftKey && (e.key === 'V' || e.key === 'v')) {
        if (inCodeMirror && showSummaryMenuItemsRef.current && activeTab === 'note') {
          e.preventDefault();
          void editorRef.current?.pasteAsSummary(true);
          return;
        }
      }
      if (e.altKey && e.shiftKey && (e.key.toLowerCase() === 'f' || e.code === 'KeyF')) {
        e.preventDefault();
        void editorRef.current?.formatDocument();
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === ',' || e.code === 'Comma')) {
        e.preventDefault();
        setShowSettings(true);
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'n') {
        e.preventDefault();
        handleCreateNote();
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'b') {
        // With text selected in the note editor, or in a spreadsheet grid, Ctrl/⌘+B is Bold; otherwise toggle the sidebar.
        const target = e.target as HTMLElement | null;
        const inEditorSelection =
          (inCodeMirror && !!target && EditorView.findFromDOM(target)?.state.selection.main.empty === false) ||
          !!target?.closest('[data-sheet-grid]');
        if (!inEditorSelection) {
          e.preventDefault();
          setShowSidebar((s) => !s);
        }
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === 'H') {
        e.preventDefault();
        setShowNoteHeader((h) => !h);
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === 'L') {
        e.preventDefault();
        setShowLineNumbers((l) => !l);
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'n' && e.key !== 'n') {
        e.preventDefault();
        setShowNoteRefs((r) => !r);
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [showCommandPalette, showSettings, activeTab, navigateNoteByDelta, handleCreateNote, handleSelectNote]);

  // Menu command handler (used by both native menu IPC and custom MenuBar)
  const handleMenuCommand = useCallback(
    async (command: string) => {
      const note = activeNoteRef.current;
      switch (command) {
        case 'new-note':
          handleCreateNote();
          break;
        case 'new-sheet':
          void handleCreateSheet();
          break;
        case 'save':
          setSaveSignal((s) => s + 1);
          break;
        case 'save-as':
          if (note) {
            await window.mnemo.file.saveAs({
              title: note.title,
              body: note.body,
            });
          }
          break;
        case 'open': {
          const files = await window.mnemo.file.open();
          if (files && files.length > 0) {
            for (const f of files) {
              await window.mnemo.notes.create({
                title: f.title,
                body: f.body,
                tags: [],
              });
            }
            await loadNotes();
          }
          break;
        }
        case 'open-file-tab': {
          const files = await window.mnemo.file.open();
          if (files && files.length > 0) {
            for (const f of files) {
              fileCapabilitiesRef.current.set(f.path, f.capabilityId);
              await handleSelectNote(encodeFileTabId(f.path));
            }
          }
          break;
        }
        case 'workspace-choose': {
          const r = await window.mnemo.workspace.chooseFolder();
          if (r.ok) {
            await loadNotes();
            await refreshMergedPreferencesFromStore();
          }
          break;
        }
        case 'workspace-sync': {
          const r = await window.mnemo.workspace.sync();
          if (r.ok) {
            await loadNotes();
          }
          break;
        }
        case 'vault-new':
          setShowNewVaultDialog(true);
          break;
        case 'vault-manage':
          setShowSettings(true);
          break;
        case 'toggle-sidebar':
          setShowSidebar((s) => !s);
          break;
        case 'toggle-header':
          setShowNoteHeader((h) => !h);
          break;
        case 'toggle-line-numbers':
          setShowLineNumbers((l) => !l);
          break;
        case 'toggle-note-refs':
          setShowNoteRefs((r) => !r);
          break;
        case 'toggle-graph':
          setRightPanel((p) => (p === 'graph' ? 'none' : 'graph'));
          break;
        case 'toggle-markdown-help':
          setRightPanel((p) => (p === 'markdown-help' ? 'none' : 'markdown-help'));
          break;
        case 'toggle-markdown-preview':
          setRightPanel((p) => (p === 'markdown-preview' ? 'none' : 'markdown-preview'));
          break;
        case 'format-markdown':
          void editorRef.current?.formatDocument();
          break;
        case 'show-help':
          if (editorRef.current?.isDirty() && !(await editorRef.current.flush())) break;
          setActiveTab('help');
          break;
        case 'settings':
          setShowSettings(true);
          break;
        case 'toggle-grouped':
          setSidebarGrouped((g) => !g);
          break;
        case 'toggle-category-subtree':
          setSidebarIncludeSubfolders((v) => !v);
          break;
        case 'close-right-panel':
          setRightPanel('none');
          break;
        case 'refresh-notes': {
          const prefs = await window.mnemo.preferences.read();
          if (prefs.workspaceFolder?.trim()) {
            await window.mnemo.workspace.sync();
          }
          await syncNotesFromStore({ reloadActiveNote: true });
          await refreshMergedPreferencesFromStore();
          setEditorReloadNonce((n) => n + 1);
          break;
        }
        case 'toggle-fullscreen':
          void window.mnemo.toggleFullscreen();
          break;
        case 'note-next':
          void navigateNoteByDelta(1);
          break;
        case 'note-prev':
          void navigateNoteByDelta(-1);
          break;
        case 'layout-sidebar':
          setLayoutOverride('sidebar');
          break;
        case 'layout-top':
          setLayoutOverride('top');
          break;
        case 'layout-ide':
          setLayoutOverride('ide');
          break;
        case 'layout-inherit':
          setLayoutOverride('inherit');
          break;
        case 'quit':
          window.close();
          break;
      }
    },
    [
      handleCreateNote,
      handleSelectNote,
      loadNotes,
      navigateNoteByDelta,
      syncNotesFromStore,
      refreshMergedPreferencesFromStore,
    ],
  );

  const runPaletteCommand = useCallback(
    (command: string) => {
      setShowCommandPalette(false);
      void handleMenuCommand(command);
    },
    [handleMenuCommand],
  );

  // Renderer-level hotkey: Ctrl+N — new note (works even when focus is inside CodeMirror)
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'n') {
        e.preventDefault();
        handleCreateNote();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [handleCreateNote]);

  // Native menu commands from main process (accelerators still work via hidden native menu)
  useEffect(() => {
    const unsubscribe = window.mnemo.onMenuCommand(handleMenuCommand);
    return () => unsubscribe();
  }, [handleMenuCommand]);

  // Files opened via OS shell right-click or "Open with" (Windows registry / macOS CFBundleDocumentTypes)
  useEffect(() => {
    const unsubscribe = window.mnemo.onFileOpenedExternally(async ({ title, body }) => {
      if (editorRef.current?.isDirty() && !(await editorRef.current.flush())) return;
      const note = await window.mnemo.notes.create({ title, body, tags: [] });
      saveQueueRef.current!.seedRevision(note.id, note.modified);
      await loadNotes();
      setActiveNote(note);
      if (effectiveLayoutRef.current === 'ide') {
        setOpenTabIds((prev) => mruOpenTabIds(prev, note.id));
      }
    });
    return () => unsubscribe();
  }, [loadNotes]);

  const handleUpdateNote = useCallback(
    async (id: string, title: string, body: string) => {
      if (isFileTabId(id)) {
        const abs = decodeFileTabPath(id);
        if (!abs) return false;
        const ok = await writeExternalFile(abs, body);
        if (!ok) {
          setSaveState({ noteId: id, status: 'error', error: 'Could not write this file.' });
          return false;
        }
        if (activeNoteRef.current?.id === id) {
          setActiveNote((prev) =>
            prev && prev.id === id
              ? {
                  ...prev,
                  body,
                  modified: new Date().toISOString(),
                  title: fileTabBasename(abs),
                }
              : prev,
          );
        }
        setSaveState({ noteId: id, status: 'saved' });
        return true;
      }
      const current = activeNoteRef.current;
      if (current?.id === id) saveQueueRef.current!.seedRevision(id, current.modified);
      return saveQueueRef.current!.enqueue({ id, title, body });
    },
    [writeExternalFile],
  );

  useEffect(() => {
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (allowWindowCloseRef.current) return;
      if (!editorRef.current?.isDirty()) return;
      event.preventDefault();
      event.returnValue = '';
      void editorRef.current.flush().then(saved => {
        if (saved) {
          allowWindowCloseRef.current = true;
          window.close();
        }
      });
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, []);

  const handleDeleteNote = useCallback(
    async (id: string) => {
      if (isFileTabId(id)) {
        const beforeTabs = openTabIdsRef.current;
        const nextTabIds = beforeTabs.filter((x) => x !== id);
        setOpenTabIds(nextTabIds);
        if (activeNoteRef.current?.id !== id) return;
        if (nextTabIds.length === 0) {
          setActiveNote(null);
          return;
        }
        const tidx = beforeTabs.indexOf(id);
        const pickIdx = Math.min(Math.max(0, tidx <= 0 ? 0 : tidx - 1), nextTabIds.length - 1);
        await handleSelectNote(nextTabIds[pickIdx]!);
        return;
      }

      const q = searchQuery.trim();
      const listBefore = q ? notes : vaultNotes;
      const idx = listBefore.findIndex((n) => n.id === id);
      const ide = effectiveLayoutRef.current === 'ide';
      const beforeTabs = openTabIdsRef.current;
      const nextTabIds = beforeTabs.filter((x) => x !== id);

      await window.mnemo.notes.delete(id);
      setOpenTabIds(nextTabIds);
      await loadNotes();

      if (activeNoteRef.current?.id !== id) return;

      if (ide) {
        if (nextTabIds.length === 0) {
          setActiveNote(null);
          return;
        }
        const tidx = beforeTabs.indexOf(id);
        const pickIdx = Math.min(Math.max(0, tidx <= 0 ? 0 : tidx - 1), nextTabIds.length - 1);
        await handleSelectNote(nextTabIds[pickIdx]!);
        return;
      }

      const remaining = listBefore.filter((n) => n.id !== id);
      if (remaining.length === 0) {
        setActiveNote(null);
        return;
      }
      const pickIdx = Math.min(idx === 0 ? 0 : idx - 1, remaining.length - 1);
      const nextId = remaining[pickIdx]!.id;
      const note = await window.mnemo.notes.read(nextId);
      setActiveNote(note);
    },
    [searchQuery, notes, vaultNotes, loadNotes, handleSelectNote],
  );

  const handleRenameNote = useCallback(
    async (id: string) => {
      const item = vaultNotes.find((n) => n.id === id) ?? notes.find((n) => n.id === id);
      if (!item) return;
      const next = window.prompt('Note title', item.title);
      if (next === null) return;
      const trimmed = next.trim() || 'Untitled';
      if (trimmed === item.title) return;
      if (activeNoteRef.current?.id === id && editorRef.current?.isDirty()) {
        if (!(await editorRef.current.flush())) return;
      }
      const prevTitle = item.title;
      await window.mnemo.notes.update({ id, title: trimmed });
      await window.mnemo.notes.relocateWikilinksOnRename(prevTitle, trimmed);
      await loadNotes();
      if (activeNote?.id === id) {
        const n = await window.mnemo.notes.read(id);
        if (n) setActiveNote(n);
      }
    },
    [vaultNotes, notes, activeNote?.id, loadNotes],
  );

  const handleToggleHideNoteHeader = useCallback(
    async (id: string) => {
      const item = vaultNotes.find((n) => n.id === id) ?? notes.find((n) => n.id === id);
      if (!item) return;
      if (activeNoteRef.current?.id === id && editorRef.current?.isDirty()) {
        if (!(await editorRef.current.flush())) return;
      }
      const next = !item.hideHeader;
      await window.mnemo.notes.update({ id, hideHeader: next });
      await loadNotes();
      if (activeNote?.id === id) {
        const n = await window.mnemo.notes.read(id);
        if (n) setActiveNote(n);
      }
    },
    [vaultNotes, notes, activeNote?.id, loadNotes],
  );

  const handleSetCategory = useCallback(
    async (id: string, category: string) => {
      const noteItem = vaultNotes.find((n) => n.id === id);
      const oldTags = noteItem?.tags ?? [];
      const otherTags = oldTags.slice(1);
      let newTags: string[];
      if (category === '' || category === UNASSIGNED_PATH) {
        newTags = otherTags;
      } else if (category === GENERAL_PATH) {
        newTags = [GENERAL_PATH, ...otherTags];
      } else {
        newTags = [category, ...otherTags];
      }
      if (activeNoteRef.current?.id === id && editorRef.current?.isDirty()) {
        if (!(await editorRef.current.flush())) return;
      }
      const updated = await window.mnemo.notes.update({ id, tags: newTags });
      if (updated && activeNoteRef.current?.id === id) setActiveNote(updated);
      await loadNotes();
    },
    [vaultNotes, loadNotes],
  );

  const handleSearch = useCallback(
    async (query: string) => {
      setSearchQuery(query);
      if (!query.trim()) {
        await loadNotes();
        return;
      }
      const results = await window.mnemo.notes.search(query);
      setNotes(results);
    },
    [loadNotes],
  );

  /** Navigate to a note by title (for wikilink clicks). Creates note if not found. */
  const handleNavigateToTitle = useCallback(
    async (title: string) => {
      const id = await window.mnemo.notes.resolveTitle(title);
      if (id) {
        await handleSelectNote(id);
      } else {
        if (editorRef.current?.isDirty() && !(await editorRef.current.flush())) return;
        const newNote = await window.mnemo.notes.create({
          title,
          body: '',
          tags: [],
        });
        saveQueueRef.current!.seedRevision(newNote.id, newNote.modified);
        await loadNotes();
        setActiveNote(newNote);
        if (effectiveLayoutRef.current === 'ide') {
          setOpenTabIds((prev) => mruOpenTabIds(prev, newNote.id));
        }
      }
    },
    [handleSelectNote, loadNotes],
  );

  useEffect(() => {
    if (effectiveLayout !== 'ide') {
      setIdeTabTitleOverrides({});
      return;
    }
    const missing = openTabIds.filter((id) => !isFileTabId(id) && !vaultNotes.some((n) => n.id === id));
    if (missing.length === 0) {
      setIdeTabTitleOverrides({});
      return;
    }
    let cancelled = false;
    void (async () => {
      const next: Record<string, string> = {};
      for (const id of missing) {
        const n = await window.mnemo.notes.read(id);
        if (n?.title) next[id] = n.title;
      }
      if (!cancelled) setIdeTabTitleOverrides(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [effectiveLayout, openTabIds, vaultNotes]);

  const ideTabItems = useMemo(() => {
    const byId = new Map(vaultNotes.map((n) => [n.id, n] as const));
    return openTabIds.map((id) => {
      if (isFileTabId(id)) {
        const p = decodeFileTabPath(id);
        return {
          id,
          title: p ? fileTabBasename(p) : 'File',
          accentColor: undefined,
          isFile: true,
        };
      }
      const n = byId.get(id);
      const catPath = n ? categoryPathFromTags(n.tags, vaultNotes) : GENERAL_PATH;
      const accentColor = colorForCategoryPath(catPath, resolvedCategoryColors);
      const title = n?.title || ideTabTitleOverrides[id] || 'Untitled';
      return { id, title, accentColor, isFile: false };
    });
  }, [openTabIds, vaultNotes, resolvedCategoryColors, ideTabTitleOverrides]);

  /** Restore editor when IDE layout has tabs but no active note (e.g. fresh load). */
  useEffect(() => {
    if (effectiveLayout !== 'ide') return;
    if (activeNote) return;
    if (openTabIds.length === 0) return;
    const id = openTabIds[0];
    if (!id) return;
    let cancelled = false;
    void (async () => {
      try {
        if (isFileTabId(id)) {
          const abs = decodeFileTabPath(id);
          if (!abs) {
            if (!cancelled) setOpenTabIds((prev) => prev.filter((x) => x !== id));
            return;
          }
          const raw = await readExternalFile(abs);
          if (cancelled) return;
          if (raw === null) {
            setOpenTabIds((prev) => prev.filter((x) => x !== id));
            return;
          }
          const now = new Date().toISOString();
          setActiveNote({
            id: encodeFileTabId(abs),
            ref: 0,
            title: fileTabBasename(abs),
            body: raw,
            tags: [],
            created: now,
            modified: now,
            tenantId: 'default',
            links: [],
            hideHeader: false,
            kind: 'markdown',
            filePath: abs,
          });
          return;
        }
        const note = await window.mnemo.notes.read(id);
        if (!cancelled) setActiveNote(note);
      } catch {
        if (!cancelled) setOpenTabIds((prev) => prev.filter((x) => x !== id));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [effectiveLayout, activeNote, openTabIds, readExternalFile]);

  /** First switch to IDE with a note open: start tab strip with current note. */
  useEffect(() => {
    if (effectiveLayout !== 'ide' || !activeNote?.id) return;
    setOpenTabIds((prev) => (prev.length === 0 ? [activeNote.id] : prev));
  }, [effectiveLayout, activeNote?.id]);

  const sidebarProps = {
    vaultNotes,
    notes,
    activeNoteId: activeNote?.id ?? null,
    searchQuery,
    onSelectNote: handleSelectNote,
    onCreateNote: handleCreateNote,
    onRefreshVault: async () => {
      await syncNotesFromStore({ reloadActiveNote: true });
      await refreshMergedPreferencesFromStore();
      setEditorReloadNonce((n) => n + 1);
    },
    onDeleteNote: handleDeleteNote,
    onSearch: handleSearch,
    onSetCategory: handleSetCategory,
    onRenameNote: handleRenameNote,
    onToggleHideNoteHeader: handleToggleHideNoteHeader,
    onToggleSidebar: () => setShowSidebar((v) => !v),
    showNoteRefs,
    categoryColors,
    resolvedCategoryColors,
    categoryColorSwatches,
    categorySortModes,
    onSetCategorySortMode: handleSetCategorySortMode,
    onSetCategoryColor: handleSetCategoryColor,
    onRenameCategory: handleRenameCategory,
    onPromoteCategory: handlePromoteCategory,
    onDemoteCategory: handleDemoteCategory,
    onArchiveCategory: handleArchiveCategory,
    onDeleteCategory: handleDeleteCategory,
    grouped: sidebarGrouped,
    onGroupedChange: setSidebarGrouped,
    includeSubfolders: sidebarIncludeSubfolders,
    onIncludeSubfoldersChange: setSidebarIncludeSubfolders,
  };

  const editorMain = (
    <>
      {activeTab === 'help' ? (
        <HelpView onClose={() => setActiveTab('note')} />
      ) : activeNote ? (
        <>
          <div className="relative flex-1 flex flex-col min-h-0 min-w-0 overflow-hidden">
            <RemoteUpdateIndicator visible={remotePollIndicatorVisible} />
            {saveState?.noteId === activeNote.id && (
              <div
                className={`absolute right-3 top-2 z-30 flex items-center gap-2 rounded border px-2 py-1 text-[10px] shadow-sm ${
                  saveState.status === 'error'
                    ? 'border-red-500/60 bg-red-950/90 text-red-200'
                    : 'border-mnemo-border bg-mnemo-panel-elevated/90 text-mnemo-muted'
                }`}
                role="status"
              >
                <span>
                  {saveState.status === 'saving'
                    ? 'Saving…'
                    : saveState.status === 'dirty'
                      ? 'Unsaved changes'
                      : saveState.status === 'error'
                        ? saveState.error ?? 'Save failed'
                        : 'Saved'}
                </span>
                {saveState.status === 'error' && (
                  <button
                    type="button"
                    className="underline hover:text-white"
                    onClick={() => {
                      if (isFileTabId(activeNote.id)) void editorRef.current?.flush();
                      else void saveQueueRef.current?.retry(activeNote.id);
                    }}
                  >
                    Retry
                  </button>
                )}
              </div>
            )}
            {activeNote.kind === 'sheet' && !activeNote.filePath ? (
              <SheetEditor
                ref={editorRef}
                note={activeNote}
                onUpdate={handleUpdateNote}
                onDirty={noteId => setSaveState({ noteId, status: 'dirty' })}
                showHeader={showNoteHeader && !activeNote.hideHeader}
                saveSignal={saveSignal}
                reloadNonce={editorReloadNonce}
              />
            ) : (
            <Editor
              ref={editorRef}
              note={activeNote}
              onUpdate={handleUpdateNote}
              onDirty={noteId => setSaveState({ noteId, status: 'dirty' })}
              onNavigate={handleNavigateToTitle}
              showHeader={showNoteHeader && !activeNote.hideHeader}
              saveSignal={saveSignal}
              showLineNumbers={showLineNumbers}
              markdownPaintKey={markdownPaintKey}
              onEditorLiveBody={handleEditorLiveBody}
              reloadNonce={editorReloadNonce}
              editorSpellcheck={editorSpellcheck}
              editorAutocomplete={editorAutocomplete}
              editorLivePreview={editorLivePreview}
              editorFormatToolbar={editorFormatToolbar}
              showSummaryMenuItems={showSummaryMenuItems}
              tenantId={activeNote.tenantId}
            />
            )}
          </div>
          {!activeNote.filePath && <BacklinksPanel noteId={activeNote.id} onSelectNote={handleSelectNote} />}
        </>
      ) : (
        <div className="flex-1 flex items-center justify-center text-mnemo-dim select-none">
          <div className="text-center">
            <div className="text-5xl mb-4 opacity-20">μ</div>
            <p className="text-sm text-mnemo-muted">Select a note or create a new one</p>
            <p className="text-xs mt-2 text-mnemo-dim">
              Ctrl+P search · Ctrl+N new · Ctrl+Tab / Ctrl+Page Up/Down switch notes · Alt+↑/↓ outside inputs · Ctrl+G
              graph · Ctrl+M reference
            </p>
            <button
              type="button"
              onClick={handleCreateNote}
              className="mt-4 px-4 py-2 text-xs bg-mnemo-active hover:bg-mnemo-hover rounded-md transition-colors border border-mnemo-border-strong cursor-pointer text-mnemo-text"
            >
              New Note
            </button>
          </div>
        </div>
      )}
    </>
  );

  const rightRail = (
    <>
      {rightPanel === 'markdown-help' && <MarkdownHelper onClose={() => setRightPanel('none')} />}
      {rightPanel === 'markdown-preview' && activeNote && activeNote.kind !== 'sheet' && (
        <MarkdownPreviewPanel
          body={previewBody}
          onScrollToLine={(line) => editorRef.current?.scrollToLine(line)}
          onClose={() => setRightPanel('none')}
        />
      )}
      {rightPanel === 'graph' && (
        <div className="w-80 min-w-[280px] border-l border-mnemo-border flex flex-col bg-mnemo-panel shrink-0">
          <div className="flex items-center justify-between px-4 py-3 border-b border-mnemo-border">
            <span className="text-[11px] font-medium tracking-wide text-mnemo-muted">GRAPH</span>
            <button
              type="button"
              onClick={() => setRightPanel('none')}
              className="text-mnemo-dim hover:text-mnemo-muted text-xs cursor-pointer"
            >
              ✕
            </button>
          </div>
          <div className="flex-1 min-h-0">
            <GraphView
              onSelectNote={handleSelectNote}
              activeNoteId={activeNote?.id ?? null}
              showNoteRefs={showNoteRefs}
            />
          </div>
        </div>
      )}
    </>
  );

  const commandPaletteOverlay = showCommandPalette && (
    <CommandPalette
      onSelectNote={handleSelectNote}
      onRunCommand={runPaletteCommand}
      onClose={() => setShowCommandPalette(false)}
    />
  );

  const settingsOverlay = showSettings && (
    <div className="absolute inset-0 z-50 bg-mnemo-app">
      <SettingsView
        onClose={() => setShowSettings(false)}
        onWorkspaceChanged={handleWorkspaceChanged}
        themeId={themeId}
        onThemeIdChange={setThemeId}
        layoutOverride={layoutOverride}
        onLayoutOverrideChange={setLayoutOverride}
        showNoteRefs={showNoteRefs}
        onShowNoteRefsChange={setShowNoteRefs}
        autoColorCategories={autoColorCategories}
        onAutoColorCategoriesChange={setAutoColorCategories}
        editorSpellcheck={editorSpellcheck}
        editorAutocomplete={editorAutocomplete}
        editorLivePreview={editorLivePreview}
        editorFormatToolbar={editorFormatToolbar}
        onEditorSpellcheckChange={handleEditorSpellcheckChange}
        onEditorAutocompleteChange={handleEditorAutocompleteChange}
        onEditorLivePreviewChange={handleEditorLivePreviewChange}
        onEditorFormatToolbarChange={handleEditorFormatToolbarChange}
        markdownGlobal={markdownGlobal}
        markdownByTheme={markdownByTheme}
        onMarkdownGlobalChange={setMarkdownGlobal}
        onMarkdownThemeChange={handleMarkdownThemeChange}
        onSaved={() => {
          setActiveNote(null);
          loadNotes();
          void window.mnemo.preferences.save({});
        }}
      />
    </div>
  );

  return (
    <div className="relative flex flex-col h-screen w-screen bg-mnemo-app text-mnemo-text">
      {/* box-content so border-b is outside h-7; border-box + h-7 left 27px for flex kids and MenuBar (h-7) painted over the divider. */}
      <div className="box-content flex h-7 items-stretch shrink-0 border-b border-mnemo-border bg-mnemo-app">
        <MenuBar onCommand={handleMenuCommand} />
        <WorkspaceSwitcher
          refreshNonce={vaultSwitcherNonce}
          onNewVault={() => setShowNewVaultDialog(true)}
          onManageVaults={() => setShowSettings(true)}
          onWorkspaceChanged={handleWorkspaceChanged}
        />
      </div>
      <div className="flex flex-1 overflow-hidden min-h-0 min-w-0">
        {effectiveLayout === 'top' ? (
          <TopNavLayout>
            <Sidebar {...sidebarProps} layout="top" navColumnVisible={showSidebar}>
              <div className="flex flex-1 flex-row min-h-0 overflow-hidden">
                <main className="flex-1 flex flex-col overflow-hidden min-w-0">{editorMain}</main>
                {rightRail}
              </div>
            </Sidebar>
          </TopNavLayout>
        ) : effectiveLayout === 'ide' ? (
          <IdeLayout
            sidebarVisible={showSidebar}
            edgePeek={<SidebarEdgePeek onOpen={() => setShowSidebar(true)} />}
            sidebar={<Sidebar {...sidebarProps} layout="ide" />}
            tabBar={
              <EditorTabBar
                tabs={ideTabItems}
                activeId={activeNote?.id ?? null}
                onSelect={handleSelectNote}
                onClose={handleCloseTab}
                onNew={handleCreateNote}
                onCloseAllTabs={handleCloseAllTabs}
                onCloseTabsToRight={handleCloseTabsToRight}
              />
            }
            rail={rightRail}
          >
            {editorMain}
          </IdeLayout>
        ) : (
          <ClassicSidebarLayout
            sidebarVisible={showSidebar}
            edgePeek={<SidebarEdgePeek onOpen={() => setShowSidebar(true)} />}
            sidebar={<Sidebar {...sidebarProps} layout="sidebar" />}
            rail={rightRail}
          >
            {editorMain}
          </ClassicSidebarLayout>
        )}
      </div>
      {commandPaletteOverlay}
      {settingsOverlay}
      {showNewVaultDialog && (
        <NewVaultWorkspaceDialog
          open={showNewVaultDialog}
          onClose={() => setShowNewVaultDialog(false)}
          onCreated={() => setVaultSwitcherNonce((n) => n + 1)}
          onWorkspaceChanged={handleWorkspaceChanged}
        />
      )}
    </div>
  );
}

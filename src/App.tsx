import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { FilterSidebar } from "./components/FilterSidebar";
import { ModelGrid } from "./components/ModelGrid";
import { ModelErrorsBanner } from "./components/ModelErrorsBanner";
import { ModelDetailsDrawer } from "./components/ModelDetailsDrawer";
import { BulkEditDrawer } from "./components/BulkEditDrawer";
import { CollectionCoverCollage } from "./components/CollectionCoverCollage";
import CollectionEditDrawer from "./components/CollectionEditDrawer";
import { DonationDialog } from "./components/DonationDialog";
import { SettingsPage } from "./components/SettingsPage";
import { DemoPage } from "./components/DemoPage";
import { ThemeProvider } from "./components/ThemeProvider";
import { TagsProvider } from "./components/TagsContext";
import { ThemeToggle } from "./components/ThemeToggle";
import { Model } from "./types/model";
import { Category } from "./types/category";
import { AppConfig } from "./types/config";
import { ConfigManager } from "./utils/configManager";
// Import package.json to read the last published version (used as previous release)
import * as pkg from '../package.json';
import { applyFiltersToModels, FilterState } from "./utils/filterUtils";
import { sortModels, sortCollections, collectionsOnPage, SortKey } from "./utils/sortUtils";
import { buildModelsUrl, ModelPage, PAGE_SIZE } from "./utils/modelQuery";
import { useJson } from "./utils/useJson";
import { Menu, Palette, RefreshCw, Heart, FileCheck, Files, Box, Upload, List, ArrowLeft, Plus } from "lucide-react";
import ModelUploadDialog from "./components/ModelUploadDialog";
import { Button } from "./components/ui/button";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "./components/ui/dropdown-menu";
import { Checkbox } from "./components/ui/checkbox";
import { Toaster } from "./components/ui/sonner";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "./components/ui/alert-dialog";
import { Separator } from "./components/ui/separator";
import CollectionGrid from "./components/CollectionGrid";
import type { Collection } from "./types/collection";
import { SettingsSidebar } from './components/settings/SettingsSidebar';

// Function to load model data from JSON files
// Initial type for view
type ViewType = 'models' | 'settings' | 'demo' | 'collections' | 'collection-view';

/** Typing in the search box should not send a request per keystroke. */
function useDebouncedSearch(value: string, delayMs = 250) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    if (!value) { setSettled(value); return; }
    const timer = setTimeout(() => setSettled(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return value ? settled : value;
}

function AppContent() {
  const [selectedModel, setSelectedModel] = useState<Model | null>(null);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const [currentView, setCurrentView] = useState<ViewType>('models');
  const [appConfig, setAppConfig] = useState<AppConfig | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);

  const sortedCategories = useMemo(() => {
    const order = appConfig?.settings?.categorySortOrder ?? 'custom';
    if (order === 'alpha') {
      return [...categories].sort((a, b) => {
        if (a.label === 'Uncategorized') return -1;
        if (b.label === 'Uncategorized') return 1;
        return a.label.localeCompare(b.label);
      });
    }
    return categories;
  }, [categories, appConfig?.settings?.categorySortOrder]);
  const [isRefreshing, setIsRefreshing] = useState(false);
  // Track last applied category from the sidebar to detect user-driven category changes
  const [lastCategoryFilter, setLastCategoryFilter] = useState<string>('all');

  // Dialog states
  const [isDonationDialogOpen, setIsDonationDialogOpen] = useState(false);
  // Release notes dialog (shown once on initial load)
  const [isReleaseNotesOpen, setIsReleaseNotesOpen] = useState(false);
  const [dontShowReleaseNotes, setDontShowReleaseNotes] = useState(false);
  const releaseNotesChecked = useRef(false);

  // Bulk selection state
  const [isSelectionMode, setIsSelectionMode] = useState(false);
  const [selectedModelIds, setSelectedModelIds] = useState<string[]>([]);
  // Anchor index for shift-click range selection within the models on screen
  const [selectionAnchorIndex, setSelectionAnchorIndex] = useState<number | null>(null);
  const [isBulkEditOpen, setIsBulkEditOpen] = useState(false);
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
  // Collections state
  const [collections, setCollections] = useState<Collection[]>([]);
  const [activeCollection, setActiveCollection] = useState<Collection | null>(null);
  // Why the server could not read collections.json, if it could not
  const [collectionsError, setCollectionsError] = useState<string | null>(null);
  // Track where to return when leaving a collection view
  const [collectionReturnView, setCollectionReturnView] = useState<ViewType>('models');
  // Track last applied filters so we can reapply when navigating back from a collection or after refresh
  const [lastFilters, setLastFilters] = useState<{ search: string; category: string; printStatus: string; license: string; fileType: string; collectionId?: string; tags: string[]; showHidden: boolean; showMissingImages: boolean; sortBy?: string }>(
    { search: '', category: 'all', printStatus: 'all', license: 'all', fileType: 'all', collectionId: 'all', tags: [], showHidden: false, showMissingImages: false, sortBy: 'none' }
  );
  // Force sidebar to re-mount to reset its internal filter UI when switching contexts
  const [sidebarResetKey, setSidebarResetKey] = useState(0);
  // Remember last selected sort from sidebar so collections list can respect it
  const [currentSortBy, setCurrentSortBy] = useState<SortKey>('none');
  // Pagination state for the model grid
  const [currentPage, setCurrentPage] = useState(1);
  const configWithSortedCategories = useMemo(() => {
    if (!appConfig) return appConfig;
    return { ...appConfig, categories: sortedCategories };
  }, [appConfig, sortedCategories]);

  const applyCollectionScopedFilters = (
    modelsToFilter: Model[],
    filters: FilterState & { collectionId?: string }
  ) => {
    let scopedModels = modelsToFilter;
    const selectedCollectionId = filters.collectionId || 'all';
    if (selectedCollectionId !== 'all') {
      const selectedCollection = collections.find((collection) => collection.id === selectedCollectionId);
      const allowedIds = new Set(selectedCollection?.modelIds || []);
      scopedModels = scopedModels.filter((model) => allowedIds.has(model.id));
    }

    return applyFiltersToModels(scopedModels, filters, { keepCollectionMembers: currentView === 'collection-view' });
  };

  // --- Model data ---
  // The library grid gets one page at a time, filtered and sorted by the server.
  // Only a collection view (its members) and Settings (everything, for the tag,
  // category and integrity tools) load whole lists.
  const showsCollectionsOnly = currentView !== 'collection-view'
    && (lastFilters.fileType || '').toLowerCase() === 'collections';
  const debouncedSearch = useDebouncedSearch(lastFilters.search);
  const pageList = useJson<ModelPage<Model>>(
    appConfig && currentView === 'models' && !showsCollectionsOnly
      ? buildModelsUrl({ ...lastFilters, search: debouncedSearch }, currentPage, PAGE_SIZE)
      : null
  );
  const memberList = useJson<Model[]>(
    currentView === 'collection-view' && activeCollection
      ? `/api/models?collectionId=${encodeURIComponent(activeCollection.id)}&pageSize=0`
      : null,
    { discardOnPause: true }
  );
  const allList = useJson<Model[]>(currentView === 'settings' ? '/api/models?pageSize=0' : null, { discardOnPause: true });
  // Paused in Settings, so that leaving it picks up what was changed there
  const libraryShown = !!appConfig && currentView !== 'settings';
  const meta = useJson<{ tags?: string[] }>(libraryShown ? '/api/models/meta' : null);
  const covers = useJson<{ models: Model[] }>(libraryShown ? '/api/collections/cover-models' : null);

  const pageData = showsCollectionsOnly ? null : pageList.data;
  const pageModels = pageData?.models ?? [];
  const memberModels = (memberList.isCurrent && memberList.data) || [];
  const coverModels = covers.data?.models ?? [];
  const filteredMembers = useMemo(() => {
    const filtered = applyFiltersToModels(memberModels, {
      ...lastFilters,
      search: lastFilters.search.trim(),
      // Neither is offered by the sidebar in a collection view
      fileType: lastFilters.fileType?.toLowerCase() === 'collections' ? 'all' : lastFilters.fileType,
      collectionId: 'all',
    }, { keepCollectionMembers: true });
    return sortModels(filtered as any[], (lastFilters.sortBy as SortKey) || 'none') as Model[];
  }, [memberList.data, memberList.isCurrent, lastFilters]);
  const visibleModels = currentView === 'collection-view' ? filteredMembers : pageModels;

  // Every model seen so far, so a selection can reach across pages
  const knownModels = useRef(new Map<string, Model>());
  const remember = (list?: Model[] | null) => list?.forEach(m => knownModels.current.set(m.id, m));
  remember(pageList.data?.models);
  remember(memberList.data);
  remember(allList.data);

  /** Apply a local change to every list a model may be showing in. */
  const patchModels = (change: (model: Model) => Model) => {
    knownModels.current.forEach((model, id) => knownModels.current.set(id, change(model)));
    pageList.update(data => ({ ...data, models: data.models.map(change) }));
    memberList.update(list => list.map(change));
    allList.update(list => list.map(change));
    covers.update(data => ({ ...data, models: data.models.map(change) }));
  };

  const reloadLibrary = useCallback(async () => {
    const results = await Promise.all([
      pageList.reload(), memberList.reload(), allList.reload(), meta.reload(), covers.reload(),
    ]);
    return results.every(Boolean);
  }, []);

  // Deletions and filter changes can leave the grid past the last page
  useEffect(() => {
    const data = pageList.data;
    if (!data || !pageList.isCurrent) return;
    const lastPage = Math.max(1, data.totalPages);
    if (currentPage > lastPage) setCurrentPage(lastPage);
  }, [pageList.data, pageList.isCurrent, currentPage]);

  // The filter state a fresh context starts from, per the user's configured defaults.
  // Switching between the library and a collection resets to this, so the sidebar
  // controls and the models actually on screen never disagree.
  const buildDefaultFilters = () => ({
    search: '',
    category: appConfig?.filters?.defaultCategory || 'all',
    printStatus: appConfig?.filters?.defaultPrintStatus || 'all',
    license: appConfig?.filters?.defaultLicense || 'all',
    fileType: 'all',
    collectionId: 'all',
    tags: [] as string[],
    showHidden: false,
    showMissingImages: false,
    sortBy: appConfig?.filters?.defaultSortBy || 'none',
  });

  // Delete file type selection state
  const [includeThreeMfFiles, setIncludeThreeMfFiles] = useState(false);

  // Overflow menu state for small screens (used by header action overflow)
  // removed unused showOverflowMenu state; DropdownMenu manages its own open state

  // Optional initial tab to open when showing SettingsPage (e.g. 'integrity')
  const [settingsInitialTab, setSettingsInitialTab] = useState<string | undefined>(undefined);
  const [settingsAction, setSettingsAction] = useState<null | { type: 'hash-check' | 'generate'; fileType: '3mf' | 'stl' }>(null);

  // Load configuration and models on app startup
  useEffect(() => {
    async function loadInitialData() {
      try {
        console.debug('[App] loadInitialData() - starting. Checking localStorage key before loading config');

        let config: AppConfig | null = null;

        try {
          const stored = localStorage.getItem('3d-model-muncher-config');
          console.debug('[App] localStorage check for 3d-model-muncher-config:', stored ? '(present)' : '(missing)');

          if (stored) {
            // If localStorage has a value, load and validate it
            config = ConfigManager.loadConfig();
          } else {
            // No local config; attempt to fetch server-side config
            try {
              const resp = await fetch('/api/load-config');
              if (resp.ok) {
                const data = await resp.json();
                if (data && data.success && data.config) {
                  console.debug('[App] Loaded config from server /api/load-config, server lastModified=', data.config.lastModified);
                  config = data.config;
                  // Persist server config locally so subsequent loads use localStorage
                  try { ConfigManager.saveConfig(data.config); } catch (e) { console.warn('[App] Failed to save server config to localStorage', e); }
                }
              } else {
                console.debug('[App] /api/load-config responded with', resp.status);
              }
            } catch (e) {
              console.warn('[App] Failed to fetch server config:', e);
            }
          }
        } catch (e) {
          console.warn('[App] Error while checking localStorage or fetching server config:', e);
        }

        // Fallback to default if still null
        if (!config) {
          console.debug('[App] No config found locally or on server; using default config');
          config = ConfigManager.getDefaultConfig();
        }

        console.debug('[App] Initial config chosen, lastModified=', config.lastModified);
        setAppConfig(config);
        setCategories(config.categories);

        // Apply configured default filters (from appConfig); the model page is
        // requested as soon as these and the config are in place
        const defaultFilters = config.filters || { defaultCategory: 'all', defaultPrintStatus: 'all', defaultLicense: 'all' };
        const initialFilterState = {
          search: '',
          category: defaultFilters.defaultCategory || 'all',
          printStatus: defaultFilters.defaultPrintStatus || 'all',
          license: defaultFilters.defaultLicense || 'all',
          fileType: 'all',
          collectionId: 'all',
          tags: [] as string[],
          showHidden: false,
          showMissingImages: false,
          sortBy: defaultFilters.defaultSortBy || 'none',
        };
        setLastFilters(initialFilterState);
        setCurrentSortBy((initialFilterState.sortBy || 'none') as SortKey);
        // Load collections list
        try {
          const colResp = await fetch('/api/collections');
          const data = await colResp.json();
          if (colResp.ok && data?.success && Array.isArray(data.collections)) setCollections(data.collections);
          else setCollectionsError(data?.error || 'Failed to load collections');
        } catch (e) { /* ignore */ }
      } catch (error) {
        console.error('Failed to load configuration:', error);
        // Use default categories if config fails to load
        const defaultConfig = ConfigManager.getDefaultConfig();
        setAppConfig(defaultConfig);
        setCategories(defaultConfig.categories);
      }
    }

    loadInitialData();
  }, []);

  // Show release notes dialog once on initial load (not on every config update)
  // Only show release notes dialog when the major.minor version changes (ignore patch)
  useEffect(() => {
    if (!appConfig) return;
    if (releaseNotesChecked.current) return;
    releaseNotesChecked.current = true;

    try {
      // Helper to extract major.minor from a semver string
      const getMajorMinor = (v: string) => {
        const parts = (v || '').split('.');
        return parts.length >= 2 ? `${parts[0]}.${parts[1]}` : v;
      };

      // Use the previous release number from package.json (the last published version)
      // package.json is imported at build time and represents the distributor's last release.
      const rawVersion = (pkg && pkg.version) ? String(pkg.version) : ConfigManager.getDefaultConfig().version || '0.0.0';
      const previousVersion = getMajorMinor(rawVersion);
      const key = `release-notes:${previousVersion}`;
      const stored = localStorage.getItem(key);

      if (!stored) {
        // No stored preference - open dialog
        setIsReleaseNotesOpen(true);
      } else {
        // If stored == 'show' -> open; if 'hidden' -> keep closed
        if (stored === 'show') setIsReleaseNotesOpen(true);
      }
    } catch (e) {
      console.warn('Failed to check release notes preference', e);
      setIsReleaseNotesOpen(true);
    }
  }, [appConfig]);

  const closeReleaseNotes = (dontShow: boolean) => {
  // Persist preference per major.minor only
  const getMajorMinor = (v: string) => {
    const parts = (v || '').split('.');
    return parts.length >= 2 ? `${parts[0]}.${parts[1]}` : v;
  };
  const rawVersion = (pkg && pkg.version) ? String(pkg.version) : ConfigManager.getDefaultConfig().version || '0.0.0';
  const previousVersion = getMajorMinor(rawVersion);
    const key = `release-notes:${previousVersion}`;
    try {
      if (dontShow) {
        localStorage.setItem(key, 'hidden');
      } else {
        localStorage.setItem(key, 'show');
      }
    } catch (e) {
      console.warn('Failed to persist release notes preference', e);
    }
    setDontShowReleaseNotes(dontShow);
    setIsReleaseNotesOpen(false);
  };

  // use centralized applyFiltersToModels from utils/filterUtils

  const handleModelClick = (model: Model) => {
    if (isSelectionMode && (currentView === 'models' || currentView === 'collection-view')) {
      handleModelSelection(model.id);
      return;
    }
    setSelectedModel(model);
    setIsDrawerOpen(true);
  };

  const handleModelUpdate = (updatedModel: Model) => {
    // When updating the lightweight listing array with a full model from the
    // detail view, ensure thumbnail URL is available for the grid view.
    const withThumbnail = { ...updatedModel };
    if (!withThumbnail.thumbnailUrl && withThumbnail.id) {
      const hasImages = (Array.isArray(withThumbnail.parsedImages) && withThumbnail.parsedImages.length > 0) ||
        (withThumbnail.userDefined?.images && withThumbnail.userDefined.images.length > 0);
      if (hasImages) {
        withThumbnail.thumbnailUrl = `/api/model-thumbnail/${encodeURIComponent(withThumbnail.id)}`;
        withThumbnail.hasImages = true;
      }
    }

    patchModels(model => (model.id === withThumbnail.id ? { ...withThumbnail, inCollection: model.inCollection } : model));
    setSelectedModel(withThumbnail);

    // Refresh server tags in case tags were added/removed
    void meta.reload();
  };

  const handleBulkModelsUpdate = (updatedModels: Model[]) => {
    remember(updatedModels);
    allList.update(() => updatedModels);
    void meta.reload();
  };

  // Bulk selection handlers
  const toggleSelectionMode = () => {
    setIsSelectionMode(!isSelectionMode);
    if (isSelectionMode) {
      // Clear selections when exiting selection mode
      setSelectedModelIds([]);
      setSelectionAnchorIndex(null);
    }
  };

  const handleModelSelection = (modelId: string, opts?: { shiftKey?: boolean; index?: number }) => {
    const currentIndex = typeof opts?.index === 'number' ? opts!.index as number : visibleModels.findIndex(m => m.id === modelId);

    if (opts?.shiftKey && selectionAnchorIndex !== null && currentIndex !== -1) {
      // Select range between anchor and current index (inclusive)
      const start = Math.min(selectionAnchorIndex, currentIndex);
      const end = Math.max(selectionAnchorIndex, currentIndex);
      const rangeIds = visibleModels.slice(start, end + 1).map(m => m.id);
      setSelectedModelIds(prev => {
        const set = new Set(prev);
        // If entire range already selected, then unselect the range; otherwise add it.
        const allSelected = rangeIds.every(id => set.has(id));
        if (allSelected) {
          rangeIds.forEach(id => set.delete(id));
        } else {
          rangeIds.forEach(id => set.add(id));
        }
        return Array.from(set);
      });
      return;
    }

    // Toggle single selection and set new anchor
    setSelectedModelIds(prev =>
      prev.includes(modelId)
        ? prev.filter(id => id !== modelId)
        : [...prev, modelId]
    );
    if (currentIndex !== -1) setSelectionAnchorIndex(currentIndex);
  };

  // "Select all" covers what is on screen; other pages are only added by asking for them
  const selectAllModels = () => {
    setSelectedModelIds(prev => Array.from(new Set([...prev, ...visibleModels.map(model => model.id)])));
    setSelectionAnchorIndex(0);
  };

  // A late answer must not select anything once the context has changed
  const selectionRequest = useRef(0);
  useEffect(() => { selectionRequest.current++; }, [lastFilters, isSelectionMode, currentView]);

  const fetchWholeList = async (url: string): Promise<Model[]> => {
    const response = await fetch(url);
    if (!response.ok) throw new Error('Failed to fetch models');
    const list = await response.json() as Model[];
    remember(list);
    return list;
  };

  const selectAllMatchingModels = async () => {
    const request = ++selectionRequest.current;
    try {
      const matching = await fetchWholeList(buildModelsUrl(lastFilters, 1, 0));
      if (request !== selectionRequest.current) return;
      setSelectedModelIds(matching.map(model => model.id));
    } catch (error) {
      console.error('Failed to select all models:', error);
      toast("Could not select all models", { description: "Please try again" });
    }
  };

  const deselectAllModels = () => {
    selectionRequest.current++;
    setSelectedModelIds([]);
    setSelectionAnchorIndex(null);
  };

  const exitSelectionMode = () => {
    setSelectedModelIds([]);
    setIsSelectionMode(false);
    setSelectionAnchorIndex(null);
  };

  const getSelectedModels = (): Model[] => {
    return selectedModelIds
      .map(id => knownModels.current.get(id))
      .filter(Boolean) as Model[];
  };

  const handleBulkEdit = async () => {
    if (selectedModelIds.length === 0) {
      toast("No models selected", {
        description: "Please select models first before bulk editing"
      });
      return;
    }
    // Bulk edit saves what it is given, so selections from other pages are re-read first
    const onScreen = new Set(visibleModels.map(model => model.id));
    if (selectedModelIds.some(id => !onScreen.has(id))) {
      try {
        await fetchWholeList('/api/models?pageSize=0');
      } catch (error) {
        console.error('Failed to load the selected models:', error);
        toast("Could not load the selected models", { description: "Please try again" });
        return;
      }
    }
    setIsBulkEditOpen(true);
  };

  const handleBulkDeleteClick = () => {
    if (selectedModelIds.length === 0) {
      toast("No models selected", {
        description: "Please select models first before deleting"
      });
      return;
    }
    // Reset checkbox to default state when opening dialog (unchecked = only delete munchie.json)
    setIncludeThreeMfFiles(false);
    setIsDeleteDialogOpen(true);
  };

  const handleBulkDelete = async () => {
    console.debug('Bulk delete confirmed, current selection:', selectedModelIds);
    if (selectedModelIds.length === 0) {
      toast("No models selected", {
        description: `Please select models first before deleting. (current: ${selectedModelIds.join(',') || 'none'})`
      });
      return;
    }

    // Close the dialog first
    setIsDeleteDialogOpen(false);

    try {
      const fileTypes = ['json']; // Always delete munchie.json files
      if (includeThreeMfFiles) {
        // When the checkbox is checked, delete the 3D model files in addition to metadata
        fileTypes.push('3mf'); // add .3mf
        fileTypes.push('stl'); // add .stl
      }

      const fileTypeText = includeThreeMfFiles 
        ? 'munchie.json, .3mf and .stl files' 
        : 'munchie.json files';
      
      toast("Deleting model files...", {
        description: `Removing ${fileTypeText} for ${selectedModelIds.length} models`
      });

      // Call API to delete the actual files
      const deleteResponse = await fetch('/api/models/delete', {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ 
          modelIds: selectedModelIds,
          fileTypes: fileTypes
        })
      });

      if (!deleteResponse.ok) {
        throw new Error('Failed to delete model files');
      }

      const deleteResult = await deleteResponse.json();
      console.log('Delete result:', deleteResult);

      if (deleteResult.success) {
        // Only remove models that were actually deleted successfully: any of
        // the requested file types for this bulk deletion was removed
        const successfullyDeletedIds = selectedModelIds.filter(modelId =>
          deleteResult.deleted?.some((item: any) =>
            item.modelId === modelId && fileTypes.includes(item.type)
          )
        );

        const deleted = new Set(successfullyDeletedIds);
        const remaining = (list: Model[]) => list.filter(model => !deleted.has(model.id));
        deleted.forEach(id => knownModels.current.delete(id));
        pageList.update(data => ({ ...data, models: remaining(data.models), total: data.total - (data.models.length - remaining(data.models).length) }));
        memberList.update(remaining);
        
        // Clear selections
        setSelectedModelIds([]);
        
        const successCount = successfullyDeletedIds.length;
        const errorCount = deleteResult.errors?.length || 0;
        
        if (successCount > 0) {
          const fileTypeText = includeThreeMfFiles 
            ? 'munchie.json and .3mf files' 
            : 'munchie.json files';
          
          toast(`Deleted ${successCount} models`, {
            description: errorCount > 0 
              ? `${successCount} models deleted successfully (${fileTypeText}), ${errorCount} failed`
              : `${fileTypeText} have been permanently removed for ${successCount} models`
          });
        }
        
        if (errorCount > 0) {
          console.error('Deletion errors:', deleteResult.errors);
          toast(`${errorCount} models could not be deleted`, {
            description: "Check console for details"
          });
        }
        // The server also pruned the deleted ids from collections, so reload
        // those along with the models
        try {
          await refreshCollections();
        } catch (err) {
          console.error('Failed to refresh models after deletion:', err);
        }
      } else {
        throw new Error(deleteResult.error || 'Unknown deletion error');
      }
    } catch (error) {
      console.error('Failed to delete models:', error);
      toast("Failed to delete models", {
        description: "Files could not be deleted. Please try again."
      });
    }
  };

  const handleBulkUpdateModels = (updatedModelsData: Partial<Model> & { bulkTagChanges?: { add: string[]; remove: string[] } }) => {
    const selected = new Set(selectedModelIds);
    patchModels(model => {
      if (selected.has(model.id)) {
        let updatedModel = { ...model };

        // Handle regular field updates
        Object.keys(updatedModelsData).forEach(key => {
          if (key !== 'bulkTagChanges' && updatedModelsData[key as keyof Model] !== undefined) {
            (updatedModel as any)[key] = updatedModelsData[key as keyof Model];
          }
        });

        // Handle special tag operations
        if (updatedModelsData.bulkTagChanges) {
          const { add, remove } = updatedModelsData.bulkTagChanges;
          
          // Start with current tags, ensure it's an array
          let newTags = [...(updatedModel.tags || [])];
          
          // Remove specified tags
          if (remove && remove.length > 0) {
            newTags = newTags.filter(tag => !remove.includes(tag));
          }
          
          // Add new tags (avoiding duplicates)
          if (add && add.length > 0) {
            add.forEach(tag => {
              if (!newTags.includes(tag)) {
                newTags.push(tag);
              }
            });
          }
          
          updatedModel.tags = newTags;
        }

        return updatedModel;
      }
      return model;
    });

    // Clear selections and exit selection mode
    setSelectedModelIds([]);
    setIsSelectionMode(false);
    setIsBulkEditOpen(false);

    // Build summary message
    const changes = [];
    if (updatedModelsData.category) changes.push(`category to ${updatedModelsData.category}`);
    if (updatedModelsData.license) changes.push(`license to ${updatedModelsData.license}`);
    if (updatedModelsData.isPrinted !== undefined) changes.push(`print status to ${updatedModelsData.isPrinted ? 'printed' : 'not printed'}`);
    if (updatedModelsData.bulkTagChanges) {
      const { add, remove } = updatedModelsData.bulkTagChanges;
      if (add && add.length > 0) changes.push(`added ${add.length} tag${add.length > 1 ? 's' : ''}`);
      if (remove && remove.length > 0) changes.push(`removed ${remove.length} tag${remove.length > 1 ? 's' : ''}`);
    }
    if (updatedModelsData.notes !== undefined) changes.push('notes');
    if (updatedModelsData.source !== undefined) changes.push('source URL');
    if (updatedModelsData.price !== undefined) changes.push(`price to ${updatedModelsData.price?.toFixed(2) || '0.00'}`);

    const changeText = changes.length > 0 ? ` (${changes.join(', ')})` : '';

    toast(`Updated ${selectedModelIds.length} models`, {
      description: `Bulk changes have been applied successfully${changeText}`
    });
  };

  // Merge exact updated models returned from BulkEditDrawer to avoid a full re-fetch.
  const handleBulkSavedModels = (updatedModels: Model[]) => {
    if (!updatedModels || updatedModels.length === 0) return;

    const updatedMap = new Map(updatedModels.map(m => [m.id, m]));

    patchModels(m => updatedMap.has(m.id) ? { ...m, ...(updatedMap.get(m.id) as Model) } : m);
    void meta.reload();

    // Clear selection mode and bulk edit drawer
    setSelectedModelIds([]);
    setIsSelectionMode(false);
    setIsBulkEditOpen(false);
  };


  const handleFilterChange = (filters: {
    search: string;
    category: string;
    printStatus: string;
    license: string;
    fileType: string;
    collectionId?: string;
    tags: string[];
    showHidden: boolean;
    showMissingImages: boolean;
    sortBy?: string;
  }) => {
    // Capture sort selection up front so collections views can react even if we early-return
    const incomingSort = (filters.sortBy || 'none') as SortKey;
    setCurrentSortBy(incomingSort);
    const incomingFileType = (filters.fileType || 'all').toLowerCase();
    // If the user is viewing Settings and selects a category in the sidebar,
    // automatically switch to the Models view with that category applied.
    const incomingCategory = (filters.category || 'all');
    if (
      currentView === 'settings' &&
      incomingCategory.toLowerCase() !== (lastCategoryFilter || 'all').toLowerCase()
    ) {
      setCurrentView('models');
    }

    // The grid follows these: they are the query for the server, or the filter
    // over a collection's members
    setLastFilters({ ...filters });
    setCurrentPage(1);
    // Reset anchor when the visible list changes order/content
    setSelectionAnchorIndex(null);
    // Update last seen category for future comparisons
    setLastCategoryFilter(incomingCategory);

    // Drop selections the new filters exclude
    if (isSelectionMode) {
      const collectionsOnly = currentView !== 'collection-view' && incomingFileType === 'collections';
      const kept = collectionsOnly ? [] : applyCollectionScopedFilters(getSelectedModels(), {
        ...filters,
        search: filters.search.trim(),
        fileType: incomingFileType === 'collections' ? 'all' : filters.fileType,
      });
      setSelectedModelIds(kept.map(model => model.id));
    }
  };

  const handleRefreshModels = async () => {
    setIsRefreshing(true);
    try {
      toast("Reloading model metadata...", {
        description: "Refreshing from existing JSON files"
      });

      // Only fetch existing models without triggering generation
      if (await reloadLibrary()) {
        toast("Models reloaded successfully", {
          description: "Loaded from existing files"
        });
      } else {
        toast("Failed to reload models", {
          description: "Please try again later"
        });
      }
    } finally {
      setIsRefreshing(false);
    }
  };

  // "Refresh" in the menu: have the server look at the disk first, so changes
  // made outside the app show up
  const refreshFromDisk = async () => {
    setIsRefreshing(true);
    try {
      await fetch('/api/rebuild-index', { method: 'POST' });
    } catch (error) {
      console.warn('Failed to re-read the library:', error);
    }
    await handleRefreshModels();
  };

  const handleCategoriesUpdate = (updatedCategories: Category[]) => {
    setCategories(updatedCategories);
    
    // Update config with new categories
    if (appConfig) {
      const updatedConfig = {
        ...appConfig,
        categories: updatedCategories
      };
      setAppConfig(updatedConfig);
      
      // Auto-save if enabled
      if (updatedConfig.settings.autoSave) {
        try {
          ConfigManager.saveConfig(updatedConfig);
          // Also attempt to persist to server-side file
          fetch('/api/save-config', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(updatedConfig)
          }).then(r => r.ok || console.warn('Server config save failed', r.statusText)).catch(err => console.warn('Server save-config error:', err));
        } catch (error) {
          console.error('Failed to auto-save config:', error);
        }
      }
    }
  };

  const handleConfigUpdate = (updatedConfig: AppConfig) => {
    try {
      // Save to localStorage first
      ConfigManager.saveConfig(updatedConfig);
      // Also persist to server-side file
      fetch('/api/save-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updatedConfig)
      }).then(r => r.ok || console.warn('Server config save failed', r.statusText)).catch(err => console.warn('Server save-config error:', err));
      // Then update state
      setAppConfig(updatedConfig);
      setCategories(updatedConfig.categories);
    } catch (error) {
      console.error('Failed to save config:', error);
    }
  };

  const toggleSidebar = () => {
    setIsSidebarOpen(!isSidebarOpen);
  };

  const handleSettingsClick = () => {
    setSettingsInitialTab(undefined);
    setCurrentView('settings');
    // Close drawer if open and clear selections
    setIsDrawerOpen(false);
    setIsSelectionMode(false);
    setSelectedModelIds([]);
  };

  // Upload dialog state
  const [isUploadDialogOpen, setIsUploadDialogOpen] = useState(false);
  const [isCreateEmptyCollectionOpen, setIsCreateEmptyCollectionOpen] = useState(false);

  const openSettingsOnTab = (tab: string, action?: { type: 'hash-check' | 'generate'; fileType: '3mf' | 'stl' }) => {
    setSettingsInitialTab(tab);
    setCurrentView('settings');
    setIsDrawerOpen(false);
    setIsSelectionMode(false);
    setSelectedModelIds([]);
    if (action) setSettingsAction(action);
  };

  // Header actions: trigger same backend endpoints as SettingsPage
  // We'll trigger checks/generates by opening Settings -> File Integrity and passing an action

  const handleDemoClick = () => {
    setCurrentView('demo');
    // Close drawer if open and clear selections
    setIsDrawerOpen(false);
    setIsSelectionMode(false);
    setSelectedModelIds([]);
  };

  const handleBackToModels = () => {
    setCurrentView('models');
  };

  // Collections helpers and effects
  const openCollectionsList = () => {
    setCurrentView('collections');
    setIsDrawerOpen(false);
    setIsSelectionMode(false);
  };
  // Put the sidebar and the grid back on the configured defaults, on page 1
  const resetFilters = (overrides: Partial<ReturnType<typeof buildDefaultFilters>> = {}) => {
    const next = { ...buildDefaultFilters(), ...overrides };
    setLastFilters(next);
    setCurrentSortBy((next.sortBy || 'none') as SortKey);
    setCurrentPage(1);
    setSidebarResetKey(k => k + 1);
    setSelectedModelIds([]);
    setSelectionAnchorIndex(null);
    setIsSelectionMode(false);
  };
  const openCollection = (col: Collection, returnView: ViewType = 'collections') => {
    setActiveCollection(col);
    setCurrentView('collection-view');
    setIsDrawerOpen(false);
    setCollectionReturnView(returnView);
    // Every member is shown: configured default filters do not apply here, and
    // models hidden by hand are included
    resetFilters({ showHidden: true, category: 'all', printStatus: 'all', license: 'all' });
  };
  const refreshCollections = async () => {
    try {
      const r = await fetch('/api/collections');
      const data = await r.json();
      if (r.ok && data?.success && Array.isArray(data.collections)) {
        setCollectionsError(null);
        setCollections(data.collections);
        // Keep activeCollection in sync with latest modelIds
        setActiveCollection(active => active
          ? data.collections.find((c: any) => c.id === active.id) ?? active
          : active);
      } else {
        setCollectionsError(data?.error || 'Failed to load collections');
      }
      // Also reload the models: who is a member decides what the grid shows
      return await reloadLibrary();
    } catch (e) {
      // Reported rather than swallowed: callers such as the upload dialog need to
      // tell the user when the grid they are looking at is stale.
      console.error('Failed to refresh collections:', e);
      return false;
    }
  };
  // A collection filter must not outlive the collection it points at. Deleting the
  // collection you are filtering by would otherwise leave every model filtered out
  // with no way back except Clear Filters, since the dropdown falls back to showing
  // "All Collections" while still emitting the missing id.
  useEffect(() => {
    const selectedId = lastFilters.collectionId;
    if (!selectedId || selectedId === 'all') return;
    if (collections.some(collection => collection.id === selectedId)) return;

    setLastFilters({ ...lastFilters, collectionId: 'all' });
    setCurrentPage(1);
    setSidebarResetKey(k => k + 1);
  }, [collections, lastFilters]);

  // Listen for collection-updated events from ModelDetailsDrawer (add/remove)
  useEffect(() => {
    const handler = () => { refreshCollections(); };
    window.addEventListener('collection-updated', handler);
    return () => window.removeEventListener('collection-updated', handler);
  }, []);

  const handleDonationClick = () => {
    setIsDonationDialogOpen(true);
  };

  const getViewTitle = () => {
    switch (currentView) {
      case 'settings':
        return 'Settings';
      case 'demo':
        return 'UI Demo';
      default:
        return 'Organize & Print';
    }
  };

  const globalTags = meta.data?.tags ?? [];

  // Derive the collections that should be visible in the main grid based on current filters
  const collectionsForDisplay = useMemo(() => {
    if (!Array.isArray(collections) || collections.length === 0) {
      return [] as Collection[];
    }

  const filters = lastFilters;
    const fileType = (filters.fileType || 'all').toLowerCase();
    if (fileType === '3mf' || fileType === 'stl') {
      return [] as Collection[];
    }

    let filteredList = collections.slice();
    const selectedCollectionId = filters.collectionId || 'all';
    if (selectedCollectionId !== 'all') {
      filteredList = filteredList.filter((collection) => collection.id === selectedCollectionId);
    }

    const searchTerm = (filters.search || '').trim().toLowerCase();
    if (searchTerm) {
      filteredList = filteredList.filter(col => {
        const nameMatch = (col.name || '').toLowerCase().includes(searchTerm);
        const descriptionMatch = (col.description || '').toLowerCase().includes(searchTerm);
        const tagsMatch = (col.tags || []).some(tag => tag.toLowerCase().includes(searchTerm));
        return nameMatch || descriptionMatch || tagsMatch;
      });
    }

    const hasCategoryFilter = filters.category && filters.category !== 'all';
    if (hasCategoryFilter) {
      const targetCategory = (filters.category || '').toLowerCase();
      filteredList = filteredList.filter(col => (col.category || '').toLowerCase() === targetCategory);
    }

    if (Array.isArray(filters.tags) && filters.tags.length > 0) {
      const targetTags = filters.tags.map(tag => tag.toLowerCase());
      filteredList = filteredList.filter(col => {
        const collectionTags = (col.tags || []).map(tag => tag.toLowerCase());
        return targetTags.every(tag => collectionTags.includes(tag));
      });
    }

    return filteredList;
  }, [collections, lastFilters]);

  // Don't render until config is loaded
  if (!appConfig) {
    return (
      <TagsProvider tags={globalTags}>
        <div className="flex items-center justify-center h-screen bg-background">
          <div className="text-center space-y-4">
            <div className="flex items-center justify-center w-16 h-16 bg-gradient-primary rounded-xl shadow-lg mx-auto">
              <img
                src="/images/favicon-32x32.png"
                alt="3D Model Muncher"
                className="animate-pulse"
              />
            </div>
            <div>
              <h2 className="text-lg font-semibold">Loading 3D Model Muncher</h2>
              <p className="text-muted-foreground">Initializing configuration...</p>
            </div>
          </div>
        </div>
      </TagsProvider>
    );
  }

  return (
    <TagsProvider tags={globalTags}>
    <div className="flex h-screen bg-background">
      {/* Mobile Overlay */}
      {isSidebarOpen && (
        <div 
          className="fixed inset-0 bg-black/50 z-20 lg:hidden"
          onClick={() => setIsSidebarOpen(false)}
        />
      )}

      {/* Sidebar */}
      <div className={`
        fixed lg:relative z-30 lg:z-0
        h-full bg-sidebar border-r border-sidebar-border shadow-xl
        transform transition-all duration-300 ease-in-out
        ${currentView === 'settings' 
          ? (isSidebarOpen ? 'w-64 translate-x-0' : 'w-0 lg:w-16 -translate-x-full lg:translate-x-0')
          : (isSidebarOpen ? 'w-80 translate-x-0' : 'w-0 lg:w-12 -translate-x-full lg:translate-x-0')}
        overflow-hidden
      `}
      onClick={() => !isSidebarOpen && setIsSidebarOpen(true)}
      >
        {currentView === 'settings' ? (
          <SettingsSidebar
            selectedTab={settingsInitialTab || 'general'}
            onTabChange={(tab) => setSettingsInitialTab(tab)}
            isOpen={isSidebarOpen}
            onClose={() => setIsSidebarOpen(false)}
          />
        ) : (
          <FilterSidebar 
            key={sidebarResetKey}
            onFilterChange={handleFilterChange}
            onCategoryChosen={(label) => {
              // Switch to models view if currently in settings and the user explicitly chose a category
              if (currentView === 'settings') {
                setCurrentView('models');
              }
              // Also remember the category so the filter stays consistent
              setLastCategoryFilter(label || 'all');
            }}
            isOpen={isSidebarOpen}
            onClose={() => setIsSidebarOpen(false)}
            onSettingsClick={handleSettingsClick}
            categories={sortedCategories}
            collections={collections}
            showCollectionFilter={currentView !== 'collection-view'}
            models={currentView === 'collection-view' ? memberModels : pageModels}
            availableTags={currentView === 'collection-view' ? undefined : globalTags}
            initialFilters={{
              search: lastFilters.search ?? '',
              category: lastFilters.category || appConfig?.filters?.defaultCategory || 'all',
              printStatus: lastFilters.printStatus || appConfig?.filters?.defaultPrintStatus || 'all',
              license: lastFilters.license || appConfig?.filters?.defaultLicense || 'all',
              fileType: lastFilters.fileType || 'all',
              collectionId: currentView === 'collection-view' ? 'all' : (lastFilters.collectionId || 'all'),
              tags: lastFilters.tags || [],
              // In collection view, default to showing hidden items so the collection shows everything
              showHidden: currentView === 'collection-view' ? true : !!lastFilters.showHidden,
              showMissingImages: !!lastFilters.showMissingImages,
              sortBy: lastFilters.sortBy || appConfig?.filters?.defaultSortBy || 'none',
            }}
          />
        )}
      </div>

  {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Header */}
        <div className="flex items-center justify-between gap-2 p-4 border-b bg-card shadow-sm shrink-0">
          <div className="flex items-center gap-3">
            <Button
              variant="ghost"
              size="sm"
              onClick={toggleSidebar}
              className="p-2 hover:bg-accent transition-colors"
            >
              <Menu className="h-4 w-4" />
            </Button>
            {!isSidebarOpen && (
              <div className="flex items-center gap-3">
                <div className="flex items-center justify-center w-10 h-10 bg-gradient-primary rounded-xl shadow-lg">
                  <img
                    src="/images/favicon-32x32.png"
                    alt="3D Model Muncher"
                  />
                </div>
                <div>
                  <h1 className="text-lg font-semibold text-foreground tracking-tight leading-none">
                    3D Model Muncher
                  </h1>
                  <p className="text-xs text-muted-foreground mt-1 font-medium">
                    {getViewTitle()}
                  </p>
                </div>
              </div>
            )}
          </div>
          
          <div className="flex items-center gap-2">
            {/* Responsive Button Group with Overflow Menu */}
            <div className="flex items-center gap-2">
              {/* Refresh (visible when in models view) - moved into Actions dropdown
                  The old standalone button is commented out below. */}
              { /*
              {currentView === 'models' && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={handleRefreshModels}
                  disabled={isRefreshing}
                  className="p-2 hover:bg-accent transition-colors"
                  title="Refresh model metadata"
                >
                  <RefreshCw className={`h-4 w-4 ${isRefreshing ? 'animate-spin' : ''}`} />
                </Button>
              )}
              */ }

              {/* Theme toggle (always visible) */}
              <ThemeToggle />

              {/* Quick File Actions dropdown (3MF/STL check/generate) */}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="sm" className="p-2 hover:bg-accent transition-colors" title="Actions" aria-label="Actions">
                    <Box className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuItem onClick={() => setIsUploadDialogOpen(true)}>
                    <Upload className="h-4 w-4 mr-2" /> Upload Files
                  </DropdownMenuItem>
                  <Separator className="mt-2 mb-2" />
                  <DropdownMenuItem onClick={() => { void refreshFromDisk(); }} disabled={isRefreshing}>
                    <RefreshCw className={`h-4 w-4 mr-2 ${isRefreshing ? 'animate-spin' : ''}`} /> Refresh
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={openCollectionsList}>
                    <List className="h-4 w-4 mr-2" /> Collections
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => openSettingsOnTab('integrity', { type: 'hash-check', fileType: undefined as any })}>
                    <FileCheck className="h-4 w-4 mr-2" /> File Check
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => openSettingsOnTab('integrity', { type: 'generate', fileType: undefined as any })}>
                    <Files className="h-4 w-4 mr-2" /> Generate Munchies
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>

              <Button
                variant="ghost"
                size="sm"
                onClick={handleDonationClick}
                className="p-2 hover:bg-accent transition-colors"
                title="Support the project"
              >
                <Heart className="h-4 w-4" />
              </Button>

              {/* UI Demo button */}
              <div className="hidden">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={handleDemoClick}
                  className="p-2 hover:bg-accent transition-colors"
                  title="UI Demo"
                >
                  <Palette className="h-4 w-4" />
                </Button>
              </div>
            </div>
          </div>
        </div>

        {/* Main Content Area */}
        <div className="flex-1 min-h-0">
          {currentView === 'models' && pageList.failed && (
            <div className="px-4 py-2 bg-yellow-50 border-b border-yellow-200 text-yellow-800 text-sm">
              Could not load models. Use Refresh in the Actions menu to try again.
            </div>
          )}
          {currentView === 'models' && <ModelErrorsBanner models={pageList.data} />}
          {collectionsError && (
            <div role="alert" data-testid="collections-error" className="mx-4 mt-4 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm">
              {collectionsError}
            </div>
          )}
          {currentView === 'models' ? (
            <ModelGrid
              models={pageModels}
              collectionModels={coverModels}
              collections={collectionsOnPage(
                sortCollections(collectionsForDisplay, currentSortBy),
                showsCollectionsOnly ? { models: [], page: 1, totalPages: 1 } : pageData,
                currentSortBy
              )}
              totalCount={pageData?.total ?? 0}
              isLoading={pageList.loading && !pageData}
              onSelectAllMatching={selectAllMatchingModels}
              sortBy={currentSortBy}
              onModelClick={handleModelClick}
              onOpenCollection={(id) => {
                const col = collections.find(c => c.id === id);
                // When opened from the main grid, return to models on back
                if (col) openCollection(col, 'models');
              }}
              onCollectionChanged={refreshCollections}
              isSelectionMode={isSelectionMode}
              selectedModelIds={selectedModelIds}
              onModelSelection={handleModelSelection}
              onToggleSelectionMode={toggleSelectionMode}
              onSelectAll={selectAllModels}
              onDeselectAll={deselectAllModels}
              onBulkEdit={handleBulkEdit}
              onBulkDelete={handleBulkDeleteClick}
              config={configWithSortedCategories}
              currentPage={currentPage}
              pageSize={PAGE_SIZE}
              onPageChange={(page) => {
                setCurrentPage(page);
                setSelectionAnchorIndex(null);
              }}
            />
          ) : currentView === 'settings' && !allList.data ? (
            <div className="p-6 text-sm text-muted-foreground">
              {allList.failed ? 'Could not load the library.' : 'Loading the library…'}
            </div>
          ) : currentView === 'settings' ? (
            <SettingsPage 
              onBack={handleBackToModels} 
              categories={sortedCategories}
              onCategoriesUpdate={handleCategoriesUpdate}
              config={appConfig}
              onConfigUpdate={handleConfigUpdate}
              models={allList.data!}
              onModelsUpdate={handleBulkModelsUpdate}
              onModelClick={handleModelClick}
              onDonationClick={handleDonationClick}
              selectedTab={settingsInitialTab || 'general'}
              onTabChange={(tab) => setSettingsInitialTab(tab)}
              settingsAction={settingsAction}
              onActionHandled={() => setSettingsAction(null)}
            />
          ) : currentView === 'collections' ? (
            <div className="h-full flex flex-col">
              <div className="p-4 lg:p-6 border-b bg-card shadow-sm shrink-0 flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <Button variant="ghost" size="sm" onClick={handleBackToModels} className="gap-2" title="Back to models">
                    <ArrowLeft className="h-4 w-4" />
                    Models
                  </Button>
                  <div className="font-semibold">Collections</div>
                </div>
                <div className="flex items-center gap-2">
                  <Button variant="outline" size="sm" onClick={() => setIsCreateEmptyCollectionOpen(true)} className="gap-2">
                    <Plus className="h-4 w-4" />
                    New Collection
                  </Button>
                  <Button variant="ghost" size="sm" onClick={refreshCollections} title="Refresh collections">
                    <RefreshCw className="h-4 w-4" />
                  </Button>
                </div>
              </div>
              <div className="p-4 lg:p-6">
                {collectionsForDisplay.length === 0 ? (
                  <div className="text-sm text-muted-foreground">
                    {collections.length === 0
                      ? 'No collections yet. Create one here, or select some models and create one from the selection.'
                      : 'No collections match the current filters.'}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    {sortCollections(collectionsForDisplay, currentSortBy).map(c => (
                      <button key={c.id} onClick={() => openCollection(c)} className="p-4 text-left rounded-lg border bg-card hover:bg-accent/50 transition-colors">
                        <div className="flex items-center gap-3">
                          <CollectionCoverCollage
                            collection={c}
                            models={coverModels}
                            className="relative w-16 h-12 rounded overflow-hidden flex-shrink-0"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="font-medium truncate">{c.name}</div>
                            <div className="text-xs text-muted-foreground mt-1">{(c.modelIds || []).length} items</div>
                            {c.description && <div className="text-xs line-clamp-2 mt-2">{c.description}</div>}
                          </div>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : currentView === 'collection-view' && activeCollection && !memberList.isCurrent ? (
            <div className="p-6 text-sm text-muted-foreground">
              {memberList.failed ? 'Could not load this collection.' : 'Loading collection…'}
            </div>
          ) : currentView === 'collection-view' && activeCollection ? (
            <CollectionGrid
              name={activeCollection.name}
              modelIds={activeCollection.modelIds}
              models={filteredMembers}
              onBack={() => {
                setCurrentView(collectionReturnView === 'models' ? 'models' : 'collections');
                setActiveCollection(null);
                // Don't carry the collection view's filters back out
                resetFilters();
              }}
              onModelClick={handleModelClick}
              config={appConfig}
              activeCollection={activeCollection}
              isSelectionMode={isSelectionMode}
              selectedModelIds={selectedModelIds}
              onModelSelection={handleModelSelection}
              onToggleSelectionMode={toggleSelectionMode}
              onSelectAll={selectAllModels}
              onDeselectAll={deselectAllModels}
              onBulkEdit={handleBulkEdit}
              onBulkDelete={handleBulkDeleteClick}
              onCollectionChanged={refreshCollections}
            />
          ) : (
            <DemoPage onBack={handleBackToModels} />
          )}
        </div>
      </div>

      {/* Model Details Drawer - Show in models, collection-view, and settings views */}
      {(((currentView === 'models' || currentView === 'collection-view') && !isSelectionMode) || currentView === 'settings') && (
        <ModelDetailsDrawer
          model={selectedModel}
          isOpen={isDrawerOpen}
          onClose={() => setIsDrawerOpen(false)}
          onModelUpdate={handleModelUpdate}
          defaultModelView={appConfig?.settings.defaultModelView || 'images'}
          defaultModelColor={appConfig?.settings?.defaultModelColor}
          defaultMaterialType={appConfig?.settings?.defaultMaterialType}
          categories={sortedCategories}
          currencySymbol={appConfig?.settings?.currencySymbol ?? '$'}
        />
      )}

      {/* Bulk Edit Drawer - Show in models and collection views */}
      {(currentView === 'models' || currentView === 'collection-view') && (
        <BulkEditDrawer
          models={getSelectedModels()}
          isOpen={isBulkEditOpen}
          onClose={() => setIsBulkEditOpen(false)}
          onBulkUpdate={handleBulkUpdateModels}
          onRefresh={handleRefreshModels}
          onBulkSaved={handleBulkSavedModels}
          onModelUpdate={handleModelUpdate}
          onClearSelections={exitSelectionMode}
          categories={sortedCategories}
          modelDirectory={appConfig?.settings?.modelDirectory || './models'}
          currencySymbol={appConfig?.settings?.currencySymbol ?? '$'}
        />
      )}

      {/* Donation Dialog */}
      <DonationDialog
        isOpen={isDonationDialogOpen}
        onClose={() => setIsDonationDialogOpen(false)}
      />

      {/* Release Notes Dialog - shown after initialization while models load */}
      <AlertDialog open={isReleaseNotesOpen} onOpenChange={(open) => { if (!open) closeReleaseNotes(dontShowReleaseNotes); }}>
        <AlertDialogContent className="max-h-[90vh] overflow-y-auto">
          <AlertDialogHeader>
            <AlertDialogTitle>What's new in this version</AlertDialogTitle>
            <AlertDialogDescription>
              Thanks for updating! Here are a few notable changes in the latest release:
            </AlertDialogDescription>

            <div className="mt-2 text-sm">
              <h3 className="text-lg font-semibold mb-2">Before you save anything: pictures are stored differently</h3>
              <p className="mb-4">
                Saving a model now moves its pictures out of <code>munchie.json</code> into a <code>.munchie_media</code> folder
                in your models directory. Earlier versions of the app cannot show pictures moved this way. Back up first,
                and include that folder if you copy your library yourself. Settings → Backup can convert the whole library
                and undo that conversion.
              </p>

              <h3 className="text-lg font-semibold mb-2">v0.18.x — Release updates</h3>
              <ul className="list-disc pl-5 list-outside space-y-1.5">
                <li><strong>Groups inside collections</strong> — Open a collection, select a set of variants, and bundle them into a named group. The group shows as one expandable row, so a collection full of scaled copies of the same model stays readable. Groups can be renamed, and ungrouping keeps every model in the collection.</li>
                <li><strong>Filter by collection</strong> — A new Collection dropdown in the sidebar narrows the library to a single collection's models.</li>
                <li><strong>Collection covers</strong> — Collections without a cover image now show a collage of their members' thumbnails instead of a plain folder icon. A cover you upload yourself still takes priority.</li>
                <li><strong>Add to a collection while uploading</strong> — The upload dialog can drop everything you just uploaded straight into an existing collection, and the Collections page has a New Collection button for starting an empty one.</li>
                <li><strong>Add to Collection from a model</strong> — The model details drawer can now create a new collection as well as add to an existing one.</li>
              </ul>
            </div>

            <div className="space-y-3 my-4 mb-4 mt-4">
              <div className="flex items-center space-x-2">
                <Checkbox 
                  id="dont-show-release-notes"
                  checked={dontShowReleaseNotes}
                  onCheckedChange={(v) => setDontShowReleaseNotes(Boolean(v))}
                />
                <label 
                  htmlFor="dont-show-release-notes" 
                  className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70"
                >
                  Do not show these notes again for this version
                </label>
              </div>
            </div>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <div className="flex-1">
              <a
                href="https://github.com/robsturgill/3d-model-muncher/blob/main/CHANGELOG.md"
                target="_blank"
                rel="noopener noreferrer"
                className="text-sm text-primary hover:underline"
              >
                View full changelog on GitHub
              </a>
            </div>
            <AlertDialogAction onClick={() => { closeReleaseNotes(dontShowReleaseNotes); }}>Close</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Delete Confirmation Dialog */}
      <AlertDialog open={isDeleteDialogOpen} onOpenChange={setIsDeleteDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Models</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete {selectedModelIds.length} model{selectedModelIds.length !== 1 ? 's' : ''}? 
              {selectedModelIds.some(id => !visibleModels.some(model => model.id === id)) && (
                <> Some of them are not on this page.</>
              )}
              <br /><br />
              <strong>This action cannot be undone.</strong>
            </AlertDialogDescription>
            <div className="space-y-3 my-4 mb-4">
              <div className="flex items-center space-x-2">
                <Checkbox 
                  id="include-3mf"
                  checked={includeThreeMfFiles}
                  onCheckedChange={(v) => setIncludeThreeMfFiles(Boolean(v))}
                />
                <label 
                  htmlFor="include-3mf" 
                  className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70"
                >
                  Include .3mf and .stl files (3D model files) when deleting
                </label>
              </div>
            </div>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleBulkDelete}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {includeThreeMfFiles ? 'Delete All Files' : 'Delete Metadata Only'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Upload Dialog */}
      <ModelUploadDialog
        isOpen={isUploadDialogOpen}
        onClose={() => setIsUploadDialogOpen(false)}
        onUploaded={async () => {
          const refreshed = await refreshCollections();
          if (refreshed) {
            toast("Models reloaded successfully", {
              description: "The library now includes your uploaded files"
            });
          } else {
            toast("Failed to reload models", {
              description: "Your files uploaded, but the library could not be refreshed. Try the refresh button."
            });
          }
        }}
      />
      <CollectionEditDrawer
        open={isCreateEmptyCollectionOpen}
        onOpenChange={setIsCreateEmptyCollectionOpen}
        collection={null}
        categories={sortedCategories}
        initialModelIds={[]}
        onSaved={async () => {
          setIsCreateEmptyCollectionOpen(false);
          await refreshCollections();
        }}
      />
    </div>
    </TagsProvider>
  );
}

export default function App() {
  return (
    <ThemeProvider defaultTheme="system">
      <AppContent />
      <Toaster />
    </ThemeProvider>
  );
}

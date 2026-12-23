import { useMemo, useState, useCallback, useRef } from "react";
import { Model } from "../types/model";
import { AppConfig } from "../types/config";
import type { Collection } from "../types/collection";
import { ModelCard } from "./ModelCard";
import { CollectionCard } from "./CollectionCard";
import { CollectionListRow } from "./CollectionListRow";
import { ConfigManager } from "../utils/configManager";
import { ScrollArea } from "./ui/scroll-area";
import { Button } from "./ui/button";
import { Slider } from "./ui/slider";
import { LayoutGrid, List, Sliders, ChevronLeft, ChevronRight } from "lucide-react";
import CollectionEditDrawer from "./CollectionEditDrawer";
import { SortKey, compareBySort } from "../utils/sortUtils";
import { SelectionModeControls } from "./SelectionModeControls";
import { ModelListRow } from "./ModelListRow";

interface ModelGridProps {
  models: Model[];
  collectionModels?: Model[];
  collections?: Collection[];
  onModelClick: (model: Model) => void;
  onOpenCollection?: (collectionId: string) => void;
  onCollectionChanged?: () => void;
  isSelectionMode?: boolean;
  selectedModelIds?: string[];
  onModelSelection?: (modelId: string, opts?: { shiftKey?: boolean; index?: number }) => void;
  onToggleSelectionMode?: () => void;
  onSelectAll?: () => void;
  onDeselectAll?: () => void;
  onBulkEdit?: () => void | Promise<void>;
  onBulkDelete?: () => void | Promise<void>;
  // Optional app-wide config passed from parent (App) so ModelGrid and ModelCard
  // can reflect live setting changes without reloading from storage.
  config?: AppConfig | null;
  // When provided and not 'none', collections will be interleaved with models per sort
  sortBy?: SortKey;
  // Pagination
  currentPage?: number;
  pageSize?: number;
  onPageChange?: (page: number) => void;
  // Set when the server pages the library: `models` is then one page, already
  // filtered and sorted, out of this many matches
  totalCount?: number;
  isLoading?: boolean;
  // Selects every match, on all pages
  onSelectAllMatching?: () => void;
}

type ViewMode = 'grid' | 'list';

const UI_PREFS_KEY = '3d-model-muncher-ui-prefs';

function loadUiPrefs() {
  try {
    const raw = localStorage.getItem(UI_PREFS_KEY);
    if (!raw) return {} as any;
    return JSON.parse(raw);
  } catch (err) {
    console.warn('[ModelGrid] Failed to load UI prefs:', err);
    return {} as any;
  }
}

function saveUiPrefs(prefs: any) {
  try {
    localStorage.setItem(UI_PREFS_KEY, JSON.stringify(prefs));
  } catch (err) {
    console.warn('[ModelGrid] Failed to save UI prefs:', err);
  }
}

export function ModelGrid({ 
  models,
  collectionModels = models,
  collections = [],
  onModelClick, 
  onOpenCollection,
  onCollectionChanged,
  isSelectionMode = false,
  selectedModelIds = [],
  onModelSelection,
  onToggleSelectionMode,
  onSelectAll,
  onDeselectAll,
  onBulkEdit,
  onBulkDelete,
  config: providedConfig,
  sortBy = 'none',
  currentPage = 1,
  pageSize = 50,
  onPageChange,
  totalCount,
  isLoading = false,
  onSelectAllMatching,
}: ModelGridProps) {
  const isServerPaged = totalCount !== undefined;
  const contentRef = useRef<HTMLDivElement>(null);
  // Prefer the provided app config (passed from App) so changes propagate immediately.
  // Fall back to loading from ConfigManager for standalone usage.
  const config = providedConfig ?? ConfigManager.loadConfig();
  const uiPrefs = loadUiPrefs();

  const [viewMode, setViewMode] = useState<ViewMode>(() => {
    if (uiPrefs && (uiPrefs.defaultView === 'grid' || uiPrefs.defaultView === 'list')) {
      return uiPrefs.defaultView;
    }
    // Initialize from config, default to grid if invalid
    return ['grid', 'list'].includes(config.settings.defaultView) ? config.settings.defaultView : 'grid';
  });

  const [gridDensity, setGridDensity] = useState<number[]>(() => {
    if (uiPrefs && typeof uiPrefs.defaultGridDensity === 'number') return [uiPrefs.defaultGridDensity];
    // Initialize from config, ensure it's within valid range
    const density = config.settings.defaultGridDensity;
    return [density >= 1 && density <= 6 ? density : 4];
  });

  // Create Collection drawer state
  const [isCreateCollectionOpen, setIsCreateCollectionOpen] = useState(false);

  // Save settings when they change
  const handleViewModeChange = (newMode: ViewMode) => {
    setViewMode(newMode);
    // Persist view mode in UI-only prefs (do not overwrite global app config)
    const prefs = loadUiPrefs();
    prefs.defaultView = newMode;
    saveUiPrefs(prefs);
  };

  const handleGridDensityChange = (newDensity: number[]) => {
    setGridDensity(newDensity);
    // Persist density in UI-only prefs (do not overwrite global app config)
    const prefs = loadUiPrefs();
    prefs.defaultGridDensity = newDensity[0];
    saveUiPrefs(prefs);
  };

  // Map density slider value to grid classes
  const getGridClasses = (density: number) => {
    const densityMap: Record<number, string> = {
      1: "grid-cols-1",
      2: "grid-cols-1 sm:grid-cols-2",
      3: "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3",
      4: "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4",
      5: "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5",
      6: "grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6"
    };
    return densityMap[density] || densityMap[4];
  };

  const handleModelInteraction = (e: React.MouseEvent, model: Model, index: number) => {
    if (isSelectionMode && onModelSelection) {
      onModelSelection(model.id, { shiftKey: e.shiftKey, index });
    } else {
      onModelClick(model);
    }
  };

  // Ensure bulk delete waits for any async work from parent, then clear selection
  const handleBulkDeleteClick = async () => {
    if (!onBulkDelete) return;
  const res = onBulkDelete();
    // If parent returns a Promise (meaning it performed async deletion), wait and then clear selection
    if (res && typeof (res as any).then === "function") {
      try {
        await res;
      } finally {
        onDeselectAll?.();
        onToggleSelectionMode?.();
      }
    }
    // If parent did not return a Promise (e.g. it just opened a confirmation dialog), don't clear selection here.
  };

  const handleCheckboxClick = (e: React.MouseEvent<HTMLButtonElement>, modelId: string, index: number) => {
    e.stopPropagation();
    if (onModelSelection) {
      onModelSelection(modelId, { index, shiftKey: e.shiftKey });
    }
  };

  // Build a map from model id to its index in the provided models array to preserve selection behavior
  const modelIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    models.forEach((m, i) => map.set(m.id, i));
    return map;
  }, [models]);

  // When sorting is active, create a unified, interleaved list of items (collections + models)
  const unifiedItems: ({ kind: 'collection'; data: Collection } | { kind: 'model'; data: Model })[] | null = useMemo(() => {
    if (!sortBy || sortBy === 'none') return null;
    type Item = { kind: 'collection'; data: Collection } | { kind: 'model'; data: Model };
    const items: Item[] = [
      ...collections.filter(Boolean).map(c => ({ kind: 'collection', data: c } as Item)),
      ...models.map(m => ({ kind: 'model', data: m } as Item)),
    ];
    items.sort((a, b) => compareBySort(a.data, b.data, sortBy));
    return items;
  }, [collections, models, sortBy]);

  // --- Pagination ---
  const totalModels = totalCount ?? models.length;
  const totalPages = pageSize > 0 ? Math.ceil(totalModels / pageSize) : 1;
  const safePage = Math.max(1, Math.min(currentPage, totalPages || 1));

  // Paginate models: slice to current page
  const paginatedModels = useMemo(() => {
    if (isServerPaged || pageSize <= 0 || totalModels === 0) return models;
    const start = (safePage - 1) * pageSize;
    return models.slice(start, start + pageSize);
  }, [models, safePage, pageSize, totalModels, isServerPaged]);

  // Also paginate unifiedItems if sorting is active
  const paginatedUnifiedItems = useMemo(() => {
    if (isServerPaged || !unifiedItems || pageSize <= 0) return unifiedItems;
    const start = (safePage - 1) * pageSize;
    return unifiedItems.slice(start, start + pageSize);
  }, [unifiedItems, safePage, pageSize, isServerPaged]);

  const handlePageChange = useCallback((page: number) => {
    onPageChange?.(page);
    // Scroll to top of the grid
    // This grid's own viewport: the sidebar has a scroll area too
    const scrollArea = contentRef.current?.closest('[data-radix-scroll-area-viewport]');
    if (scrollArea) scrollArea.scrollTop = 0;
  }, [onPageChange]);

  return (
    <div className="h-full flex flex-col">
      {/* Enhanced header with view controls */}
      <div className="p-4 lg:p-6 border-b bg-card shadow-sm shrink-0">
          <div className="flex items-center justify-between gap-4 flex-wrap">
          <div className="flex items-center gap-4 flex-wrap">
            <p className="text-muted-foreground text-sm font-medium">
              {totalModels > 0
                ? totalPages > 1
                  ? `${totalModels} model${totalModels !== 1 ? 's' : ''} \u00B7 page ${safePage} of ${totalPages}`
                  : `${totalModels} model${totalModels !== 1 ? 's' : ''} found`
                : collections.length > 0
                ? `${collections.length} collection${collections.length !== 1 ? 's' : ''}`
                : 'No items found'}
            </p>
            
            {/* View Mode Toggle - Hide in selection mode for cleaner UI */}
            {!isSelectionMode && (
              <div className="flex items-center gap-1 bg-muted rounded-lg p-1">
                <Button
                  variant={viewMode === 'grid' ? 'default' : 'ghost'}
                  size="sm"
                  onClick={() => handleViewModeChange('grid')}
                  className="h-8 px-3 transition-all"
                >
                  <LayoutGrid className="h-4 w-4 mr-2" />
                  Grid
                </Button>
                <Button
                  variant={viewMode === 'list' ? 'default' : 'ghost'}
                  size="sm"
                  onClick={() => handleViewModeChange('list')}
                  className="h-8 px-3 transition-all"
                >
                  <List className="h-4 w-4 mr-2" />
                  List
                </Button>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            <SelectionModeControls
              isSelectionMode={isSelectionMode}
              selectedCount={selectedModelIds.length}
              onEnterSelectionMode={onToggleSelectionMode}
              onExitSelectionMode={onToggleSelectionMode}
              onBulkEdit={onBulkEdit}
              onCreateCollection={() => setIsCreateCollectionOpen(true)}
              onBulkDelete={onBulkDelete ? handleBulkDeleteClick : undefined}
              onSelectAll={onSelectAll}
              onDeselectAll={onDeselectAll}
            />
            {/* Grid Density Control - Only show in grid mode and not in selection mode */}
            {viewMode === 'grid' && !isSelectionMode && (
              <div className="flex items-center gap-3 min-w-0 hidden md:flex">
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Sliders className="h-4 w-4" />
                  <span className="hidden sm:inline">Density</span>
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-xs text-muted-foreground w-3">1</span>
                  <Slider
                    value={gridDensity}
                    onValueChange={handleGridDensityChange}
                    min={1}
                    max={6}
                    step={1}
                    className="w-20 sm:w-28"
                  />
                  <span className="text-xs text-muted-foreground w-3">6</span>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
      
      {/* Scrollable content */}
      <ScrollArea className="flex-1 min-h-0">
        <div ref={contentRef} className="p-4 lg:p-6 pb-8 lg:pb-12">
          {isSelectionMode && onSelectAllMatching && totalPages > 1 && (
            <div className="flex flex-wrap items-center gap-2 mb-4 text-sm text-muted-foreground">
              <span>Selection is kept across pages.</span>
              <Button variant="outline" size="sm" onClick={onSelectAllMatching}>
                Select all {totalModels} matching models
              </Button>
            </div>
          )}
          {isLoading && models.length === 0 ? (
            <div className="py-16 text-center text-muted-foreground text-sm">Loading models…</div>
          ) : (models.length === 0 && collections.length === 0) ? (
            <div className="flex flex-col items-center justify-center py-16 text-center">
              <h2 className="font-semibold text-lg">No items found</h2>
              <p className="text-muted-foreground text-sm">Try adjusting your search or filters</p>
              <img
                src="/images/munchie-front.png"
                alt="No items found"
                width="418"
              />
            </div>
          ) : viewMode === 'grid' ? (
            <div className={`grid ${getGridClasses(gridDensity[0])} gap-4 lg:gap-6`}>
              {paginatedUnifiedItems ? (
                paginatedUnifiedItems.map((it, idx) => {
                  if (it.kind === 'collection') {
                    const c = it.data;
                    return (
                      <CollectionCard
                        key={`col-${c.id}`}
                        collection={c}
                        categories={config.categories || []}
                        models={collectionModels}
                        onOpen={(id) => onOpenCollection?.(id)}
                        onChanged={() => onCollectionChanged?.()}
                        onDeleted={() => onCollectionChanged?.()}
                      />
                    );
                  }
                  const model = it.data;
                  const index = modelIndexMap.get(model.id) ?? idx;
                  return (
                    <ModelCard
                      key={model.id}
                      model={model}
                      onClick={(e) => handleModelInteraction(e, model, index)}
                      isSelectionMode={isSelectionMode}
                      isSelected={selectedModelIds.includes(model.id)}
                      onSelectionChange={(id, shiftKey) => onModelSelection?.(id, { index, shiftKey })}
                      config={config}
                    />
                  );
                })
              ) : (
                <>
                  {collections.filter(Boolean).map((c) => (
                    <CollectionCard
                      key={`col-${c.id}`}
                      collection={c}
                      categories={config.categories || []}
                      models={collectionModels}
                      onOpen={(id) => onOpenCollection?.(id)}
                      onChanged={() => onCollectionChanged?.()}
                      onDeleted={() => onCollectionChanged?.()}
                    />
                  ))}
                  {paginatedModels.map((model, idx) => {
                    const index = modelIndexMap.get(model.id) ?? idx;
                    return (
                      <ModelCard
                        key={model.id}
                        model={model}
                        onClick={(e) => handleModelInteraction(e, model, index)}
                        isSelectionMode={isSelectionMode}
                        isSelected={selectedModelIds.includes(model.id)}
                        onSelectionChange={(id, shiftKey) => onModelSelection?.(id, { index, shiftKey })}
                        config={config}
                      />
                    );
                  })}
                </>
              )}
            </div>
          ) : (
            /* List View */
            <div className="space-y-3">
              {paginatedUnifiedItems ? (
                paginatedUnifiedItems.map((it, idx) => {
                  if (it.kind === 'collection') {
                    const c = it.data;
                    return (
                      <CollectionListRow
                        key={`col-row-${c.id}`}
                        collection={c}
                        categories={config.categories || []}
                        models={collectionModels}
                        onOpen={(id) => onOpenCollection?.(id)}
                        onChanged={() => onCollectionChanged?.()}
                        onDeleted={() => onCollectionChanged?.()}
                      />
                    );
                  }
                  const model = it.data;
                  const index = modelIndexMap.get(model.id) ?? idx;
                  return (
                    <ModelListRow
                      key={model.id}
                      model={model}
                      isSelectionMode={isSelectionMode}
                      isSelected={selectedModelIds.includes(model.id)}
                      onClick={(e) => handleModelInteraction(e, model, index)}
                      onCheckboxClick={(e) => handleCheckboxClick(e, model.id, index)}
                      config={providedConfig}
                    />
                  );
                })
              ) : (
                <>
                  {collections.filter(Boolean).map((c) => (
                    <CollectionListRow
                      key={`col-row-${c.id}`}
                      collection={c}
                      categories={config.categories || []}
                      models={collectionModels}
                      onOpen={(id) => onOpenCollection?.(id)}
                      onChanged={() => onCollectionChanged?.()}
                      onDeleted={() => onCollectionChanged?.()}
                    />
                  ))}
                  {paginatedModels.map((model, idx) => {
                    const index = modelIndexMap.get(model.id) ?? idx;
                    return (
                      <ModelListRow
                        key={model.id}
                        model={model}
                        isSelectionMode={isSelectionMode}
                        isSelected={selectedModelIds.includes(model.id)}
                        onClick={(e) => handleModelInteraction(e, model, index)}
                        onCheckboxClick={(e) => handleCheckboxClick(e, model.id, index)}
                        config={providedConfig}
                      />
                    );
                  })}
                </>
              )}
            </div>
          )}
          {/* Pagination Controls */}
          {totalPages > 1 && (
            <div className="flex items-center justify-center gap-2 py-4 border-t bg-card/50">
              <Button
                variant="outline"
                size="sm"
                onClick={() => handlePageChange(safePage - 1)}
                disabled={safePage <= 1}
                className="gap-1"
              >
                <ChevronLeft className="h-4 w-4" />
                Previous
              </Button>
              <div className="flex items-center gap-1">
                {/* Show page numbers with ellipsis for large page counts */}
                {Array.from({ length: Math.min(totalPages, 7) }, (_, i) => {
                  let pageNum: number;
                  if (totalPages <= 7) {
                    pageNum = i + 1;
                  } else if (safePage <= 4) {
                    pageNum = i < 5 ? i + 1 : i === 5 ? -1 : totalPages;
                  } else if (safePage >= totalPages - 3) {
                    pageNum = i === 0 ? 1 : i === 1 ? -1 : totalPages - (6 - i);
                  } else {
                    pageNum = i === 0 ? 1 : i === 1 ? -1 : i <= 4 ? safePage + (i - 3) : i === 5 ? -1 : totalPages;
                  }
                  if (pageNum === -1) {
                    return <span key={`ellipsis-${i}`} className="px-2 text-muted-foreground">...</span>;
                  }
                  return (
                    <Button
                      key={pageNum}
                      variant={pageNum === safePage ? 'default' : 'outline'}
                      size="sm"
                      className="w-9 h-9 p-0"
                      onClick={() => handlePageChange(pageNum)}
                    >
                      {pageNum}
                    </Button>
                  );
                })}
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => handlePageChange(safePage + 1)}
                disabled={safePage >= totalPages}
                className="gap-1"
              >
                Next
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
          )}
        </div>
      </ScrollArea>
      {/* Create Collection Drawer (uses CollectionEditDrawer) */}
      <CollectionEditDrawer
        open={isCreateCollectionOpen}
        onOpenChange={(open) => {
          if (!open) setIsCreateCollectionOpen(false);
          else setIsCreateCollectionOpen(true);
        }}
        collection={null}
        categories={config.categories || []}
        initialModelIds={selectedModelIds}
        onSaved={() => {
          setIsCreateCollectionOpen(false);
          // Leave selection mode to reduce confusion after collection creation
          onToggleSelectionMode?.();
          // Notify parent to refresh collections if provided
          onCollectionChanged?.();
        }}
      />
    </div>
  );
}

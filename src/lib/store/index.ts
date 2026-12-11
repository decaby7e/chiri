import {
  DEFAULT_ACCOUNT_SORT_CONFIG,
  DEFAULT_CALENDAR_SORT_CONFIG,
  DEFAULT_SORT_CONFIG,
  DEFAULT_TAG_SORT_CONFIG,
  DEFAULT_TASK_GROUP_CONFIG,
} from '$constants';
import { settingsStore } from '$context/settingsContext';
import { db } from '$lib/database';
import { loggers } from '$lib/logger';
import type { DataChangeListener, DataStore, UIState } from '$types/store/state';

const log = loggers.dataStore;

export const defaultUIState: UIState = {
  activeView: 'tasks',
  activeAccountId: null,
  activeCalendarId: null,
  activeTagId: null,
  activeFilterId: null,
  selectedTaskId: null,
  searchQuery: '',
  sortConfig: DEFAULT_SORT_CONFIG,
  taskGroupConfig: DEFAULT_TASK_GROUP_CONFIG,
  accountSortConfig: DEFAULT_ACCOUNT_SORT_CONFIG,
  calendarSortConfig: DEFAULT_CALENDAR_SORT_CONFIG,
  tagSortConfig: DEFAULT_TAG_SORT_CONFIG,
  showCompletedTasks: true,
  moveCompletedTasksToBottom: false,
  showUnstartedTasks: true,
  isEditorOpen: false,
};

export const defaultDataStore: DataStore = {
  tasks: [],
  tags: [],
  filters: [],
  accounts: [],
  pendingDeletions: [],
  ui: defaultUIState,
};

class Store {
  private cache: DataStore | null = null;
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private listeners: Set<DataChangeListener> = new Set();
  private batchDepth = 0;
  private notifyPending = false;
  private unsubscribeDatabase: (() => void) | null = null;

  subscribe(listener: DataChangeListener) {
    this.listeners.add(listener);
    // SQLite completions must use the same batching gate as cache writes.
    // A direct subscription per listener both bypassed batching and leaked
    // invalidation callbacks whenever a component unmounted.
    if (!this.unsubscribeDatabase) {
      this.unsubscribeDatabase = db.subscribe(() => this.notify());
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.unsubscribeDatabase?.();
        this.unsubscribeDatabase = null;
      }
    };
  }

  notify() {
    if (this.batchDepth > 0) {
      this.notifyPending = true;
      return;
    }
    for (const listener of this.listeners) listener();
  }

  // batch bulk mutations (e.g. sync reconcile loops) so listeners are only
  // notified once instead of once per write. saves the main thread from
  // re-rendering / refetching the whole task list on every single task write
  beginBatch() {
    this.batchDepth += 1;
  }

  endBatch() {
    if (this.batchDepth > 0) {
      this.batchDepth -= 1;
    }
    if (this.batchDepth === 0 && this.notifyPending) {
      this.notifyPending = false;
      this.notify();
    }
  }

  async initialize() {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      await db.init();
      const { autoEmptyRecentlyDeleted, recentlyDeletedRetentionDays } = settingsStore.getState();
      if (autoEmptyRecentlyDeleted) {
        const expiredDeletedCount = await db.deleteExpiredRecentlyDeletedTasks(
          undefined,
          recentlyDeletedRetentionDays,
        );
        if (expiredDeletedCount > 0) {
          log.info(`Cleaned up ${expiredDeletedCount} expired recently deleted tasks`);
        }
      }
      await this.refreshCache();
      this.initialized = true;
      log.info('Data store initialized with SQLite');
    })();

    return this.initPromise;
  }

  async refreshCache() {
    try {
      this.cache = await db.getSnapshot();
    } catch (error) {
      log.error('Failed to refresh cache:', error);
    }
  }

  load(): DataStore {
    if (!this.cache) {
      log.warn('Data store not initialized, returning defaults');
      return { ...defaultDataStore };
    }
    return this.cache;
  }

  save(data: DataStore) {
    this.cache = data;
    this.notify();
  }

  getIsInitialized() {
    return this.initialized;
  }
}

export const dataStore = new Store();

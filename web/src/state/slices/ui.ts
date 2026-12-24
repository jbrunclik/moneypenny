import type { ArtifactRef, FileUpload, Model, ThinkingState, UploadConfig } from '../../types/api';
import type { AppSlice } from '../store';
import type { IconHtml } from '../../utils/icons';
import {
  UPLOAD_DEFAULT_MAX_FILE_SIZE_BYTES,
  UPLOAD_DEFAULT_MAX_FILES,
  UPLOAD_DEFAULT_MAX_VIDEO_FILE_SIZE_BYTES,
} from '../../config';

/**
 * Notification for toast messages
 */
export interface Notification {
  id: string;
  type: 'success' | 'error' | 'warning' | 'info';
  message: string;
  action?: { label: string; onClick: () => void };
  duration?: number; // 0 for persistent
  /** Stays nearest the composer, outside the visible cap, and is announced
   *  politely (the update notice) */
  pinned?: boolean;
  /** Replaces the type's icon */
  icon?: IconHtml;
  /** Runs when the user closes it with × (not on its action) */
  onDismiss?: () => void;
  dismissLabel?: string;
}

/**
 * Active request state for a conversation
 * Used to restore UI when switching back to a conversation with an active request
 */
interface ActiveRequestState {
  conversationId: string;
  type: 'stream' | 'batch';
  // Streaming-specific state
  content?: string;
  thinkingState?: ThinkingState;
  /** Stop was sent to the server; the turn ends at its next checkpoint */
  stopping?: boolean;
  /** A batch turn Stop can name (a stream always can) */
  stoppable?: boolean;
  /** Artifacts the turn made so far (restored after a conversation switch) */
  artifacts?: ArtifactRef[];
  /** The reply's message id (user_message_saved), once the server has the turn */
  assistantMessageId?: string;
}

export type ActiveView = 'chat' | 'planner' | 'agents' | 'storage' | 'sports' | 'language' | 'project';

/** UI state that belongs to the signed-in user's session (wiped on logout). */
export interface UiSessionData {
  pendingModel: string | null; // Model selected when no conversation exists
  isLoading: boolean;
  forceTools: string[];
  anonymousModeByConversation: Map<string, boolean>; // Anonymous mode per conversation
  pendingAnonymousMode: boolean; // Anonymous mode when no conversation exists
  streamingConversationId: string | null; // Which conversation is currently streaming
  activeRequests: Map<string, ActiveRequestState>; // Active requests by conversation ID
  uploadProgress: number | null; // Upload progress 0-100, null when not uploading
  pendingFiles: FileUpload[];
  // Notifications (toast messages)
  notifications: Notification[];
}

export interface UiSlice extends UiSessionData {
  // Models
  models: Model[];
  defaultModel: string;

  // UI State
  /** The Library is open (the other views' flags live in their own slices) */
  isStorageView: boolean;
  isSidebarOpen: boolean;
  streamingEnabled: boolean;

  // File upload
  uploadConfig: UploadConfig;

  // Version tracking
  appVersion: string | null;
  newVersionAvailable: boolean;
  versionBannerDismissed: boolean;

  // Navigation state
  // navigationToken is incremented on each navigation to detect stale async operations
  // When an async operation completes, it compares its starting token to the current one
  // If they differ, the user navigated away and the operation should be cancelled
  navigationToken: number;

  // Actions - Models
  setModels: (models: Model[], defaultModel: string) => void;
  setPendingModel: (model: string | null) => void;

  // Actions - UI
  setLoading: (loading: boolean) => void;
  toggleSidebar: () => void;
  closeSidebar: () => void;
  setStreamingEnabled: (enabled: boolean) => void;
  setStreamingConversation: (convId: string | null) => void;
  toggleForceTool: (tool: string) => void;
  clearForceTools: () => void;
  setAnonymousMode: (convId: string, enabled: boolean) => void;
  getAnonymousMode: (convId: string) => boolean;
  setPendingAnonymousMode: (enabled: boolean) => void;
  setActiveRequest: (convId: string, state: ActiveRequestState) => void;
  updateActiveRequestContent: (convId: string, content: string, thinkingState?: ThinkingState) => void;
  /** Record a version the running turn made (one per artifact, the latest) */
  addActiveRequestArtifact: (convId: string, ref: ArtifactRef) => void;
  setActiveRequestAssistantId: (convId: string, assistantMessageId: string) => void;
  removeActiveRequest: (convId: string) => void;
  getActiveRequest: (convId: string) => ActiveRequestState | undefined;
  setUploadProgress: (progress: number | null) => void;

  // Actions - Files
  addPendingFile: (file: FileUpload) => void;
  removePendingFile: (index: number) => void;
  clearPendingFiles: () => void;
  setUploadConfig: (config: UploadConfig) => void;

  // Actions - Version
  setAppVersion: (version: string | null) => void;
  setNewVersionAvailable: (available: boolean) => void;
  dismissVersionBanner: () => void;

  // Actions - Notifications
  addNotification: (notification: Notification) => void;
  dismissNotification: (id: string) => void;
  clearNotifications: () => void;

  // Actions - Navigation
  // Increment navigation token when starting a new navigation.
  // Returns the new token which should be stored and checked after async operations.
  // See docs/features/agents.md for details on the navigation race condition pattern.
  startNavigation: () => number;
  // Check if a navigation token is still valid (matches current token).
  // Returns true if the navigation should proceed, false if cancelled.
  isNavigationValid: (token: number) => boolean;

  // Actions - View switching
  // Atomically sets the active view, clearing all other view flags.
  // Prefer this over individual setIsXXXView calls to avoid forgetting to clear flags.
  setActiveView: (view: ActiveView) => void;
}

const DEFAULT_UPLOAD_CONFIG: UploadConfig = {
  maxFileSize: UPLOAD_DEFAULT_MAX_FILE_SIZE_BYTES,
  maxVideoFileSize: UPLOAD_DEFAULT_MAX_VIDEO_FILE_SIZE_BYTES,
  maxFilesPerMessage: UPLOAD_DEFAULT_MAX_FILES,
  allowedFileTypes: [
    'image/png',
    'image/jpeg',
    'image/gif',
    'image/webp',
    'image/heic',
    'image/heif',
    'application/pdf',
    'text/plain',
    'text/markdown',
    'application/json',
    'text/csv',
    'video/mp4',
    'video/quicktime',
    'video/webm',
    'audio/mpeg',
    'audio/mp4',
    'audio/x-m4a',
    'audio/wav',
    'audio/x-wav',
    'audio/ogg',
    'audio/flac',
    'audio/aac',
    'audio/webm',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  ],
};

/**
 * Initial per-session UI state; also what logout resets to. Server config
 * (models, uploadConfig), app version state and UI preferences stay.
 */
export function initialUiSessionData(): UiSessionData {
  return {
    pendingModel: null,
    isLoading: false,
    forceTools: [],
    anonymousModeByConversation: new Map(),
    pendingAnonymousMode: false,
    streamingConversationId: null,
    activeRequests: new Map(),
    uploadProgress: null,
    pendingFiles: [],
    notifications: [],
  };
}

type UiSet = Parameters<AppSlice<UiSlice>>[0];
type UiGet = Parameters<AppSlice<UiSlice>>[1];

function conversationFlagActions(set: UiSet, get: UiGet) {
  return {
    setAnonymousMode: (convId: string, enabled: boolean) =>
      set((s) => {
        if (s.anonymousModeByConversation.has(convId) === enabled) return s;
        const newMap = new Map(s.anonymousModeByConversation);
        if (enabled) {
          newMap.set(convId, true);
        } else {
          newMap.delete(convId);
        }
        return { anonymousModeByConversation: newMap };
      }),
    getAnonymousMode: (convId: string) => get().anonymousModeByConversation.get(convId) ?? false,
    setPendingAnonymousMode: (enabled: boolean) => set({ pendingAnonymousMode: enabled }),
    setActiveRequest: (convId: string, state: ActiveRequestState) =>
      set((s) => {
        const newMap = new Map(s.activeRequests);
        newMap.set(convId, state);
        return { activeRequests: newMap };
      }),
    updateActiveRequestContent: (convId: string, content: string, thinkingState?: ThinkingState) =>
      set((s) => {
        const existing = s.activeRequests.get(convId);
        if (!existing) return s;
        const newMap = new Map(s.activeRequests);
        newMap.set(convId, { ...existing, content, ...(thinkingState && { thinkingState }) });
        return { activeRequests: newMap };
      }),
    addActiveRequestArtifact: (convId: string, ref: ArtifactRef) =>
      set((s) => {
        const existing = s.activeRequests.get(convId);
        if (!existing) return s;
        const others = (existing.artifacts ?? []).filter((a) => a.id !== ref.id);
        const index = (existing.artifacts ?? []).findIndex((a) => a.id === ref.id);
        const artifacts = [...others];
        artifacts.splice(index === -1 ? artifacts.length : index, 0, ref);
        const newMap = new Map(s.activeRequests);
        newMap.set(convId, { ...existing, artifacts });
        return { activeRequests: newMap };
      }),
    setActiveRequestAssistantId: (convId: string, assistantMessageId: string) =>
      set((s) => {
        const existing = s.activeRequests.get(convId);
        if (!existing) return s;
        const newMap = new Map(s.activeRequests);
        newMap.set(convId, { ...existing, assistantMessageId });
        return { activeRequests: newMap };
      }),
    removeActiveRequest: (convId: string) =>
      set((s) => {
        const newMap = new Map(s.activeRequests);
        newMap.delete(convId);
        return { activeRequests: newMap };
      }),
    getActiveRequest: (convId: string) => get().activeRequests.get(convId),
  };
}

export const createUiSlice: AppSlice<UiSlice> = (set, get) => ({
  ...initialUiSessionData(),
  models: [],
  defaultModel: 'fast',
  isStorageView: false,
  isSidebarOpen: false,
  streamingEnabled: true,
  uploadConfig: DEFAULT_UPLOAD_CONFIG,
  appVersion: null,
  newVersionAvailable: false,
  versionBannerDismissed: false,
  // Navigation state - token for detecting stale async operations
  navigationToken: 0,

  // Model actions
  setModels: (models, defaultModel) => set({ models, defaultModel }),
  setPendingModel: (pendingModel) => set({ pendingModel }),

  // UI actions
  setLoading: (isLoading) => set({ isLoading }),
  toggleSidebar: () => set((state) => ({ isSidebarOpen: !state.isSidebarOpen })),
  closeSidebar: () => set({ isSidebarOpen: false }),
  setStreamingEnabled: (streamingEnabled) => set({ streamingEnabled }),
  setStreamingConversation: (streamingConversationId) => set({ streamingConversationId }),
  toggleForceTool: (tool) =>
    set((state) => ({
      forceTools: state.forceTools.includes(tool)
        ? state.forceTools.filter((t) => t !== tool)
        : [...state.forceTools, tool],
    })),
  clearForceTools: () => set({ forceTools: [] }),
  ...conversationFlagActions(set, get),
  setUploadProgress: (uploadProgress) => set({ uploadProgress }),

  // File actions
  addPendingFile: (file) => set((state) => ({ pendingFiles: [...state.pendingFiles, file] })),
  removePendingFile: (index) =>
    set((state) => ({ pendingFiles: state.pendingFiles.filter((_, i) => i !== index) })),
  clearPendingFiles: () => set({ pendingFiles: [] }),
  setUploadConfig: (uploadConfig) => set({ uploadConfig }),

  // Version actions
  setAppVersion: (appVersion) => set({ appVersion }),
  setNewVersionAvailable: (newVersionAvailable) => set({ newVersionAvailable }),
  dismissVersionBanner: () => set({ versionBannerDismissed: true }),

  // Notification actions
  addNotification: (notification) =>
    set((state) => ({ notifications: [...state.notifications, notification] })),
  dismissNotification: (id) =>
    set((state) => ({ notifications: state.notifications.filter((n) => n.id !== id) })),
  clearNotifications: () => set({ notifications: [] }),

  // Navigation actions - for race condition prevention
  // See docs/features/agents.md section "Routing Race Condition Prevention"
  startNavigation: () => {
    const newToken = get().navigationToken + 1;
    set({ navigationToken: newToken });
    return newToken;
  },
  isNavigationValid: (token) => get().navigationToken === token,

  // View switching
  setActiveView: (view) =>
    set({
      isPlannerView: view === 'planner',
      isAgentsView: view === 'agents',
      isStorageView: view === 'storage',
      isSportsView: view === 'sports',
      isLanguageView: view === 'language',
      isProjectView: view === 'project',
    }),
});

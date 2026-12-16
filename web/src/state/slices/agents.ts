import type { JobsOverviewResponse } from '../../types/api';
import type { AppSlice } from '../store';

export interface AgentsData {
  commandCenterData: JobsOverviewResponse | null;
  isAgentsView: boolean;
}

export interface AgentsSlice extends AgentsData {
  setCommandCenterData: (data: JobsOverviewResponse | null) => void;
  clearAgentsState: () => void;
}

/** Initial agents state; also what logout and clearAgentsState reset to. */
export function initialAgentsData(): AgentsData {
  return {
    commandCenterData: null,
    isAgentsView: false,
  };
}

export const createAgentsSlice: AppSlice<AgentsSlice> = (set) => ({
  ...initialAgentsData(),

  setCommandCenterData: (commandCenterData) => set({ commandCenterData }),
  clearAgentsState: () => set(initialAgentsData()),
});

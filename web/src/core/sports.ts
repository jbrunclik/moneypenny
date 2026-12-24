/**
 * Sports: training programs, each with its own coach chat (core/programs.ts).
 */
import { sports } from '../api/programs';
import { setSportsActive } from '../components/SidebarNav';
import { setSportsHash } from '../router/deeplink';
import { useStore } from '../state/store';
import { createProgramArea } from './programs';

const area = createProgramArea({
  namespace: 'sports',
  title: 'Sports',
  api: sports,
  setHash: setSportsHash,
  setActive: setSportsActive,
  cached: () => {
    const { sportsPrograms: programs, sportsProgramsLastFetch: fetchedAt } = useStore.getState();
    return { programs, fetchedAt };
  },
  setPrograms: (programs) => useStore.getState().setSportsPrograms(programs),
  setCurrentProgram: (id) => useStore.getState().setSportsCurrentProgram(id),
  invalidate: () => useStore.getState().invalidateSportsCache(),
});

export const navigateToSports = area.openList;
export const navigateToSportsProgram = area.openProgram;
export const leaveSportsView = area.leave;

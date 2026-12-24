/**
 * Language: language programs, each with its own tutor chat (core/programs.ts).
 */
import { language } from '../api/programs';
import { setLanguageActive } from '../components/SidebarNav';
import { setLanguageHash } from '../router/deeplink';
import { useStore } from '../state/store';
import { createProgramArea } from './programs';

const area = createProgramArea({
  namespace: 'language',
  title: 'Language',
  api: language,
  setHash: setLanguageHash,
  setActive: setLanguageActive,
  cached: () => {
    const { languagePrograms: programs, languageProgramsLastFetch: fetchedAt } = useStore.getState();
    return { programs, fetchedAt };
  },
  setPrograms: (programs) => useStore.getState().setLanguagePrograms(programs),
  setCurrentProgram: (id) => useStore.getState().setLanguageCurrentProgram(id),
  invalidate: () => useStore.getState().invalidateLanguageCache(),
});

export const navigateToLanguage = area.openList;
export const navigateToLanguageProgram = area.openProgram;
export const leaveLanguageView = area.leave;

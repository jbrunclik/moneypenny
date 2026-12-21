/**
 * Navigation wiring: the feature views open conversations and send, so
 * conversation selection and switching sit below them and cannot import
 * them back (F1). They get the views' functions here instead, before
 * anything can navigate.
 */
import { handleAgentEditById, handleStandingRun, leaveAgentsView, navigateToAgents, openSettings } from '../agents';
import { setScreenReopener, setViewLeavers } from '../conversation';
import { setAgentHeaderActions } from '../conversation-switch';
import { leaveProjectView } from '../projects';
import { leaveLanguageView, navigateToLanguageProgram } from '../language';
import { navigateToPlanner } from '../planner';
import { leaveSportsView, navigateToSportsProgram } from '../sports';
import { useStore } from '../../state/store';

/**
 * Hand the views' navigation functions to the modules below them.
 */
export function initNavigation(): void {
  // The agents view leaves the main area to the conversation being opened
  setViewLeavers({
    agents: () => leaveAgentsView(false),
    sports: leaveSportsView,
    language: leaveLanguageView,
    project: () => leaveProjectView(false),
  });
  // A reload of the open chat re-opens its program's or the planner's page
  setScreenReopener(() => {
    const live = useStore.getState();
    if (live.isSportsView && live.sportsCurrentProgram) {
      void navigateToSportsProgram(live.sportsCurrentProgram);
    } else if (live.isLanguageView && live.languageCurrentProgram) {
      void navigateToLanguageProgram(live.languageCurrentProgram);
    } else if (live.isPlannerView) {
      void navigateToPlanner();
    } else {
      return false;
    }
    return true;
  });
  setAgentHeaderActions({
    openAgents: () => navigateToAgents(),
    editAgent: handleAgentEditById,
    runAgent: handleStandingRun,
    openSettings,
  });
}

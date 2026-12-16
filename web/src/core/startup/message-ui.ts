/**
 * The interactive parts of rendered messages and the popups they open:
 * lightbox, sources, claims, artifact sends, research offers and progress, action rows,
 * image-generation details, costs and compaction, and the quizzes in markdown.
 */
import { initClaimCard } from '../../components/ClaimCard';
import { initClaimsSheet } from '../../components/ClaimsSheet';
import { initCompactionIndicator } from '../../components/CompactionIndicator';
import { initFactsIndicator } from '../../components/FactsIndicator';
import { initScheduleIndicator } from '../../components/ScheduleIndicator';
import { costHistoryPopup } from '../../components/CostHistoryPopup';
import { initImageGenPopup } from '../../components/ImageGenPopup';
import { initLightbox } from '../../components/Lightbox';
import { initMessageCostPopup } from '../../components/MessageCostPopup';
import { renderQuizBlock, setQuizSender } from '../../components/QuizBlock';
import { initSourcesPopup } from '../../components/SourcesPopup';
import { initActionRows } from '../../components/messages/action-row';
import { initAnswerFeedback } from '../../components/messages/feedback';
import { initResearchOffers } from '../../components/messages/research-offer';
import { initProposalCards } from '../../components/messages/proposal-card';
import { proposals } from '../../api/proposals';
import { initWelcome } from '../../components/WelcomeMessage';
import { initResearchProgress } from '../../components/messages/research-progress';
import { setArtifactSender } from '../../components/messages/artifact-host';
import { setQuizRenderer } from '../../utils/markdown';
import { startDeepResearch } from '../deep-research';
import { sendAppMessage, sendUiMessage } from '../messaging';
import { reloadQuickActions } from '../quick-actions';

/**
 * Wire up message popups and widgets.
 */
export function initMessageUi(): void {
  // Before any message renders: quiz blocks in markdown become quizzes
  setQuizRenderer(renderQuizBlock);
  initWelcome();
  initLightbox();
  initAnswerFeedback();
  initSourcesPopup();
  initClaimCard({ send: sendAppMessage });
  initClaimsSheet();
  setArtifactSender(sendAppMessage);
  setQuizSender(sendAppMessage);
  initResearchOffers({ start: startDeepResearch });
  // A question's pick is the user's reply: sent as their own message
  initProposalCards({
    approve: async (id, choice) => {
      const card = await proposals.approve(id, choice);
      // A coach's setup change applied: the chips show the new quick actions
      if (card.kind === 'program_setup') void reloadQuickActions();
      return card;
    },
    decline: proposals.decline,
    reply: (text) => sendUiMessage(text),
  });
  initResearchProgress();
  initActionRows();
  initImageGenPopup();
  initMessageCostPopup();
  costHistoryPopup.init();
  initCompactionIndicator();
  initFactsIndicator();
  initScheduleIndicator();
}

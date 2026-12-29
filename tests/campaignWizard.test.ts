import {
  EMPTY_CAMPAIGN_WIZARD_DRAFT,
  useCampaignWizardStore,
} from '@/store/campaignWizardStore';

describe('campaign wizard draft store', () => {
  beforeEach(() => {
    useCampaignWizardStore.getState().clearDraft();
    useCampaignWizardStore.getState().markPendingConfirm(false);
  });

  it('keeps all wizard fields and the current step across navigation', () => {
    const store = useCampaignWizardStore.getState();
    store.updateDraft({
      projectId: 'project-1',
      title: 'AquaLoop round',
      model: 'reward',
      goal: 25000,
      days: 60,
      address: 'did:key:z6Mkaddress',
      story:
        'A closed-loop water recycling unit for apartment buildings with a measurable pilot.',
      coverUrl: 'file://cover.jpg',
      milestones: [{ title: 'Pilot build', amount: 12000 }],
    });
    store.setStep(4);

    const draft = useCampaignWizardStore.getState().draft;
    expect(draft.projectId).toBe('project-1');
    expect(draft.title).toBe('AquaLoop round');
    expect(draft.goal).toBe(25000);
    expect(draft.days).toBe(60);
    expect(draft.milestones).toEqual([{ title: 'Pilot build', amount: 12000 }]);
    expect(draft.step).toBe(4);
  });

  it('remembers a pending confirmation across the wallet unlock redirect', () => {
    useCampaignWizardStore.getState().setStep(4);
    useCampaignWizardStore.getState().markPendingConfirm(true);
    const state = useCampaignWizardStore.getState();
    expect(state.pendingConfirm).toBe(true);
    expect(state.draft.step).toBe(4);
    state.markPendingConfirm(false);
    expect(useCampaignWizardStore.getState().pendingConfirm).toBe(false);
  });

  it('clears the draft after publishing or cancelling', () => {
    const store = useCampaignWizardStore.getState();
    store.updateDraft({ title: 'Draft to discard', step: 3 });
    store.markPendingConfirm(true);
    store.clearDraft();
    const state = useCampaignWizardStore.getState();
    expect(state.draft).toEqual(EMPTY_CAMPAIGN_WIZARD_DRAFT);
    expect(state.pendingConfirm).toBe(false);
  });
});

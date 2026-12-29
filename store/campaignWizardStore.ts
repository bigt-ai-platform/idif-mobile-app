import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { CampaignModel } from '@/types/records';

export type CampaignWizardStep = 1 | 2 | 3 | 4;

export interface CampaignWizardMilestone {
  title: string;
  amount: number;
}

export interface CampaignWizardDraft {
  projectId: string;
  title: string;
  model: CampaignModel;
  goal: number;
  days: number;
  address: string;
  ethAddress: string;
  story: string;
  coverUrl: string;
  milestones: CampaignWizardMilestone[];
  step: CampaignWizardStep;
}

export const EMPTY_CAMPAIGN_WIZARD_DRAFT: CampaignWizardDraft = {
  projectId: '',
  title: '',
  model: 'reward',
  goal: 20000,
  days: 30,
  address: '',
  ethAddress: '',
  story: '',
  coverUrl: '',
  milestones: [],
  step: 1,
};

interface CampaignWizardState {
  draft: CampaignWizardDraft;
  /**
   * Set right before a wallet unlock redirect so the wizard can reopen the
   * confirmation sheet when the user comes back with an unlocked key.
   */
  pendingConfirm: boolean;
  hydrated: boolean;
  updateDraft: (patch: Partial<CampaignWizardDraft>) => void;
  setStep: (step: CampaignWizardStep) => void;
  markPendingConfirm: (pending?: boolean) => void;
  clearDraft: () => void;
  setHydrated: (value: boolean) => void;
}

export const useCampaignWizardStore = create<CampaignWizardState>()(
  persist(
    (set) => ({
      draft: EMPTY_CAMPAIGN_WIZARD_DRAFT,
      pendingConfirm: false,
      hydrated: false,
      updateDraft: (patch) =>
        set((state) => ({ draft: { ...state.draft, ...patch } })),
      setStep: (step) =>
        set((state) => ({ draft: { ...state.draft, step } })),
      markPendingConfirm: (pending = true) => set({ pendingConfirm: pending }),
      clearDraft: () =>
        set({
          draft: EMPTY_CAMPAIGN_WIZARD_DRAFT,
          pendingConfirm: false,
        }),
      setHydrated: (hydrated) => set({ hydrated }),
    }),
    {
      name: 'idif-campaign-wizard',
      version: 2,
      storage: createJSONStorage(() => AsyncStorage),
      migrate: (persisted) => {
        const state = (persisted ?? {}) as Partial<CampaignWizardState>;
        return {
          ...state,
          draft: { ...EMPTY_CAMPAIGN_WIZARD_DRAFT, ...(state.draft ?? {}) },
        } as CampaignWizardState;
      },
      partialize: (state) => ({
        draft: state.draft,
        pendingConfirm: state.pendingConfirm,
      }),
      onRehydrateStorage: () => (state) => {
        state?.setHydrated(true);
      },
    },
  ),
);

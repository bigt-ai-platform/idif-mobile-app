import { T } from '@/components/ui/T';
import React, { useState, useMemo, useRef, useEffect } from "react";
import { View, Text, ScrollView, Pressable } from "react-native";
import { useRouter } from "expo-router";
import { BottomSheetModal } from "@gorhom/bottom-sheet";
import { ChevronLeft } from "lucide-react-native";
import { Screen, ConfirmSheet } from "@/components/ui";
import { useIdifState } from "@/hooks/useIdifState";
import { useAuthStore } from "@/store/authStore";
import { campaignService } from "@/services/campaignService";
import { EUR_PER_BIG } from "@/constants/config";
import type { CampaignModel } from "@/types/records";
import { useToast } from "@/hooks";
import { CreateStep1Basics } from "@/components/features/funding/CreateWizardSteps";
import {
  CreateStep2Goals,
  CreateStep3Story,
  CreateStep4Milestones,
} from "@/components/features/funding/CreateWizardGoalsAndMilestones";

import { KycLock } from "@/components/features/identity";
import { RiskAckSheet } from "@/components/features/legal/RiskAckSheet";
import { useSettingsStore } from "@/store/settingsStore";
import { useNow } from "@/hooks/useNow";
import { useCampaignWizardStore } from "@/store/campaignWizardStore";
import { useWalletStore } from "@/store/walletStore";
import { ethereumAddressFromWallet } from "@/lib/wallet/ethereum";

const STEPS = [
  { id: 1, label: "Basics" },
  { id: 2, label: "Goals" },
  { id: 3, label: "Story" },
  { id: 4, label: "Milestones" },
] as const;

type Step = 1 | 2 | 3 | 4;

export default function CreateCampaignScreen(): React.JSX.Element {
  const router = useRouter();
  const toast = useToast();
  const state = useIdifState();
  const activeDid = useAuthStore((s) => s.activeDid);
  const walletLocked = useAuthStore((s) => s.walletLocked);
  const walletAddress = useWalletStore((s) => s.address);
  const walletFile = useWalletStore((s) => s.wallet);
  const now = useNow();

  const myProjects = useMemo(() => {
    const owned = state.projects.filter((p) => p.ownerDid === activeDid);
    return owned.length > 0 ? owned : state.projects;
  }, [state.projects, activeDid]);

  const kycValid = state.kyc.some(
    (k) =>
      (k.to === activeDid || k.from === activeDid) &&
      k.status === "confirmed" &&
      Date.parse(k.payload.expiresAt) > now,
  );

  const sheetRef = useRef<BottomSheetModal>(null);
  const riskSheetRef = useRef<BottomSheetModal>(null);
  const riskAcknowledged = useSettingsStore((s) => s.riskAcknowledged);

  const draft = useCampaignWizardStore((s) => s.draft);
  const wizardHydrated = useCampaignWizardStore((s) => s.hydrated);
  const pendingConfirm = useCampaignWizardStore((s) => s.pendingConfirm);
  const updateWizard = useCampaignWizardStore((s) => s.updateDraft);
  const setWizardStep = useCampaignWizardStore((s) => s.setStep);
  const markPendingConfirm = useCampaignWizardStore((s) => s.markPendingConfirm);
  const clearWizard = useCampaignWizardStore((s) => s.clearDraft);

  const step = draft.step;
  // Fall back to the first project without a state-sync effect.
  const activeProjectId = draft.projectId || myProjects[0]?.id || "";
  const title = draft.title;
  const model = draft.model;
  const goal = draft.goal;
  const days = draft.days;
  const defaultReceiveAddress = walletAddress || activeDid || "";
  const address = draft.address || defaultReceiveAddress;
  const defaultEthAddress = ethereumAddressFromWallet(walletFile);
  const ethAddress = draft.ethAddress || defaultEthAddress;
  const story = draft.story;
  const coverUrl = draft.coverUrl;
  const milestones = draft.milestones;

  const setStep = (next: Step) => setWizardStep(next);
  const setProjectId = (projectId: string) => updateWizard({ projectId });
  const setTitle = (value: string) => updateWizard({ title: value });
  const setModel = (value: CampaignModel) => updateWizard({ model: value });
  const setGoal = (value: number) => updateWizard({ goal: value });
  const setDays = (value: number) => updateWizard({ days: value });
  const setAddress = (value: string) => updateWizard({ address: value });
  const setEthAddress = (value: string) => updateWizard({ ethAddress: value });
  const setStory = (value: string) => updateWizard({ story: value });
  const setCoverUrl = (value: string) => updateWizard({ coverUrl: value });
  const setMilestones = (value: Array<{ title: string; amount: number }>) =>
    updateWizard({ milestones: value });
  const [loading, setLoading] = useState(false);

  // After wallet unlock the screen is remounted; reopen the confirmation sheet
  // for the saved draft instead of making the user redo the four steps.
  const resumedRef = useRef(false);
  useEffect(() => {
    if (!wizardHydrated || resumedRef.current) return;
    if (!pendingConfirm || walletLocked) return;
    resumedRef.current = true;
    const timer = setTimeout(() => {
      markPendingConfirm(false);
      if (useSettingsStore.getState().riskAcknowledged) {
        sheetRef.current?.present();
      } else {
        riskSheetRef.current?.present();
      }
    }, 450);
    return () => clearTimeout(timer);
  }, [wizardHydrated, pendingConfirm, walletLocked, markPendingConfirm]);

  const isEquity = model === "public-equity" || model === "private-equity";
  const milestonesTotal = milestones.reduce((s, m) => s + m.amount, 0);

  // Per-step validation
  const stepErrors: Record<Step, string | null> = {
    1: !activeProjectId
      ? "Select a project to continue."
      : title.trim().length === 0
        ? "Add a campaign title."
        : isEquity && !kycValid
          ? "KYC verification is required for equity campaigns."
          : null,
    2:
      goal <= 0
        ? "Enter a target goal above zero."
        : address.trim().length === 0
          ? "Add a receiving address."
          : ethAddress.trim().length > 0 &&
              !/^0x[0-9a-fA-F]{40}$/.test(ethAddress.trim())
            ? "Enter a valid Ethereum address (0x + 40 hex characters)."
          : null,
    3:
      story.trim().length < 50
        ? `Add at least ${50 - story.trim().length} more character${50 - story.trim().length === 1 ? "" : "s"} to your story.`
        : null,
    4:
      milestones.length === 0
        ? "Add at least one milestone."
        : milestonesTotal > goal
          ? `Milestone total exceeds goal by ${(milestonesTotal - goal).toLocaleString()} BIG.`
          : null,
  };

  const currentError = stepErrors[step];
  const canProceed = currentError === null;

  const handleNext = () => {
    if (!canProceed) {
      toast.show(currentError ?? "Please complete this step.", "error");
      return;
    }
    if (step < 4) {
      setStep((step + 1) as Step);
    } else {
      if (!riskAcknowledged) {
        riskSheetRef.current?.present();
        return;
      }
      sheetRef.current?.present();
    }
  };

  const handleBack = () => {
    if (step > 1) setStep((step - 1) as Step);
    else router.back();
  };

  const handleCancel = () => {
    clearWizard();
    router.push("/(tabs)/funding");
  };

  const handleConfirmCreate = async () => {
    if (walletLocked) {
      sheetRef.current?.dismiss();
      markPendingConfirm(true);
      router.push("/wallet-locked?returnTo=/funding/create");
      return;
    }
    setLoading(true);
    try {
      const deadline = new Date(
        Date.now() + days * 24 * 60 * 60 * 1000,
      ).toISOString();
      await campaignService.createCampaign(
        {
          projectId: activeProjectId,
          title: title.trim(),
          model,
          goal,
          currency: "BIG",
          valueUsd: Math.round(goal * EUR_PER_BIG),
          deadline,
          termsCid: `cid:terms-${Date.now().toString(36)}`,
          story: story.trim(),
          coverUrl: coverUrl.trim() || undefined,
          receiveAddress: (draft.address || defaultReceiveAddress).trim(),
          receiveEthAddress: ethAddress.trim() || undefined,
          milestones,
        },
        activeDid,
      );
      sheetRef.current?.dismiss();
      clearWizard();
      toast.show("Campaign published to the ledger.", "success");
      router.replace("/(tabs)/funding");
    } catch (e) {
      if (e instanceof Error && e.message === "WALLET_LOCKED") {
        sheetRef.current?.dismiss();
        markPendingConfirm(true);
        router.push("/wallet-locked?returnTo=/funding/create");
        return;
      }
      toast.show("Could not anchor the campaign. Try again.", "error");
    } finally {
      setLoading(false);
    }
  };

  return (
    <Screen padded={false} className="flex-1 bg-stone-950">
      {/* App bar */}
      <View className="flex-row items-center justify-between border-b border-stone-800 bg-stone-950 px-4 py-3">
        <Pressable
          onPress={handleBack}
          accessibilityRole="button"
          accessibilityLabel="Go back"
          hitSlop={10}
          className="min-h-[44px] flex-row items-center justify-center px-1"
        >
          <ChevronLeft size={20} color="#FFBB39" strokeWidth={2} />
          <Text className="ml-1 text-sm font-semibold text-primary/90"><T k="common.back">{"Back"}</T></Text>
        </Pressable>
        <Text className="text-sm font-semibold text-stone-200"><T k="auto.aaf9a8a4e7">{"New campaign"}</T></Text>
        <Pressable
          onPress={handleCancel}
          accessibilityRole="button"
          accessibilityLabel="Cancel"
          hitSlop={10}
          className="min-h-[44px] justify-center px-1"
        >
          <Text className="text-sm text-stone-400"><T k="common.cancel">{"Cancel"}</T></Text>
        </Pressable>
      </View>

      {/* Step progress */}
      <View className="border-b border-stone-800 bg-stone-950 px-4 pt-4 pb-3">
        <View className="mb-3 flex-row items-center justify-between">
          <Text className="text-xs uppercase tracking-wider text-stone-500">
            Step {step} of {STEPS.length}
          </Text>
          <Text className="text-xs text-stone-400">
            {STEPS[step - 1].label}
          </Text>
        </View>
        <View className="flex-row" style={{ gap: 6 }}>
          {STEPS.map((s) => {
            const active = s.id === step;
            const done = s.id < step;
            return (
              <View
                key={s.id}
                style={{
                  flex: 1,
                  height: 3,
                  borderRadius: 999,
                  backgroundColor: active
                    ? "#F5A623"
                    : done
                      ? "rgba(245,166,35,0.45)"
                      : "rgba(120,113,108,0.35)",
                }}
              />
            );
          })}
        </View>
      </View>

      {/* Scrollable body */}
      <ScrollView
        contentContainerStyle={{ padding: 16, paddingBottom: 140 }}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {step === 1 && (
          <CreateStep1Basics
            projects={myProjects}
            selectedProjectId={activeProjectId}
            onSelectProject={setProjectId}
            title={title}
            onChangeTitle={setTitle}
            model={model}
            onSelectModel={setModel}
            kycValid={kycValid}
          />
        )}
        {step === 2 && (
          <CreateStep2Goals
            goal={goal}
            onChangeGoal={setGoal}
            days={days}
            onSelectDays={setDays}
            address={address}
            onChangeAddress={setAddress}
            ethAddress={ethAddress}
            onChangeEthAddress={setEthAddress}
          />
        )}
        {step === 3 && (
          <CreateStep3Story
            story={story}
            onChangeStory={setStory}
            coverUrl={coverUrl}
            onChangeCoverUrl={setCoverUrl}
          />
        )}
        {step === 4 && (
          <CreateStep4Milestones
            milestones={milestones}
            onAddMilestone={(t, a) =>
              setMilestones([...milestones, { title: t, amount: a }])
            }
            goal={goal}
          />
        )}
      </ScrollView>

      {/* Pinned footer */}
      <View className="absolute bottom-0 left-0 right-0 border-t border-stone-800 bg-stone-950/95 px-4 pt-3 pb-4">
          <Text
            className={`mb-2 text-xs ${canProceed ? "text-stone-500" : "text-primary/90"}`}
            numberOfLines={2}
          >
            {canProceed
              ? step === 4
                ? "Review your campaign before anchoring it to the ledger."
                : "Looks good. You can continue."
              : currentError}
          </Text>
          <Pressable
            onPress={handleNext}
            disabled={!canProceed || loading}
            accessibilityRole="button"
            accessibilityState={{ disabled: !canProceed || loading }}
            className={`min-h-[48px] w-full items-center justify-center rounded-xl ${
              canProceed ? "bg-amber-500 active:bg-amber-400" : "bg-stone-800"
            }`}
          >
            <Text
              className={`text-base font-semibold ${
                canProceed ? "text-stone-950" : "text-stone-500"
              }`}
            >
              {step === 4 ? "Review & Submit" : "Continue"}
            </Text>
          </Pressable>
      </View>

      <ConfirmSheet
        ref={sheetRef}
        title="Publish campaign to ledger"
        description={`Anchor "${title}" with a target of ${goal.toLocaleString()} BIG.`}
        summary="This creates an immutable record on the decentralized ledger and cannot be undone."
        confirmLabel={loading ? "Anchoring…" : "Confirm & Anchor"}
        loading={loading}
        onConfirm={handleConfirmCreate}
        onCancel={() => sheetRef.current?.dismiss()}
      />

      <RiskAckSheet
        ref={riskSheetRef}
        onAcknowledged={() => sheetRef.current?.present()}
      />
    </Screen>
  );
}

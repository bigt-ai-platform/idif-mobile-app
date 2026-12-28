import React, { useState } from "react";
import { Pressable, Text } from "react-native";
import { usePathname, useRouter } from "expo-router";
import { useProfileStore } from "@/store/profileStore";
import { useAuthStore } from "@/store/authStore";
import { chainService } from "@/services/chainService";
import { isValidDidKey } from "@/services/backend/did";
import { isBackendLive } from "@/services/backend/config";
import { useToast } from "@/hooks/useToast";

interface FollowButtonProps {
  targetDid: string;
}

export function FollowButton({ targetDid }: FollowButtonProps) {
  const router = useRouter();
  const pathname = usePathname();
  const activeDid = useAuthStore((s) => s.activeDid);
  const isFollowing = useProfileStore((s) => s.isFollowing(targetDid));
  const follow = useProfileStore((s) => s.follow);
  const unfollow = useProfileStore((s) => s.unfollow);
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  if (targetDid === activeDid) {
    return null;
  }

  async function handleToggle() {
    if (busy) return;
    if (isBackendLive && !isValidDidKey(targetDid)) {
      toast.show(
        "This profile has no verified identity.",
        "info",
      );
      return;
    }
    if (isBackendLive && useAuthStore.getState().walletLocked) {
      const returnTo = pathname || "/profile";
      router.push(
        `/wallet-locked?returnTo=${encodeURIComponent(returnTo)}` as never,
      );
      return;
    }
    const next = !isFollowing;
    // Optimistic local update keeps the UI responsive; live mode anchors a
    // social.follow record so the server-side home timeline can use it.
    if (next) follow(targetDid);
    else unfollow(targetDid);

    if (!isBackendLive) return;
    setBusy(true);
    try {
      await chainService.anchor(
        next ? "follow" : "unfollow",
        { targetDid },
        { to: targetDid },
      );
    } catch (error) {
      if (next) unfollow(targetDid);
      else follow(targetDid);
      if (error instanceof Error && error.message === "WALLET_LOCKED") {
        const returnTo = pathname || "/profile";
        router.push(
          `/wallet-locked?returnTo=${encodeURIComponent(returnTo)}` as never,
        );
        return;
      }
      toast.show(
        "Could not update the follow on-chain.",
        "error",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Pressable
      onPress={handleToggle}
      disabled={busy}
      className={`px-2.5 py-1 rounded-full border ${
        isFollowing
          ? "bg-transparent border-border/80"
          : "bg-transparent border-primary"
      }`}
      hitSlop={6}
    >
      <Text
        className={`text-xs font-medium ${
          isFollowing ? "text-muted" : "text-primary font-semibold"
        }`}
      >
        {isFollowing ? "Following" : "Follow"}
      </Text>
    </Pressable>
  );
}

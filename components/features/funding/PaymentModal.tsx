import { T } from '@/components/ui/T';
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  View,
  Text,
  Modal,
  TouchableOpacity,
  TextInput,
  ActivityIndicator,
  Linking,
} from "react-native";
import QRCode from "react-native-qrcode-svg";
import { CopyRow } from "@/components/ui/CopyRow";
import { campaignService, type PledgeSubmission } from "@/services/campaignService";
import { isBackendLive } from "@/services/backend/config";
import { useT } from "@/hooks/useT";
import { EUR_PER_BIG } from "@/constants/config";
import type {
  FundingPaymentConfigDto,
  StripePledgeIntentDto,
} from "@/services/backend/api";
import {
  centsForBig,
  cnyCentsForEurCents,
  ethAmountForBig,
  ethereumPaymentUri,
  platformFeeCents,
  stripeFeeCents,
} from "@/utils/ethAmount";

export interface PaymentModalProps {
  visible: boolean;
  campaignId: string;
  amount: number;
  currency: string;
  recipientAddress: string;
  /** Creator's Ethereum address; ETH is offered only when set. */
  ethRecipientAddress?: string;
  fromDid: string;
  anon: boolean;
  units?: number;
  /** Reconciliation reference shown to the payer (never used as a tx id). */
  memo: string;
  onSuccess: () => void;
  onClose: () => void;
}

type PaymentMethod = "CARD" | "ALIPAY" | "WECHAT" | "BIG" | "ETH";
type StripeMethod = "card" | "alipay" | "wechat_pay";

const STRIPE_METHOD: Partial<Record<PaymentMethod, StripeMethod>> = {
  CARD: "card",
  ALIPAY: "alipay",
  WECHAT: "wechat_pay",
};

function formatFiat(cents: number, currency: string): string {
  const code = currency.toLowerCase();
  const symbol = code === "eur" ? "€" : code === "cny" ? "¥" : "$";
  return `${symbol}${(cents / 100).toFixed(2)}`;
}

export function PaymentModal({
  visible,
  campaignId,
  amount,
  currency,
  recipientAddress,
  ethRecipientAddress,
  fromDid,
  anon,
  units,
  memo,
  onSuccess,
  onClose,
}: PaymentModalProps): React.JSX.Element {
  const { t } = useT();
  const live = isBackendLive;
  const [method, setMethod] = useState<PaymentMethod>("CARD");
  const [step, setStep] = useState<0 | 1 | 2 | 3>(0);
  const [transactionId, setTransactionId] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<{ pending: boolean; message: string } | null>(null);
  const [config, setConfig] = useState<FundingPaymentConfigDto | null>(null);
  const [stripeIntent, setStripeIntent] = useState<StripePledgeIntentDto | null>(null);

  const pollTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const pollBusy = useRef(false);
  const closedRef = useRef(false);

  const ethAmount = useMemo(
    () =>
      ethAmountForBig(
        amount,
        config?.eurPerEth ?? 3000,
        config?.eurPerBig ?? EUR_PER_BIG,
      ),
    [amount, config?.eurPerEth, config?.eurPerBig],
  );
  const eurCents = centsForBig(amount, config?.eurPerBig ?? EUR_PER_BIG);
  const stripeMethod = STRIPE_METHOD[method] ?? null;
  const fiatCurrency =
    method === "CARD"
      ? config?.stripeCurrency ?? "eur"
      : method === "ALIPAY" || method === "WECHAT"
        ? "cny"
        : "eur";
  const cnyRate = config?.stripeCnyPerEur ?? 7.8;
  const amountCents =
    fiatCurrency === "cny" ? cnyCentsForEurCents(eurCents, cnyRate) : eurCents;
  const feeFixedCents =
    fiatCurrency === "cny"
      ? Math.round((config?.stripeFeeFixedCents ?? 25) * cnyRate)
      : config?.stripeFeeFixedCents ?? 25;
  const platformFeeBps = config?.platformFeeBps ?? 300;
  const platformPercent = config?.platformFeePercent ?? platformFeeBps / 100;
  const platformFee = platformFeeCents(amountCents, platformFeeBps);
  const processingFee = stripeMethod
    ? stripeFeeCents(amountCents, config?.stripeFeeBps ?? 300, feeFixedCents)
    : 0;
  const receiverNetCents = Math.max(
    0,
    amountCents - platformFee - processingFee,
  );
  const totalCents = amountCents;
  const cardEnabled = Boolean(config?.stripeEnabled);
  const stripeMethodAvailable = (value: StripeMethod): boolean => {
    const methods = config?.stripeMethods;
    return !methods || methods.length === 0 || methods.includes(value);
  };
  const stripeMethodDisabled = (value: StripeMethod): boolean =>
    live && (!cardEnabled || !stripeMethodAvailable(value));
  const ethEnabled = Boolean(ethRecipientAddress);
  const ethUri = ethEnabled && ethRecipientAddress
    ? ethereumPaymentUri(ethRecipientAddress, ethAmount)
    : "";
  const busy = step === 1 || step === 2;

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    void campaignService
      .getPaymentConfig()
      .then((next) => {
        if (!cancelled) setConfig(next);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [visible]);

  // Stop polling when the sheet closes/unmounts. No state is touched here, so
  // it stays safe with React Compiler effect rules.
  useEffect(() => {
    return () => {
      closedRef.current = true;
      if (pollTimer.current) clearInterval(pollTimer.current);
    };
  }, []);

  const stopPolling = () => {
    if (pollTimer.current) {
      clearInterval(pollTimer.current);
      pollTimer.current = null;
    }
  };

  const finishWithSubmission = (result: PledgeSubmission) => {
    if (result.status === "failed") {
      stopPolling();
      setStep(0);
      setErrorMsg(result.reason);
      return;
    }
    stopPolling();
    setOutcome({
      pending: result.status === "pending",
      message:
        result.status === "pending"
          ? result.reason
          : t(
              "funding.settlementConfirmed",
              "Transfer verified and pledge anchored to the ledger.",
            ),
    });
    setStep(3);
    setTimeout(() => {
      if (!closedRef.current) onSuccess();
    }, 1800);
  };

  const handleVerifyCrypto = async () => {
    const id = transactionId.trim() || (live ? "" : memo);
    if (!id) {
      setErrorMsg(
        method === "ETH"
          ? t(
              "funding.ethTxHashRequired",
              "Enter the 0x… transaction hash returned by your Ethereum wallet.",
            )
          : t(
              "funding.txIdRequired",
              "Enter the transaction ID returned by your wallet after the transfer.",
            ),
      );
      return;
    }

    setErrorMsg(null);
    setOutcome(null);
    setStep(1);

    // Give the wallet a moment to broadcast before asking the chain relay.
    await new Promise((r) => setTimeout(r, 600));
    setStep(2);

    try {
      const result = await campaignService.submitPledgeAfterPayment(
        {
          campaignId,
          amount,
          currency,
          anon,
          units,
          transactionId: id,
          memo,
          recipientAddress:
            method === "ETH" && ethRecipientAddress
              ? ethRecipientAddress
              : recipientAddress,
          method: method === "ETH" ? "ETH" : "BIG",
          ethAmount: method === "ETH" ? ethAmount : undefined,
        },
        fromDid,
      );
      finishWithSubmission(result);
    } catch (error) {
      setStep(0);
      setErrorMsg(
        error instanceof Error ? error.message : "Could not verify the transfer.",
      );
    }
  };

  const checkStripeIntent = async (intentId: string) => {
    if (pollBusy.current || closedRef.current) return;
    pollBusy.current = true;
    try {
      const { submission } = await campaignService.pollStripePledge(intentId, fromDid);
      if (submission) {
        finishWithSubmission(submission);
      } else if (step === 0) {
        // Re-opened after a retry; show that checkout is still pending.
        setStep(1);
      }
    } catch (error) {
      if (step === 0) {
        setErrorMsg(
          error instanceof Error
            ? error.message
            : "Could not check the Stripe payment status.",
        );
      }
    } finally {
      pollBusy.current = false;
    }
  };

  const startPolling = (intentId: string) => {
    stopPolling();
    void checkStripeIntent(intentId);
    pollTimer.current = setInterval(() => {
      void checkStripeIntent(intentId);
    }, 3000);
  };

  const handleCardPay = async () => {
    setErrorMsg(null);
    setOutcome(null);

    if (!live) {
      // Demo/mock mode: simulate a verified card payment locally.
      setStep(1);
      await new Promise((r) => setTimeout(r, 700));
      setStep(2);
      try {
        const result = await campaignService.submitPledgeAfterPayment(
          {
            campaignId,
            amount,
            currency,
            anon,
            units,
            transactionId: memo,
            memo,
            recipientAddress,
            method: "BIG",
          },
          fromDid,
        );
        finishWithSubmission(result);
      } catch (error) {
        setStep(0);
        setErrorMsg(
          error instanceof Error ? error.message : "Could not record the card pledge.",
        );
      }
      return;
    }

    if (!cardEnabled || !stripeMethodAvailable(stripeMethod ?? "card")) {
      setErrorMsg(
        t(
          "funding.cardNotConfigured",
          "Online payments are not enabled on this server yet.",
        ),
      );
      return;
    }

    setStep(1);
    try {
      let intent = stripeIntent;
      if (!intent) {
        intent = await campaignService.createStripePledgeIntent(
          { campaignId, amount, method: stripeMethod ?? "card", anon, units },
          fromDid,
        );
        setStripeIntent(intent);
      }
      if (!intent.checkoutUrl) {
        throw new Error("Stripe checkout did not return a payment page.");
      }
      startPolling(intent.id);
      try {
        await Linking.openURL(intent.checkoutUrl);
      } catch {
        setErrorMsg(
          t(
            "funding.openCheckoutFailed",
            "Could not open the card checkout page. Use the button below to try again.",
          ),
        );
      }
    } catch (error) {
      stopPolling();
      setStep(0);
      setErrorMsg(
        error instanceof Error
          ? error.message
          : "Could not start the Stripe payment.",
      );
    }
  };

  const reopenCheckout = async () => {
    const url = stripeIntent?.checkoutUrl;
    if (!url) return;
    try {
      await Linking.openURL(url);
    } catch {
      setErrorMsg(
        t(
          "funding.openCheckoutFailed",
          "Could not open the card checkout page. Use the button below to try again.",
        ),
      );
    }
  };

  const openEthWallet = async () => {
    if (!ethUri) return;
    try {
      await Linking.openURL(ethUri);
    } catch {
      setErrorMsg(
        t(
          "funding.openEthWalletFailed",
          "No Ethereum wallet app answered. Copy the address and send ETH manually.",
        ),
      );
    }
  };

  const methodButton = (value: PaymentMethod, label: string, disabled = false) => {
    const active = method === value;
    return (
      <TouchableOpacity
        key={value}
        onPress={() => {
          if (disabled) return;
          if (value !== method) {
            setStripeIntent(null);
            setStep(0);
          }
          setMethod(value);
          setErrorMsg(null);
        }}
        disabled={disabled}
        className={`flex-1 rounded-xl border px-2 py-2.5 items-center justify-center min-h-[44px] ${
          active
            ? "border-amber-500 bg-amber-500/15"
            : disabled
              ? "border-stone-800 bg-stone-950 opacity-50"
              : "border-stone-800 bg-stone-950"
        }`}
      >
        <Text
          className={`text-xs font-bold ${
            active ? "text-primary/90" : "text-stone-300"
          }`}
        >
          {label}
        </Text>
      </TouchableOpacity>
    );
  };

  const statusPanel = (
    <View className="mt-5 p-4 rounded-xl bg-stone-950 border border-stone-800 items-center">
      <ActivityIndicator color="#E0A01B" size="small" className="mb-2" />
      <Text className="text-sm font-semibold text-primary/90 text-center">
        {step === 1 &&
          (stripeMethod
            ? t(
                "funding.cardWaiting",
                "Complete the Stripe payment in your browser, then return here.",
              )
            : t("funding.stepAwaiting", "Awaiting transfer..."))}
        {step === 2 &&
          (stripeMethod
            ? t("funding.cardConfirming", "Confirming Stripe payment...")
            : t("funding.stepVerifying", "Verifying settlement..."))}
      </Text>
      {stripeMethod && step === 1 && stripeIntent ? (
        <View className="mt-3 w-full gap-2">
          <Text className="text-[11px] text-stone-400 text-center">
            {t(
              "funding.cardChargeSummary",
              `Charge ${formatFiat(stripeIntent.totalCents, stripeIntent.fiatCurrency)} for a ${stripeIntent.amount.toLocaleString()} BIG pledge.`,
              {
                total: formatFiat(stripeIntent.totalCents, stripeIntent.fiatCurrency),
                amount: stripeIntent.amount.toLocaleString(),
                currency: "BIG",
              },
            )}
          </Text>
          {stripeIntent.checkoutUrl ? (
            <TouchableOpacity
              onPress={() => void reopenCheckout()}
              className="w-full rounded-xl py-3 items-center justify-center bg-amber-500 min-h-[44px]"
            >
              <Text className="text-sm font-bold text-stone-950">
                <T k="funding.openStripeCheckout">{"Open Stripe checkout"}</T>
              </Text>
            </TouchableOpacity>
          ) : null}
          <TouchableOpacity
            onPress={() => void checkStripeIntent(stripeIntent.id)}
            className="w-full rounded-xl py-3 items-center justify-center bg-stone-800 min-h-[44px]"
          >
            <Text className="text-sm font-semibold text-stone-300">
              <T k="funding.checkCardPayment">{"I've paid — check status"}</T>
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => {
              stopPolling();
              setStep(0);
            }}
            className="w-full rounded-xl py-2.5 items-center justify-center min-h-[40px]"
          >
            <Text className="text-xs text-stone-400">
              <T k="common.cancel">{"Cancel"}</T>
            </Text>
          </TouchableOpacity>
        </View>
      ) : null}
    </View>
  );

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <View className="flex-1 justify-end bg-black/80">
        <View className="bg-stone-900 border-t border-stone-800 rounded-t-3xl p-5 pb-8">
          <View className="w-12 h-1 bg-stone-700 rounded-full self-center mb-4" />

          <Text className="text-xl font-bold text-white mb-1">
            <T k="funding.payTitle">
              {"Pay with card, Alipay, WeChat, BIG, or ETH"}
            </T>
          </Text>
          <Text className="text-xs text-stone-400 mb-4">
            <T k="funding.paySubtitle">
              {"Choose a payment method. Every pledge counts toward the campaign's BIG total."}
            </T>
          </Text>

          {step === 3 ? (
            <View className="mt-2 p-4 rounded-xl bg-stone-950 border border-stone-800 items-center">
              <Text className="text-sm font-semibold text-primary/90 text-center">
                {outcome?.pending
                  ? t(
                      "funding.stepPendingIndexer",
                      "Transfer confirmed — waiting for indexer reconciliation",
                    )
                  : t("funding.stepConfirmed", "Confirmed on-chain!")}
              </Text>
              {outcome ? (
                <Text className="mt-2 text-[11px] text-stone-400 text-center">
                  {outcome.message}
                </Text>
              ) : null}
            </View>
          ) : busy ? (
            statusPanel
          ) : (
            <>
              <View className="flex-row gap-2 mb-2">
                {methodButton("CARD", t("funding.payCard", "Card"), stripeMethodDisabled("card"))}
                {methodButton("ALIPAY", t("funding.payAlipay", "Alipay"), stripeMethodDisabled("alipay"))}
                {methodButton("WECHAT", t("funding.payWechat", "WeChat"), stripeMethodDisabled("wechat_pay"))}
              </View>
              <View className="flex-row gap-2 mb-4">
                {methodButton("BIG", "BIG")}
                {methodButton("ETH", "ETH", !ethEnabled)}
              </View>

              {method === "BIG" && (
                <>
                  <View className="items-center py-3 bg-stone-950 border border-stone-800 rounded-2xl mb-4">
                    <View className="p-2 bg-white rounded-xl mb-3">
                      <QRCode
                        value={`${recipientAddress}?amount=${amount}&ref=${memo}`}
                        size={100}
                      />
                    </View>
                    <Text className="text-lg font-bold text-primary/90 mb-1">
                      {amount.toLocaleString()} {currency}
                    </Text>
                    <Text className="text-xs text-stone-400">
                      ≈ {formatFiat(eurCents, "eur")} EUR ·{" "}
                      <T k="funding.directCreatorPayment">{"direct creator payment"}</T>
                    </Text>
                    <Text className="text-[10px] text-stone-500 mt-1 text-center">
                      {t(
                        "funding.platformFeeReceiverNote",
                        `Platform fee ${platformPercent}% (${formatFiat(platformFee, "eur")}) is paid by the receiver.`,
                        {
                          percent: platformPercent,
                          fee: formatFiat(platformFee, "eur"),
                        },
                      )}
                    </Text>
                  </View>

                  <CopyRow
                    label="Creator BIG Address"
                    value={recipientAddress}
                    truncateLength={8}
                  />
                  <CopyRow
                    label="Payment Memo / Ref"
                    value={memo}
                    truncateLength={10}
                  />

                  <View className="mt-3">
                    <Text className="text-xs font-semibold text-stone-300 mb-1">
                      {t("funding.txIdLabel", "Transaction ID")}
                    </Text>
                    <TextInput
                      value={transactionId}
                      onChangeText={setTransactionId}
                      placeholder={live ? "Transaction ID / hash" : memo}
                      placeholderTextColor="#78716C"
                      autoCapitalize="none"
                      autoCorrect={false}
                      editable={!busy}
                      className="w-full bg-stone-950 border border-stone-800 rounded-xl px-3 py-2.5 text-white text-xs"
                      style={{ fontFamily: "monospace" }}
                    />
                    <Text className="text-[10px] text-stone-500 mt-1">
                      {live
                        ? t(
                            "funding.txIdHintLive",
                            "Paste the transaction ID from your wallet. It is verified on chain before the pledge is recorded.",
                          )
                        : t(
                            "funding.txIdHintMock",
                            "Leave empty to use the local mock reference, or paste any reference for the mock flow.",
                          )}
                    </Text>
                  </View>
                </>
              )}

              {method === "ETH" && (
                <>
                  {!ethEnabled ? (
                    <View className="p-4 rounded-2xl bg-stone-950 border border-stone-800 mb-3">
                      <Text className="text-xs text-stone-400">
                        <T k="funding.ethAddressMissing">
                          {"This campaign has not added an Ethereum receiving address yet. Choose BIG or card, or ask the creator to add one."}
                        </T>
                      </Text>
                    </View>
                  ) : (
                    <>
                      <View className="items-center py-3 bg-stone-950 border border-stone-800 rounded-2xl mb-4">
                        <View className="p-2 bg-white rounded-xl mb-3">
                          <QRCode value={ethUri} size={100} />
                        </View>
                        <Text className="text-lg font-bold text-primary/90 mb-1">
                          {ethAmount} ETH
                        </Text>
                        <Text className="text-xs text-stone-400 text-center">
                          ≈ {formatFiat(eurCents, "eur")} EUR · {amount.toLocaleString()} {currency}
                        </Text>
                        <Text className="text-[10px] text-stone-500 mt-1">
                          {t(
                            "funding.ethRateNote",
                            `Quoted at €${(config?.eurPerEth ?? 3000).toLocaleString()} per ETH.`,
                            { rate: (config?.eurPerEth ?? 3000).toLocaleString() },
                          )}
                        </Text>
                        <Text className="text-[10px] text-stone-500 mt-1 text-center">
                          {t(
                            "funding.platformFeeReceiverNote",
                            `Platform fee ${platformPercent}% (${formatFiat(platformFee, "eur")}) is paid by the receiver.`,
                            {
                              percent: platformPercent,
                              fee: formatFiat(platformFee, "eur"),
                            },
                          )}
                        </Text>
                      </View>

                      <CopyRow
                        label="Creator ETH Address"
                        value={ethRecipientAddress ?? ""}
                        truncateLength={8}
                      />
                      <CopyRow
                        label="Payment Memo / Ref"
                        value={memo}
                        truncateLength={10}
                      />

                      <TouchableOpacity
                        onPress={() => void openEthWallet()}
                        className="mt-3 w-full rounded-xl py-3 items-center justify-center bg-stone-950 border border-amber-500/50 min-h-[44px]"
                      >
                        <Text className="text-sm font-bold text-primary/90">
                          <T k="funding.openEthWallet">{"Open in Ethereum wallet"}</T>
                        </Text>
                      </TouchableOpacity>

                      <View className="mt-3">
                        <Text className="text-xs font-semibold text-stone-300 mb-1">
                          {t("funding.ethTxHashLabel", "Ethereum transaction hash")}
                        </Text>
                        <TextInput
                          value={transactionId}
                          onChangeText={setTransactionId}
                          placeholder={live ? "0x…" : memo}
                          placeholderTextColor="#78716C"
                          autoCapitalize="none"
                          autoCorrect={false}
                          editable={!busy}
                          className="w-full bg-stone-950 border border-stone-800 rounded-xl px-3 py-2.5 text-white text-xs"
                          style={{ fontFamily: "monospace" }}
                        />
                        <Text className="text-[10px] text-stone-500 mt-1">
                          {t(
                            "funding.ethTxHashHint",
                            "Send exactly the amount above, then paste the transaction hash. IDIF verifies the recipient and amount on Ethereum before recording the pledge.",
                          )}
                        </Text>
                      </View>
                    </>
                  )}
                </>
              )}

              {stripeMethod && (
                <View className="p-4 rounded-2xl bg-stone-950 border border-stone-800">
                  {!config ? (
                    <View className="items-center py-4">
                      <ActivityIndicator color="#E0A01B" size="small" />
                    </View>
                  ) : !cardEnabled ? (
                    <Text className="text-xs text-stone-400">
                      <T k="funding.cardNotConfigured">
                        {"Online payments are not enabled on this server yet."}
                      </T>
                    </Text>
                  ) : (
                    <>
                      <Text className="text-sm font-bold text-white mb-3">
                        {method === "CARD" ? (
                          <T k="funding.cardPayTitle">{"Pay by card (Stripe)"}</T>
                        ) : method === "ALIPAY" ? (
                          <T k="funding.alipayPayTitle">{"Pay with Alipay (Stripe, CNY)"}</T>
                        ) : (
                          <T k="funding.wechatPayTitle">{"Pay with WeChat Pay (Stripe, CNY)"}</T>
                        )}
                      </Text>
                      <View className="flex-row justify-between mb-1">
                        <Text className="text-xs text-stone-400">
                          <T k="funding.cardPledgeValue">{"Pledge value"}</T>
                        </Text>
                        <Text className="text-xs text-white font-semibold">
                          {formatFiat(amountCents, fiatCurrency)} · {amount.toLocaleString()} {currency}
                        </Text>
                      </View>
                      <View className="flex-row justify-between mb-1">
                        <Text className="text-xs text-stone-400">
                          <T k="funding.cardStripeFee">{"Stripe processing fee"}</T>
                        </Text>
                        <Text className="text-xs text-stone-300">
                          {formatFiat(processingFee, fiatCurrency)}
                        </Text>
                      </View>
                      <View className="flex-row justify-between mb-1">
                        <Text className="text-xs text-stone-400">
                          {t(
                            "funding.platformFeeLabel",
                            `Platform fee (${platformPercent}%) · receiver pays`,
                            { percent: platformPercent },
                          )}
                        </Text>
                        <Text className="text-xs text-stone-300">
                          {formatFiat(platformFee, fiatCurrency)}
                        </Text>
                      </View>
                      <View className="flex-row justify-between pt-2 mt-1 border-t border-stone-800 mb-3">
                        <Text className="text-xs font-semibold text-white">
                          {t(
                            "funding.receiverReceives",
                            "Receiver receives",
                          )}
                        </Text>
                        <Text className="text-sm font-bold text-primary/90">
                          {formatFiat(receiverNetCents, fiatCurrency)}
                        </Text>
                      </View>
                      <View className="flex-row justify-between mb-3">
                        <Text className="text-xs font-semibold text-white">
                          <T k="funding.cardTotalCharge">{"You pay"}</T>
                        </Text>
                        <Text className="text-sm font-bold text-primary/90">
                          {formatFiat(totalCents, fiatCurrency)}
                        </Text>
                      </View>
                      <Text className="text-[11px] text-stone-500 leading-4">
                        <T k="funding.cardStripeNote">
                          {"You will be sent to Stripe's secure hosted checkout. The pledge is settled only after Stripe confirms your payment. The platform and Stripe fees are paid by the campaign receiver, not added to your charge."}
                        </T>
                      </Text>
                    </>
                  )}
                </View>
              )}

              {errorMsg ? (
                <View className="mt-3 p-3 rounded-xl bg-red-950/40 border border-red-800/50">
                  <Text className="text-xs text-red-400 font-semibold">
                    {errorMsg}
                  </Text>
                </View>
              ) : null}

              <View className="mt-5 flex-row gap-3">
                <TouchableOpacity
                  onPress={onClose}
                  className="flex-1 bg-stone-800 rounded-xl py-3.5 items-center justify-center min-h-[44px]"
                >
                  <Text className="text-sm font-semibold text-stone-300">
                    <T k="common.cancel">{"Cancel"}</T>
                  </Text>
                </TouchableOpacity>
                {stripeMethod ? (
                  <TouchableOpacity
                    onPress={() => void handleCardPay()}
                    disabled={!cardEnabled && live}
                    className={`flex-1 rounded-xl py-3.5 items-center justify-center min-h-[44px] ${
                      !cardEnabled && live ? "bg-amber-500/40" : "bg-amber-500"
                    }`}
                  >
                    <Text className="text-sm font-bold text-stone-950">
                      {!cardEnabled && live
                        ? t("funding.cardUnavailable", "Unavailable")
                        : stripeIntent?.checkoutUrl
                          ? t("funding.continueCheckout", "Continue to checkout")
                          : method === "CARD"
                            ? t("funding.payByCard", "Pay by card")
                            : method === "ALIPAY"
                              ? t("funding.payByAlipay", "Pay with Alipay")
                              : t("funding.payByWechat", "Pay with WeChat")}
                    </Text>
                  </TouchableOpacity>
                ) : (
                  <TouchableOpacity
                    onPress={() => void handleVerifyCrypto()}
                    disabled={(live && !transactionId.trim()) || (method === "ETH" && !ethEnabled)}
                    className={`flex-1 rounded-xl py-3.5 items-center justify-center min-h-[44px] ${
                      (live && !transactionId.trim()) || (method === "ETH" && !ethEnabled)
                        ? "bg-amber-500/40"
                        : "bg-amber-500"
                    }`}
                  >
                    <Text className="text-sm font-bold text-stone-950">
                      {errorMsg
                        ? "Try again"
                        : live
                          ? t("funding.verifyTransfer", "Verify transfer")
                          : t("funding.simulateWallet", "Open wallet to pay")}
                    </Text>
                  </TouchableOpacity>
                )}
              </View>
            </>
          )}
        </View>
      </View>
    </Modal>
  );
}

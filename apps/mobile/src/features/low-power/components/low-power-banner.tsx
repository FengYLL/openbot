import { StatusBar } from "expo-status-bar";
import { Button, Typography } from "heroui-native";
import { useCallback, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, View } from "react-native";
import Animated, { type SharedValue, useSharedValue } from "react-native-reanimated";
import {
  closeLowPowerNotice,
  keepFullPower,
  type LowPowerNotice,
  lowPowerNoticeShown,
  useLowPowerMode,
} from "@/features/low-power/model/low-power-mode";
import { BloubBlockEyes } from "@/shared/components/bloub-stage/bloub-block-eyes";
import { BLOUB_SOFT_FILL, bloubGradient, useBloubColors } from "@/shared/components/bloub-stage/bloub-look";
import { HomeBlockSpacer, useHomeBlockSlide } from "@/shared/components/bloub-stage/home-block-slide";
import type { LargeTitleScroll } from "@/shared/components/large-title";
import { haptics } from "@/shared/lib/haptics";
import { useReducedMotion } from "@/shared/lib/motion";
import { useText } from "@/shared/lib/text";
import { useAppActive } from "@/shared/lib/use-app-active";

const FULL_POWER_NOTICE_MS = 4_000;
const TOP_GAP = 2;
const BLOCK_RADIUS = 28;
const ACTION_STYLE = { height: 40, borderRadius: 999, paddingHorizontal: 18 };

export interface LowPowerBanner {
  notice: LowPowerNotice | null;
  shown: boolean;
  pushDown: SharedValue<number>;
  moving: boolean;
  setMoving: (moving: boolean) => void;
  clear: () => void;
}

export function useLowPowerBanner(fits: boolean): LowPowerBanner {
  const pushDown = useSharedValue(0);
  const wanted = useLowPowerMode((state) => (fits ? state.notice : null));
  const [latched, setLatched] = useState(wanted);
  if (wanted && wanted !== latched) setLatched(wanted);
  const [moving, setMoving] = useState(false);
  const clear = useCallback(() => {
    setMoving(false);
    setLatched(null);
  }, []);
  return { notice: latched, shown: wanted !== null, pushDown, moving, setMoving, clear };
}

export function LowPowerSpacer({ banner }: { banner: LowPowerBanner }) {
  return banner.notice ? <HomeBlockSpacer pushDown={banner.pushDown} /> : null;
}

function useNoticeReason(): string {
  const { t, format } = useText();
  const power = useLowPowerMode((state) => state.power);
  if (power?.systemSaver) return t("mobile.settings.lowPower.notice.systemSaver");
  if (power?.charging) return t("mobile.settings.lowPower.notice.charging");
  return power === null || power.percent === null
    ? ""
    : t("mobile.settings.lowPower.notice.battery", { level: format.percent(power.percent / 100) });
}

export function LowPowerBlock({
  banner,
  scroll,
  hidden,
  onScreen,
}: {
  banner: LowPowerBanner;
  scroll: LargeTitleScroll;
  hidden: boolean;
  onScreen: boolean;
}) {
  const { t } = useText();
  const colors = useBloubColors();
  const reduced = useReducedMotion();
  const appActive = useAppActive();
  const reason = useNoticeReason();
  const { notice, shown, pushDown, clear, setMoving } = banner;
  const height = useSharedValue(0);
  const [measured, setMeasured] = useState(false);
  const seen = shown && measured && !hidden && onScreen && appActive;
  const on = notice === "on";
  const title = on ? t("mobile.settings.lowPower.notice.on") : t("mobile.settings.lowPower.notice.off");

  const { style: blockStyle, underStatusBar } = useHomeBlockSlide({
    contentId: notice,
    shown,
    hidden,
    measured,
    height,
    scroll,
    pushDown,
    setMoving,
    clear,
  });

  useEffect(() => {
    if (!seen) return;
    if (notice === "on") {
      lowPowerNoticeShown();
      return;
    }
    const timer = setTimeout(closeLowPowerNotice, FULL_POWER_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice, seen]);
  const announced = useRef<LowPowerNotice | null>(null);
  useEffect(() => {
    if (!notice) announced.current = null;
    if (!seen || announced.current === notice) return;
    announced.current = notice;
    AccessibilityInfo.announceForAccessibility(title);
  }, [notice, seen, title]);

  if (!notice) return null;

  const close = () => {
    void haptics.impact("soft");
    closeLowPowerNotice();
  };
  const keep = () => {
    void haptics.impact("light");
    keepFullPower();
  };

  return (
    <Animated.View
      pointerEvents={hidden || !shown ? "none" : "box-none"}
      onLayout={(event) => {
        height.set(Math.round(event.nativeEvent.layout.height));
        setMeasured(true);
      }}
      style={[
        {
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          paddingTop: scroll.headerHeight + TOP_GAP,
          paddingBottom: 20,
          borderBottomLeftRadius: BLOCK_RADIUS,
          borderBottomRightRadius: BLOCK_RADIUS,
          borderCurve: "continuous",
          overflow: "hidden",
          backgroundColor: colors.body,
          experimental_backgroundImage: bloubGradient(colors.light, colors.body),
        },
        blockStyle,
      ]}
    >
      {underStatusBar ? <StatusBar style="dark" /> : null}
      <View className="flex-row items-center gap-3 px-5">
        <BloubBlockEyes mood={on ? "meh" : "happy"} color={colors.eye} active={!hidden} reduced={reduced} />
        <View className="flex-1">
          <Typography.Heading type="h4" accessibilityRole="header" style={{ color: colors.eye }}>
            {title}
          </Typography.Heading>
          <Typography.Paragraph type="body-sm" style={{ color: colors.eye, opacity: 0.62 }}>
            {reason}
          </Typography.Paragraph>
        </View>
      </View>
      {on ? (
        <View className="flex-row flex-wrap gap-2 px-5 pt-4">
          <Button
            size="sm"
            variant="ghost"
            feedbackVariant="scale"
            style={[ACTION_STYLE, { backgroundColor: colors.eye }]}
            onPress={close}
          >
            <Button.Label className="font-sans font-semibold" style={{ color: colors.body }}>
              {t("mobile.settings.lowPower.notice.close")}
            </Button.Label>
          </Button>
          <Button
            size="sm"
            variant="ghost"
            feedbackVariant="scale"
            style={[ACTION_STYLE, { backgroundColor: BLOUB_SOFT_FILL }]}
            onPress={keep}
          >
            <Button.Label className="font-sans font-semibold" style={{ color: colors.eye }}>
              {t("mobile.settings.lowPower.notice.keepFullPower")}
            </Button.Label>
          </Button>
        </View>
      ) : null}
    </Animated.View>
  );
}

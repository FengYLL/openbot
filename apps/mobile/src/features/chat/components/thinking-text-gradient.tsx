import MaskedView from "@react-native-masked-view/masked-view";
import { Typography } from "heroui-native";
import { useState } from "react";
import { type ColorValue, type StyleProp, StyleSheet, type TextStyle, View } from "react-native";
import Animated, { Easing, useAnimatedStyle } from "react-native-reanimated";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { useLoopingMotion } from "@/shared/lib/motion";
import { isAndroid } from "@/shared/lib/platform";
import { createRestingClock, useRestingClock } from "@/shared/lib/resting-clock";

const SWEEP_EASING = Easing.bezierFn(0.25, 0.1, 0.25, 1);
const BAND_START = -2.1;
const BAND_TRAVEL = 2.2;
const sweepClock = createRestingClock({ steps: 24, stepMs: 60, restMs: 1_500 });

export function ThinkingTextGradient({
  text,
  enabled,
  foreground,
  muted,
  type = "body-sm",
  numberOfLines,
  className,
  textStyle,
}: {
  text: string;
  enabled: boolean;
  foreground: ColorValue;
  muted: ColorValue;
  type?: "body" | "body-sm";
  numberOfLines?: number;
  className?: string;
  textStyle?: StyleProp<TextStyle>;
}) {
  const [width, setWidth] = useState(0);
  const loops = useLoopingMotion();
  const progress = useRestingClock(sweepClock, enabled && loops);
  const bandStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: width * (BAND_START + BAND_TRAVEL * SWEEP_EASING(progress.get())) }],
  }));
  const copy = (color: ColorValue) => (
    <Typography.Paragraph
      type={type}
      numberOfLines={numberOfLines}
      className={className}
      style={[textStyle, { color }]}
    >
      {text}
    </Typography.Paragraph>
  );
  const band = (color: ColorValue) => (
    <Animated.View style={[{ position: "absolute", top: 0, bottom: 0, left: 0, width: width * 3 }, bandStyle]}>
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id="thinking-text-band" x1="0" y1="0" x2="1" y2="0">
            <Stop offset="0.3" stopColor={color} stopOpacity={0} />
            <Stop offset="0.45" stopColor={color} stopOpacity={1} />
            <Stop offset="0.55" stopColor={color} stopOpacity={1} />
            <Stop offset="0.7" stopColor={color} stopOpacity={0} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill="url(#thinking-text-band)" />
      </Svg>
    </Animated.View>
  );
  return (
    <View
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {copy(foreground)}
      {enabled && width > 0 ? (
        <MaskedView
          pointerEvents="none"
          style={StyleSheet.absoluteFill}
          renderToHardwareTextureAndroid
          maskElement={isAndroid ? copy("#000") : band("#000")}
        >
          {isAndroid ? band(muted) : copy(muted)}
        </MaskedView>
      ) : null}
    </View>
  );
}

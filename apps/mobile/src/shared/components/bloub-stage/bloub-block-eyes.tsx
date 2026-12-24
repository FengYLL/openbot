import { View } from "react-native";
import { useSharedValue } from "react-native-reanimated";
import { BloubEyes, EYES_HEIGHT, EYES_WIDTH } from "./bloub-eyes";
import type { BloubMood } from "./bloub-stage-store";

const EYES_SCALE = 0.3;

export function BloubBlockEyes({
  mood = "idle",
  color,
  active,
  reduced,
}: {
  mood?: BloubMood;
  color: string;
  active: boolean;
  reduced: boolean;
}) {
  const gazeX = useSharedValue(0);
  const gazeY = useSharedValue(0);
  const box = { width: EYES_WIDTH * EYES_SCALE, height: EYES_HEIGHT * EYES_SCALE };
  return (
    <View style={box}>
      <View
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{
          position: "absolute",
          width: EYES_WIDTH,
          height: EYES_HEIGHT,
          left: (box.width - EYES_WIDTH) / 2,
          top: (box.height - EYES_HEIGHT) / 2,
          transform: [{ scale: EYES_SCALE }],
        }}
      >
        <BloubEyes mood={mood} active={active} reduced={reduced} gazeX={gazeX} gazeY={gazeY} eyeColor={color} />
      </View>
    </View>
  );
}

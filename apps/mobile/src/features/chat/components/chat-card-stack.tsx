import { type ReactNode, useState } from "react";
import { useWindowDimensions, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  cancelAnimation,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";
import { haptics } from "@/shared/lib/haptics";
import { useReducedMotion } from "@/shared/lib/motion";
import { useText } from "@/shared/lib/text";
import { END_X } from "@/shared/lib/text-direction";
import { FRAME_RADIUS, MAX_FRAME_WIDTH } from "../model/attachment-frame";
import {
  dragPose,
  frontSlot,
  shouldThrow,
  stackCardHoldsPicture,
  stackDepth,
  stackPose,
  throwProgress,
  throwReach,
  throwVelocity,
} from "../model/image-stack-motion";
import { rubberBandClamp } from "../model/image-viewer-geometry";

const CARD_WIDTH = 196;
export const STACK_CARD_HEIGHT = 252;
const SPREAD = 20;
const LIFT = 14;
const STACK_SPRING = { damping: 30, stiffness: 260, mass: 1, overshootClamping: true } as const;
const SETTLE_SPRING = { damping: 26, stiffness: 320, mass: 1 } as const;

interface StackMotion {
  position: SharedValue<number>;
  dragX: SharedValue<number>;
  direction: SharedValue<number>;
}

export interface CardPoint {
  x: number;
  y: number;
  width: number;
}

export function ChatCardStack({
  keys,
  alignment,
  busy = false,
  label,
  hiddenSource,
  onTap,
  children,
}: {
  keys: readonly string[];
  alignment: "left" | "right";
  busy?: boolean;
  label: (slot: number) => string;
  hiddenSource: SharedValue<string | null>;
  onTap: (slot: number, point: CardPoint | null) => void;
  children: (slot: number, held: boolean) => ReactNode;
}) {
  const { t } = useText();
  const reduced = useReducedMotion();
  const { width: windowWidth } = useWindowDimensions();
  const width = Math.min(CARD_WIDTH, Math.min(MAX_FRAME_WIDTH, windowWidth - 80) - SPREAD * 2);
  const count = keys.length;
  const mirror = (alignment === "right" ? -1 : 1) * END_X;
  const position = useSharedValue(0);
  const dragX = useSharedValue(0);
  const direction = useSharedValue(-1);
  const target = useSharedValue(0);
  const motion: StackMotion = { position, dragX, direction };
  const [front, setFront] = useState(0);

  function tick() {
    void haptics.impact("light");
  }

  function throwFront(side: number, progress: number, velocity: number) {
    "worklet";
    const base = Math.round(position.get());
    const next = base + 1;
    target.set(next);
    direction.set(side);
    position.set(base + progress);
    dragX.set(0);
    const settled = (finished?: boolean) => {
      "worklet";
      if (finished) scheduleOnRN(setFront, frontSlot(next, count));
    };
    position.set(
      reduced ? withTiming(next, { duration: 200 }, settled) : withSpring(next, { ...STACK_SPRING, velocity }, settled),
    );
    scheduleOnRN(tick);
  }

  function bringBack() {
    "worklet";
    const previous = Math.round(position.get()) - 1;
    target.set(previous);
    direction.set(mirror);
    dragX.set(0);
    const settled = (finished?: boolean) => {
      "worklet";
      if (finished) scheduleOnRN(setFront, frontSlot(previous, count));
    };
    position.set(
      reduced ? withTiming(previous, { duration: 200 }, settled) : withSpring(previous, STACK_SPRING, settled),
    );
    scheduleOnRN(tick);
  }

  useAnimatedReaction(
    () => hiddenSource.get(),
    (key) => {
      const slot = key === null ? -1 : keys.indexOf(key);
      if (slot < 0) return;
      const base = Math.round(position.get());
      const offset = stackDepth(slot, base, count);
      if (offset === 0) return;
      cancelAnimation(position);
      dragX.set(0);
      target.set(base + offset);
      position.set(base + offset);
      scheduleOnRN(setFront, slot);
    },
  );

  const pan = Gesture.Pan()
    .maxPointers(1)
    .activeOffsetX([-12, 12])
    .failOffsetY([-12, 12])
    .onStart(() => {
      if (Math.abs(position.get() - target.get()) > 0.001) {
        cancelAnimation(position);
        position.set(target.get());
        scheduleOnRN(setFront, frontSlot(target.get(), count));
      }
      cancelAnimation(dragX);
    })
    .onUpdate((event) => {
      const reach = throwReach(width);
      dragX.set(rubberBandClamp(event.translationX, -reach, reach, width));
    })
    .onEnd((event, success) => {
      const drag = dragX.get();
      if (success && shouldThrow(drag, event.velocityX, width)) {
        const progress = throwProgress(drag, width);
        const side = drag === 0 ? Math.sign(event.velocityX) || -1 : Math.sign(drag);
        throwFront(side, progress, throwVelocity(event.velocityX, progress, width));
        return;
      }
      dragX.set(withSpring(0, { ...SETTLE_SPRING, velocity: event.velocityX }));
    });

  const tap = Gesture.Tap()
    .maxDistance(10)
    .onEnd((event, success) => {
      if (!success) return;
      scheduleOnRN(onTap, frontSlot(position.get(), count), { x: event.x - SPREAD, y: event.y - LIFT, width });
    });

  return (
    <GestureDetector gesture={Gesture.Race(pan, tap)}>
      <View
        collapsable={false}
        accessible
        accessibilityRole="adjustable"
        accessibilityState={{ busy }}
        accessibilityLabel={label(front)}
        accessibilityValue={{ text: t("mobile.chat.imageViewer.position", { current: front + 1, total: count }) }}
        accessibilityActions={[{ name: "activate" }, { name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={(event) => {
          const action = event.nativeEvent.actionName;
          if (action === "activate") onTap(front, null);
          else if (action === "increment") scheduleOnUI(throwFront, mirror, 0, 0);
          else scheduleOnUI(bringBack);
        }}
        style={{ width: width + SPREAD * 2, height: STACK_CARD_HEIGHT + LIFT * 2 }}
      >
        {keys.map((key, slot) => (
          <StackCard
            key={key}
            id={key}
            slot={slot}
            count={count}
            width={width}
            reduced={reduced}
            mirror={mirror}
            motion={motion}
            hiddenSource={hiddenSource}
          >
            {children}
          </StackCard>
        ))}
      </View>
    </GestureDetector>
  );
}

function StackCard({
  id,
  slot,
  count,
  width,
  reduced,
  mirror,
  motion,
  hiddenSource,
  children,
}: {
  id: string;
  slot: number;
  count: number;
  width: number;
  reduced: boolean;
  mirror: number;
  motion: StackMotion;
  hiddenSource: SharedValue<string | null>;
  children: (slot: number, held: boolean) => ReactNode;
}) {
  const [held, setHeld] = useState(() => stackCardHoldsPicture(stackDepth(slot, motion.position.get(), count), count));
  useAnimatedReaction(
    () => stackCardHoldsPicture(stackDepth(slot, motion.position.get(), count), count),
    (next, previous) => {
      if (next !== previous) scheduleOnRN(setHeld, next);
    },
  );
  const poseStyle = useAnimatedStyle(() => {
    const position = motion.position.get();
    const depth = stackDepth(slot, position, count);
    const pose = stackPose(depth, count, width, motion.direction.get(), !reduced, mirror);
    const drag = depth < 0.001 || depth > count - 0.001 ? dragPose(motion.dragX.get(), width) : { x: 0, rotate: 0 };
    const hidden = hiddenSource.get() === id;
    return {
      opacity: hidden ? 0 : pose.opacity,
      zIndex: pose.zIndex,
      transform: [
        { translateX: pose.x + drag.x },
        { translateY: pose.y },
        { rotate: `${pose.rotate + drag.rotate}deg` },
        { scale: pose.scale },
      ],
    };
  });

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        {
          position: "absolute",
          left: SPREAD,
          top: LIFT,
          width,
          height: STACK_CARD_HEIGHT,
          borderRadius: FRAME_RADIUS,
          borderCurve: "continuous",
          boxShadow: held ? "0 4px 16px rgba(0, 0, 0, 0.22)" : undefined,
        },
        poseStyle,
      ]}
    >
      {children(slot, held)}
    </Animated.View>
  );
}

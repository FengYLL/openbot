import { createContext, type PropsWithChildren, useContext, useEffect, useRef, useState } from "react";
import type { LayoutChangeEvent } from "react-native";
import { View } from "react-native";
import Animated, {
  Easing,
  interpolate,
  ReduceMotion,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { isAndroid } from "@/shared/lib/platform";
import { useKeptOpen } from "./use-kept-open";

const OPEN = { duration: 280, easing: Easing.bezier(0.23, 1, 0.32, 1), reduceMotion: ReduceMotion.System };
const CLOSE = { duration: 200, easing: Easing.bezier(0.32, 0.08, 0.24, 1), reduceMotion: ReduceMotion.System };
const NATURAL_HEIGHT = -1;
const ROWS_BELOW_LAG_FRAMES = isAndroid ? 2 : 1;
const STAGGER_MS = 24;
const STAGGER_ITEMS = 8;
const CONTENT_CLIP = { overflow: "scroll", flexShrink: 0 } as const;

export const FoldToggleContext = createContext<(() => void) | null>(null);

export function useChatFold(key: string, initial: boolean, onChange?: (open: boolean) => void) {
  const [open, setOpen] = useKeptOpen(key, initial);
  const holdPosition = useContext(FoldToggleContext);
  const toggle = () => {
    holdPosition?.();
    onChange?.(!open);
    setOpen(!open);
  };
  return { open, toggle };
}

interface FoldProgress {
  shown: SharedValue<number>;
  opening: SharedValue<boolean>;
}

const FoldProgressContext = createContext<FoldProgress | null>(null);

function heightStyle(height: number) {
  "worklet";
  return { height: height < 0 ? ("auto" as const) : height };
}

export function ChatFoldPanel({ open, className, children }: PropsWithChildren<{ open: boolean; className?: string }>) {
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  const height = useSharedValue(open ? NATURAL_HEIGHT : 0);
  const revealed = useSharedValue(open ? NATURAL_HEIGHT : 0);
  const shown = useSharedValue(open ? 1 : 0);
  const opening = useSharedValue(open);
  const [progress] = useState<FoldProgress>({ shown, opening });
  const contentHeight = useRef(0);
  const settledOpen = useRef(open);
  const awaitsContent = useRef(false);

  const unfold = () => {
    awaitsContent.current = false;
    opening.set(true);
    shown.set(withTiming(1, OPEN));
    height.set(
      withTiming(contentHeight.current, OPEN, (finished) => {
        if (finished) height.set(NATURAL_HEIGHT);
      }),
    );
  };
  const fold = () => {
    awaitsContent.current = false;
    opening.set(false);
    shown.set(withTiming(0, CLOSE));
    if (contentHeight.current > 0) {
      const natural = contentHeight.current;
      height.modify((current) => {
        "worklet";
        return current < 0 ? natural : current;
      });
    }
    height.set(withTiming(0, CLOSE));
  };
  const act = useRef({ unfold, fold });
  act.current = { unfold, fold };
  useEffect(() => {
    if (settledOpen.current === open) return;
    settledOpen.current = open;
    if (!open) act.current.fold();
    else if (contentHeight.current > 0) act.current.unfold();
    else awaitsContent.current = true;
  }, [open]);

  useAnimatedReaction(
    () => height.get(),
    (next, previous) => {
      if (previous === null || next === previous) return;
      const follow = (frames: number) => {
        requestAnimationFrame(() => {
          if (frames > 1) follow(frames - 1);
          else revealed.set(next);
        });
      };
      follow(ROWS_BELOW_LAG_FRAMES);
    },
  );
  const spaceStyle = useAnimatedStyle(() => heightStyle(height.get()));
  const revealStyle = useAnimatedStyle(() => heightStyle(revealed.get()));

  const onContentLayout = (event: LayoutChangeEvent) => {
    contentHeight.current = event.nativeEvent.layout.height;
    if (awaitsContent.current && contentHeight.current > 0) unfold();
  };

  return (
    <Animated.View
      style={[{ alignSelf: "stretch" }, spaceStyle]}
      pointerEvents={open ? "auto" : "none"}
      accessibilityElementsHidden={!open}
      importantForAccessibility={open ? "auto" : "no-hide-descendants"}
    >
      <Animated.View style={[CONTENT_CLIP, revealStyle]}>
        {mounted ? (
          <View className={className} style={{ flexShrink: 0 }} onLayout={onContentLayout}>
            <FoldProgressContext value={progress}>{children}</FoldProgressContext>
          </View>
        ) : null}
      </Animated.View>
    </Animated.View>
  );
}

function FoldItemBody({ index, progress, children }: PropsWithChildren<{ index: number; progress: FoldProgress }>) {
  const start = (Math.min(index, STAGGER_ITEMS) * STAGGER_MS) / OPEN.duration;
  const style = useAnimatedStyle(() => {
    const value = progress.shown.get();
    const shown = progress.opening.get() ? interpolate(value, [start, 1], [0, 1], "clamp") : value;
    return { opacity: shown, transform: [{ translateY: -4 * (1 - shown) }] };
  });
  return <Animated.View style={style}>{children}</Animated.View>;
}

export function ChatFoldItem({ index = 0, children }: PropsWithChildren<{ index?: number }>) {
  const progress = useContext(FoldProgressContext);
  if (!progress) return children;
  return (
    <FoldItemBody index={index} progress={progress}>
      {children}
    </FoldItemBody>
  );
}

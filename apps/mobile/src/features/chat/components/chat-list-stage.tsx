import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";

const SETTLE_FRAMES = 6;

interface Stage {
  key: string;
  filled: boolean;
  content: ReactNode;
}

export function ChatListStage({
  placementKey,
  filled,
  placed,
  children,
}: {
  placementKey: string;
  filled: boolean;
  placed: boolean;
  children: ReactNode;
}) {
  const shown = useRef<Stage | null>(null);
  const [settledKey, setSettledKey] = useState(placementKey);
  const settled = settledKey === placementKey;
  const last = shown.current;
  const leaving = !settled && last?.filled && last.key !== placementKey ? last : null;
  useLayoutEffect(() => {
    if (!leaving) shown.current = { key: placementKey, filled, content: children };
  });
  useEffect(() => {
    if (settled || !placed) return;
    let framesLeft = SETTLE_FRAMES;
    let frame = requestAnimationFrame(function wait() {
      framesLeft -= 1;
      if (framesLeft > 0) frame = requestAnimationFrame(wait);
      else setSettledKey(placementKey);
    });
    return () => cancelAnimationFrame(frame);
  }, [settled, placed, placementKey]);
  return (
    <>
      {leaving ? (
        <View key={leaving.key} pointerEvents="none" style={StyleSheet.absoluteFill}>
          {leaving.content}
        </View>
      ) : null}
      <View key={placementKey} style={leaving ? styles.waiting : styles.stage}>
        {children}
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  stage: { flex: 1 },
  waiting: { flex: 1, opacity: 0 },
});

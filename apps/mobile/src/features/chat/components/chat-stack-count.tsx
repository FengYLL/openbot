import { Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import { Pressable } from "react-native";
import { haptics } from "@/shared/lib/haptics";
import type { OpenBotIcon } from "@/shared/ui/icons";

const ACTION_ICON_INSET = 11;

export function ChatStackCount({
  icon: Icon,
  label,
  alignment,
  disabled,
  onPress,
}: {
  icon: OpenBotIcon;
  label: string;
  alignment: "left" | "right";
  disabled: boolean;
  onPress: () => void;
}) {
  const muted = useThemeColor("muted");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={8}
      className={`flex-row items-center gap-1 ${alignment === "right" ? "self-end" : "self-start"}`}
      style={({ pressed }) => ({
        opacity: pressed ? 0.55 : 1,
        paddingLeft: alignment === "right" ? 0 : ACTION_ICON_INSET,
        paddingRight: alignment === "right" ? ACTION_ICON_INSET : 0,
      })}
      onPress={() => {
        void haptics.selection();
        onPress();
      }}
    >
      <Icon size={14} color={String(muted)} />
      <Typography.Paragraph type="body-xs" className="text-muted">
        {label}
      </Typography.Paragraph>
    </Pressable>
  );
}

import type { MobileTextKey } from "@openbot/i18n/mobile";
import { THREAD_ARCHIVE_DAYS, type ThreadArchiveDays, threadsOlderThan } from "@openbot/team-client/agent-tasks";
import { Stack } from "expo-router";
import { useThemeColor } from "heroui-native/hooks";
import { useLayoutEffect, useMemo, useRef } from "react";
import { View } from "react-native";
import { useUniwind } from "uniwind";
import { AndroidStackNavigationButton } from "@/shared/components/android-header-button";
import { type MenuAction, MenuView } from "@/shared/components/menu-view";
import { toolbarMenuItems } from "@/shared/components/toolbar-menu-items";
import { useChromeGlass } from "@/shared/lib/chrome-glass";
import { haptics } from "@/shared/lib/haptics";
import { isAndroid } from "@/shared/lib/platform";
import { useText } from "@/shared/lib/text";
import { Archive, Plus } from "@/shared/ui/icons";

const AGE_LABEL = {
  1: "mobile.server.threads.archiveFinished.day",
  3: "mobile.server.threads.archiveFinished.threeDays",
  7: "mobile.server.threads.archiveFinished.week",
  0: "mobile.server.threads.archiveFinished.all",
} as const satisfies Record<ThreadArchiveDays, MobileTextKey>;

export interface ThreadArchiveHeaderProps {
  finished: readonly { id: string; updatedAt: string }[];
  canStart: boolean;
  onNew: () => void;
  onArchive: (taskIds: string[]) => void;
}

export function ThreadArchiveHeader({ finished, canStart, onNew, onArchive }: ThreadArchiveHeaderProps) {
  const { t, format } = useText();
  const { theme } = useUniwind();
  const foreground = String(useThemeColor("foreground"));
  const glass = useChromeGlass({ shadow: false });
  const title = t("mobile.server.threads.archiveFinished.title");
  const newLabel = t("mobile.server.threads.new");
  const actions = useMemo<MenuAction[]>(
    () =>
      THREAD_ARCHIVE_DAYS.map((days) => {
        const count = threadsOlderThan(finished, days).length;
        return {
          id: String(days),
          title: `${t(AGE_LABEL[days])} · ${format.number(count)}`,
          attributes: { disabled: count === 0 },
        };
      }),
    [finished, format, t],
  );
  const archive = (id: string) => {
    const days = THREAD_ARCHIVE_DAYS.find((entry) => String(entry) === id);
    if (days === undefined) return;
    void haptics.impact("light");
    onArchive(threadsOlderThan(finished, days).map((thread) => thread.id));
  };
  const latest = useRef({ archive, onNew });
  useLayoutEffect(() => {
    latest.current = { archive, onNew };
  });
  const androidOptions = useMemo(
    () => ({
      headerRight: () => (
        <View className="flex-row items-center">
          <MenuView
            title={title}
            colorScheme={theme === "dark" ? "dark" : "light"}
            actions={actions}
            onPressAction={({ nativeEvent }) => latest.current.archive(nativeEvent.event)}
          >
            <View
              accessible
              accessibilityRole="button"
              accessibilityLabel={title}
              className="size-12 items-center justify-center"
            >
              <View className="size-10 items-center justify-center overflow-hidden rounded-full" style={glass}>
                <Archive color={foreground} size={22} />
              </View>
            </View>
          </MenuView>
          {canStart ? (
            <AndroidStackNavigationButton
              glass
              icon={Plus}
              accessibilityLabel={newLabel}
              onPress={() => latest.current.onNew()}
            />
          ) : null}
        </View>
      ),
    }),
    [actions, canStart, foreground, glass, newLabel, theme, title],
  );
  if (isAndroid) return <Stack.Screen options={androidOptions} />;
  return (
    <Stack.Toolbar placement="right">
      <Stack.Toolbar.Menu icon="archivebox" accessibilityLabel={title} title={title}>
        {toolbarMenuItems(actions, archive)}
      </Stack.Toolbar.Menu>
      <Stack.Toolbar.Button icon="plus" accessibilityLabel={newLabel} hidden={!canStart} onPress={onNew} />
    </Stack.Toolbar>
  );
}

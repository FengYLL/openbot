import { GITHUB_MARK_PATH } from "@openbot/brand/connector-mark-shape";
import { Image } from "expo-image";
import { memo, useState } from "react";
import { type ColorValue, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { Link as LinkIcon, Phone as PhoneIcon } from "@/shared/ui/icons";

const missingFavicons = new Set<string>();
const GITHUB_MARK_HOSTS = new Set(["github.com", "www.github.com", "gist.github.com"]);

function showsGitHubMark(url: string): boolean {
  const { protocol, hostname } = new URL(url);
  return (protocol === "https:" || protocol === "http:") && GITHUB_MARK_HOSTS.has(hostname);
}

function faviconUrl(url: string): string | null {
  const { protocol, origin } = new URL(url);
  return protocol === "https:" || protocol === "http:" ? `${origin}/favicon.ico` : null;
}

export const ChatLinkIcon = memo(function ChatLinkIcon({
  url,
  favicon: showFavicon,
  color,
  compact,
}: {
  url: string;
  favicon: boolean;
  color: ColorValue | undefined;
  compact: boolean;
}) {
  const size = compact ? 12 : 14;
  const githubMark = showFavicon && showsGitHubMark(url);
  const favicon = showFavicon && !githubMark ? faviconUrl(url) : null;
  const [loaded, setLoaded] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const shown = favicon !== null && favicon !== failed && !missingFavicons.has(favicon);

  return (
    <View
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={{ width: size, height: size }}
    >
      {githubMark ? (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path d={GITHUB_MARK_PATH} fill={String(color)} />
        </Svg>
      ) : shown && loaded === favicon ? null : url.startsWith("tel:") ? (
        <PhoneIcon color={String(color)} size={size} />
      ) : (
        <LinkIcon color={String(color)} size={size} />
      )}
      {shown ? (
        <Image
          source={{ uri: favicon }}
          contentFit="contain"
          style={{ position: "absolute", width: size, height: size, borderRadius: 2 }}
          onLoad={() => setLoaded(favicon)}
          onError={() => {
            missingFavicons.add(favicon);
            setFailed(favicon);
          }}
        />
      ) : null}
    </View>
  );
});

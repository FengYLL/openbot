import type { AttachmentSummary } from "@openbot/contracts/ipc";
import { Image } from "expo-image";
import { router } from "expo-router";
import { Skeleton } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import { useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import Animated from "react-native-reanimated";
import { longPressDelay } from "@/shared/lib/platform";
import { useText } from "@/shared/lib/text";
import { ImageOff, Images } from "@/shared/ui/icons";
import { FILL, FRAME_RADIUS } from "../model/attachment-frame";
import { sameShape } from "../model/image-dimensions";
import type { GalleryTile } from "../model/image-gallery-layout";
import { storeImageGallery } from "../model/image-gallery-store";
import { rememberImageDimensions, thumbhashPlaceholder, useAttachmentFile } from "./attachment-preview";
import { ChatCardStack } from "./chat-card-stack";
import { isViewableImage, useChatImageSource } from "./chat-image-viewer";
import { ChatStackCount } from "./chat-stack-count";
import { UPLOAD_BLUR_RADIUS, useUploadReveal } from "./upload-progress";

const TILE_RADIUS = 10;

export function ChatImageGallery({
  attachments,
  uploads,
  serverId,
  alignment,
}: {
  attachments: readonly AttachmentSummary[];
  uploads?: readonly (number | undefined)[];
  serverId: string;
  alignment: "left" | "right";
}) {
  const { t } = useText();
  const viewer = useChatImageSource(null, 0);
  const retries = useRef(new Map<number, () => boolean>());

  function openSlot(slot: number) {
    const attachment = attachments[slot];
    if (!attachment || !isViewableImage(attachment) || retries.current.get(slot)?.()) return;
    viewer.open?.(attachment);
  }

  return (
    <View className="gap-1">
      <ChatCardStack
        keys={attachments.map((attachment) => attachment.id)}
        alignment={alignment}
        busy={uploads !== undefined}
        label={(slot) => t("mobile.chat.attachment.preview", { name: attachments[slot]?.name ?? "" })}
        hiddenSource={viewer.hiddenSource}
        onTap={openSlot}
      >
        {(slot, held) => {
          const attachment = attachments[slot];
          return attachment ? (
            <ImageCard
              attachment={attachment}
              serverId={serverId}
              slot={slot}
              held={held}
              upload={uploads?.[slot]}
              retries={retries.current}
            />
          ) : null;
        }}
      </ChatCardStack>
      <ChatStackCount
        icon={Images}
        alignment={alignment}
        disabled={!attachments.every(isViewableImage)}
        label={t("mobile.chat.imageGallery.count", { count: attachments.length })}
        onPress={() => {
          const galleryId = storeImageGallery({ serverId, kind: "images", images: attachments });
          router.push({ pathname: "/image-gallery/[galleryId]", params: { galleryId } });
        }}
      />
    </View>
  );
}

function ImageCard({
  attachment,
  serverId,
  slot,
  held,
  upload,
  retries,
}: {
  attachment: AttachmentSummary;
  serverId: string;
  slot: number;
  held: boolean;
  upload?: number;
  retries: Map<number, () => boolean>;
}) {
  const muted = useThemeColor("muted");
  const { localUri, uri, dimensions, query } = useAttachmentFile(serverId, attachment, held, false, true);
  const [loaded, setLoaded] = useState(false);
  if (!held && loaded) setLoaded(false);
  const [imageFailed, setImageFailed] = useState(false);
  const source = useChatImageSource(isViewableImage(attachment) ? attachment.id : null, FRAME_RADIUS);
  const failed = Boolean(query.error) || imageFailed;
  const { shownUpload, revealStyle } = useUploadReveal(upload);
  useEffect(() => {
    retries.set(slot, () => {
      if (!failed) return false;
      setImageFailed(false);
      void query.refetch();
      return true;
    });
    return () => {
      retries.delete(slot);
    };
  });

  return (
    <Animated.View
      ref={source.origin}
      collapsable={false}
      className="bg-control"
      style={{ ...FILL, borderRadius: FRAME_RADIUS, borderCurve: "continuous", overflow: "hidden" }}
    >
      {failed ? (
        <View className="items-center justify-center" style={FILL}>
          <ImageOff size={22} color={String(muted)} />
        </View>
      ) : held ? (
        <>
          <Skeleton isLoading={!loaded} className="rounded-none" style={FILL} />
          {shownUpload !== undefined && uri ? (
            <Image
              source={uri}
              blurRadius={UPLOAD_BLUR_RADIUS}
              transition={0}
              contentFit="cover"
              accessible={false}
              style={FILL}
            />
          ) : null}
          <Animated.View style={[FILL, revealStyle]}>
            <Image
              source={uri}
              placeholder={thumbhashPlaceholder(attachment)}
              placeholderContentFit="cover"
              transition={localUri ? 0 : 220}
              contentFit="cover"
              accessible={false}
              style={FILL}
              onLoad={({ source: decoded }) => {
                setLoaded(true);
                if (decoded.width <= 0 || decoded.height <= 0) return;
                const size = { width: decoded.width, height: decoded.height };
                if (dimensions && sameShape(dimensions, size)) return;
                rememberImageDimensions(attachment.id, size);
              }}
              onError={() => setImageFailed(true)}
            />
          </Animated.View>
        </>
      ) : null}
    </Animated.View>
  );
}

export function ChatGalleryTile({
  attachment,
  serverId,
  tile,
  onLongPress,
}: {
  attachment: AttachmentSummary;
  serverId: string;
  tile: GalleryTile;
  onLongPress?: () => void;
}) {
  const { t } = useText();
  const muted = useThemeColor("muted");
  const { pending, localUri, uri, dimensions, query } = useAttachmentFile(serverId, attachment, true, false, true);
  const [loaded, setLoaded] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  const source = useChatImageSource(attachment.id, TILE_RADIUS);
  const failed = Boolean(query.error) || imageFailed;

  return (
    <Animated.View
      ref={source.origin}
      collapsable={false}
      style={[
        {
          position: "absolute",
          left: tile.left,
          top: tile.top,
          width: tile.width,
          height: tile.height,
          borderRadius: TILE_RADIUS,
          borderCurve: "continuous",
          overflow: "hidden",
        },
        source.hiddenStyle,
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={
          failed
            ? t("mobile.chat.attachment.retryImage")
            : t("mobile.chat.attachment.preview", { name: attachment.name })
        }
        accessibilityState={{ disabled: pending || (!uri && !failed), busy: !failed && !loaded }}
        disabled={!onLongPress && (pending || (!uri && !failed))}
        onPress={() => {
          if (pending || (!uri && !failed)) return;
          if (!failed) {
            source.open?.(attachment);
            return;
          }
          setImageFailed(false);
          void query.refetch();
        }}
        delayLongPress={longPressDelay}
        onLongPress={onLongPress}
        style={FILL}
      >
        {failed ? (
          <View className="items-center justify-center bg-control" style={FILL}>
            <ImageOff size={22} color={String(muted)} />
          </View>
        ) : (
          <>
            <Skeleton isLoading={!loaded} className="rounded-none" style={FILL} />
            <Image
              source={uri}
              placeholder={thumbhashPlaceholder(attachment)}
              placeholderContentFit="cover"
              transition={localUri ? 0 : 220}
              contentFit="cover"
              accessible={false}
              style={FILL}
              onLoad={({ source: decoded }) => {
                setLoaded(true);
                if (decoded.width <= 0 || decoded.height <= 0) return;
                const size = { width: decoded.width, height: decoded.height };
                if (dimensions && sameShape(dimensions, size)) return;
                rememberImageDimensions(attachment.id, size);
              }}
              onError={() => setImageFailed(true)}
            />
          </>
        )}
      </Pressable>
    </Animated.View>
  );
}

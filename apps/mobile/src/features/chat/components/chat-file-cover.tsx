import type { AttachmentSummary } from "@openbot/contracts/ipc";
import { Typography } from "heroui-native";
import { useThemeColor } from "heroui-native/hooks";
import { type ReactNode, useState } from "react";
import { Pressable, View } from "react-native";
import Animated, { type AnimatedRef, useAnimatedRef } from "react-native-reanimated";
import { useText } from "@/shared/lib/text";
import { END_X } from "@/shared/lib/text-direction";
import { Download, Play, RotateCw, X } from "@/shared/ui/icons";
import { FILL } from "../model/attachment-frame";
import { playbackTime } from "../model/playback-time";
import { attachmentTypeLabel } from "./attachment-preview";
import type { CardPoint } from "./chat-card-stack";
import { CaptionScrim, FilePage } from "./file-cover-art";
import { chatVideo } from "./optional-chat-video";
import { TransferRing } from "./upload-progress";
import { type FileTransfer, fileTransferDetail, isStackVideo, useFileTransfer } from "./use-file-transfer";

type VideoPoster = import("./chat-video.native").VideoPoster;

export interface PlayedVideo {
  attachment: AttachmentSummary;
  uri: string;
  poster: VideoPoster | null;
  origin: AnimatedRef;
}

const BIG_CONTROL = 56;
const TILE_CONTROL = 44;
const RING_INSET = 4;
const CHIP = 32;
const CHIP_RING = 28;
const CHIP_INSET = 10;
const TOUCH_SLOP = 8;
const PLAY_OFFSET = { transform: [{ translateX: 1.5 }] };
const TABULAR = { fontVariant: ["tabular-nums" as const] };

export function touchesFileControl(attachment: AttachmentSummary, point: CardPoint, height: number): boolean {
  if (isStackVideo(attachment)) {
    const reach = BIG_CONTROL / 2 + TOUCH_SLOP;
    return Math.abs(point.x - point.width / 2) <= reach && Math.abs(point.y - height / 2) <= reach;
  }
  const reach = CHIP_INSET + CHIP + TOUCH_SLOP;
  const fromEnd = END_X === 1 ? point.width - point.x : point.x;
  return fromEnd <= reach && point.y <= reach;
}

export function useFileCover(
  serverId: string,
  attachment: AttachmentSummary,
  { automatic, upload, onPlay }: { automatic: boolean; upload?: number; onPlay: (video: PlayedVideo) => void },
) {
  const transfer = useFileTransfer(serverId, attachment, { automatic, upload });
  const origin = useAnimatedRef();
  const [poster, setPoster] = useState<VideoPoster | null>(null);
  return {
    transfer,
    origin,
    poster,
    setPoster,
    open: () => transfer.open((uri) => onPlay({ attachment, uri, poster, origin })),
  };
}

function ControlIcon({ transfer, size, color }: { transfer: FileTransfer; size: number; color: string }) {
  const big = size > CHIP;
  const icon = big ? Math.round(size * 0.43) : 18;
  const { state, progress, upload, video } = transfer;
  if (state === "loading" || state === "uploading")
    return (
      <TransferRing
        progress={state === "uploading" ? upload : progress}
        size={big ? size - RING_INSET * 2 : CHIP_RING}
        color={color}
      >
        {state === "loading" ? <X size={big ? Math.round(size / 3) : 13} color={color} /> : null}
      </TransferRing>
    );
  if (state === "stopped") return <RotateCw size={icon} color={color} />;
  if (state === "remote") return <Download size={icon} color={color} />;
  return video && state === "ready" ? (
    <Play size={Math.round(size * 0.46)} color={color} fill={color} style={PLAY_OFFSET} />
  ) : null;
}

const showsControl = ({ state, video }: FileTransfer) =>
  state !== "desktop" && state !== "unsent" && (video || state !== "ready");

export function FileCover({
  serverId,
  attachment,
  cover,
  radius,
  pageHeight,
  tile = false,
}: {
  serverId: string;
  attachment: AttachmentSummary;
  cover: ReturnType<typeof useFileCover>;
  radius: number;
  pageHeight: number;
  tile?: boolean;
}) {
  const text = useText();
  const { t, format } = text;
  const foreground = String(useThemeColor("foreground"));
  const { transfer, poster, setPoster, origin } = cover;
  const pictured = poster !== null;
  const controlSize = tile ? TILE_CONTROL : BIG_CONTROL;
  const time = poster?.duration ? playbackTime(poster.duration, format) : null;
  const detail = fileTransferDetail(attachment, transfer, time, text);
  const control = (children: ReactNode) =>
    tile && transfer.state === "loading" ? (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("mobile.chat.fileGallery.cancelDownload", { name: attachment.name })}
        hitSlop={TOUCH_SLOP}
        onPress={transfer.cancel}
      >
        {children}
      </Pressable>
    ) : (
      <View pointerEvents="none">{children}</View>
    );
  const caption = (
    <>
      <Typography.Paragraph
        type="body-sm"
        numberOfLines={tile && transfer.video ? 1 : 2}
        className={`font-semibold ${pictured ? "text-white" : "text-foreground"}`}
      >
        {attachment.name}
      </Typography.Paragraph>
      <Typography.Paragraph
        type="body-xs"
        numberOfLines={transfer.state === "stopped" ? 2 : 1}
        className={pictured ? "text-white/85" : "text-muted"}
        style={TABULAR}
      >
        {detail}
      </Typography.Paragraph>
    </>
  );

  return (
    <Animated.View
      ref={origin}
      collapsable={false}
      pointerEvents="box-none"
      className="bg-control"
      style={{ ...FILL, borderRadius: radius, borderCurve: "continuous", overflow: "hidden" }}
    >
      {transfer.video ? (
        <>
          {chatVideo ? (
            <chatVideo.VideoCoverPoster
              posterKey={`${serverId}:${attachment.id}`}
              uri={transfer.uri}
              onPoster={setPoster}
            />
          ) : null}
          <View pointerEvents="none" className="absolute inset-x-0 bottom-0 gap-0.5 px-3 pt-9 pb-3">
            {pictured ? <CaptionScrim /> : null}
            {caption}
          </View>
          <View pointerEvents="box-none" className="items-center justify-center" style={FILL}>
            {showsControl(transfer)
              ? control(
                  <View
                    className="items-center justify-center rounded-full bg-black/50"
                    style={{ width: controlSize, height: controlSize }}
                  >
                    <ControlIcon transfer={transfer} size={controlSize} color="white" />
                  </View>,
                )
              : null}
          </View>
        </>
      ) : (
        <>
          <View pointerEvents="none" className="gap-0.5 p-3" style={FILL}>
            <View className="min-h-0 flex-1 items-center justify-center">
              <FilePage
                name={attachment.name}
                label={attachmentTypeLabel(attachment.name, attachment.mimeType, t)}
                height={pageHeight}
              />
            </View>
            {caption}
          </View>
          {showsControl(transfer) ? (
            <View pointerEvents="box-none" className="absolute" style={{ top: CHIP_INSET, right: CHIP_INSET }}>
              {control(
                <View
                  className="items-center justify-center rounded-full bg-control-active"
                  style={{ width: CHIP, height: CHIP }}
                >
                  <ControlIcon transfer={transfer} size={CHIP} color={foreground} />
                </View>,
              )}
            </View>
          ) : null}
        </>
      )}
    </Animated.View>
  );
}

import { requireOptionalNativeModule } from "expo";

export const chatVideo: typeof import("./chat-video.native") | null = requireOptionalNativeModule("ExpoVideo")
  ? require("./chat-video.native")
  : null;

import { NativeEventEmitter, NativeModules } from "react-native";
import { keepFilePacketsAsText } from "@/features/workspace/model/file-packets";

function loadWebRtc(): typeof import("react-native-webrtc") {
  new NativeEventEmitter(NativeModules.WebRTCModule).addListener("dataChannelReceiveMessage", keepFilePacketsAsText);
  return require("react-native-webrtc");
}

export const liveVoiceWebRtc: typeof import("react-native-webrtc") | null = NativeModules.WebRTCModule
  ? loadWebRtc()
  : null;

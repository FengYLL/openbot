import { type FileReferenceTone, fileReferenceTone } from "@openbot/brand/file-reference";
import { memo } from "react";
import { View } from "react-native";
import Svg, { Defs, G, LinearGradient, Path, Rect, Stop, Text as SvgText } from "react-native-svg";
import { useCSSVariable } from "uniwind";
import { APP_FONT } from "@/shared/lib/app-font";
import { FILL } from "../model/attachment-frame";
import { FILE_TONE_COLORS } from "../model/file-tone-colors";

const PAGE_WIDTH = 64;
const PAGE_HEIGHT = 82;
const PAGE = "M12 2h27l21 21v47a10 10 0 0 1-10 10H12A10 10 0 0 1 2 70V12A10 10 0 0 1 12 2z";
const FOLD = "M39 2v13a8 8 0 0 0 8 8h13z";
const GRID = "M14 30h36v24H14zM14 38h36M14 46h36M26 30v24M38 30v24";
const TEXT_LINES = [
  { y: 28, width: 36 },
  { y: 37, width: 36 },
  { y: 46, width: 24 },
];

const PageArt = ({ tone, color }: { tone: FileReferenceTone; color: string }) =>
  tone === "data" ? (
    <Path d={GRID} fill="none" stroke={color} strokeWidth={2.5} strokeLinejoin="round" />
  ) : (
    TEXT_LINES.map(({ y, width }) => <Rect key={y} x={14} y={y} width={width} height={4} rx={2} fill={color} />)
  );

export const FilePage = memo(function FilePage({
  name,
  label,
  height,
}: {
  name: string;
  label: string;
  height: number;
}) {
  const tone = fileReferenceTone(name);
  const [color, soft] = useCSSVariable(FILE_TONE_COLORS[tone]).map(String);
  return (
    <Svg
      width={(height * PAGE_WIDTH) / PAGE_HEIGHT}
      height={height}
      viewBox={`0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}`}
      accessible={false}
    >
      <Path d={PAGE} fill={soft} />
      <Path d={FOLD} fill={color} opacity={0.35} />
      <G opacity={0.55}>
        <PageArt tone={tone} color={color ?? "transparent"} />
      </G>
      <SvgText
        x={PAGE_WIDTH / 2}
        y={71}
        textAnchor="middle"
        fontFamily={APP_FONT}
        fontSize={label.length > 4 ? 10 : 12}
        fontWeight="700"
        fill={color}
      >
        {label}
      </SvgText>
    </Svg>
  );
});

export function CaptionScrim() {
  return (
    <View pointerEvents="none" style={FILL}>
      <Svg width="100%" height="100%" accessible={false}>
        <Defs>
          <LinearGradient id="file-cover-caption" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor="black" stopOpacity={0} />
            <Stop offset="0.45" stopColor="black" stopOpacity={0.5} />
            <Stop offset="1" stopColor="black" stopOpacity={0.78} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill="url(#file-cover-caption)" />
      </Svg>
    </View>
  );
}

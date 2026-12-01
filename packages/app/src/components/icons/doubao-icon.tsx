import Svg, { Path, Circle } from "react-native-svg";
import type { ProviderIconProps } from "@/components/provider-icons";

/** A neutral bean/chat mark for the Doubao CLI entry. */
export function DoubaoIcon({ size, color }: ProviderIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M20 11a8 8 0 0 1-8 8H5l-3 3v-8a8 8 0 1 1 18-3Z"
        stroke={color}
        strokeWidth={1.8}
        strokeLinejoin="round"
      />
      <Circle cx={9} cy={11} r={1} fill={color} />
      <Circle cx={15} cy={11} r={1} fill={color} />
      <Path d="M9 15c2 1 4 1 6-1" stroke={color} strokeWidth={1.5} strokeLinecap="round" />
    </Svg>
  );
}

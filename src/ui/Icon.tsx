// Small stroke-icon set drawn with react-native-svg (already a dependency), so icons render
// identically on web and native with no font loading. 24×24 grid, round caps.
import type { ReactNode } from 'react';
import Svg, { Circle, Line, Path, Polyline, Rect } from 'react-native-svg';

import { colors, ms } from './theme';

const ICONS = {
  mic: (
    <>
      <Rect x={9} y={2} width={6} height={12} rx={3} />
      <Path d="M5 10v1a7 7 0 0 0 14 0v-1" />
      <Line x1={12} y1={18} x2={12} y2={22} />
      <Line x1={8} y1={22} x2={16} y2={22} />
    </>
  ),
  check: <Polyline points="4 12.5 9.5 18 20 6.5" />,
  checkCircle: (
    <>
      <Circle cx={12} cy={12} r={10} />
      <Polyline points="7.5 12.5 10.5 15.5 16.5 9" />
    </>
  ),
  plus: (
    <>
      <Line x1={12} y1={5} x2={12} y2={19} />
      <Line x1={5} y1={12} x2={19} y2={12} />
    </>
  ),
  x: (
    <>
      <Line x1={6} y1={6} x2={18} y2={18} />
      <Line x1={18} y1={6} x2={6} y2={18} />
    </>
  ),
  undo: (
    <>
      <Polyline points="9 14 4 9 9 4" />
      <Path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
    </>
  ),
  receipt: (
    <>
      <Path d="M5 2h14v20l-2.5-1.8L14 22l-2-1.8L10 22l-2.5-1.8L5 22z" />
      <Line x1={9} y1={7} x2={15} y2={7} />
      <Line x1={9} y1={11} x2={15} y2={11} />
      <Line x1={9} y1={15} x2={13} y2={15} />
    </>
  ),
  cart: (
    <>
      <Circle cx={9} cy={20} r={1.5} />
      <Circle cx={18} cy={20} r={1.5} />
      <Path d="M2 3h3l2.6 12.2a1.5 1.5 0 0 0 1.5 1.2h8.6a1.5 1.5 0 0 0 1.5-1.1L21 7H6" />
    </>
  ),
  store: (
    <>
      <Path d="M3 9l1.5-5h15L21 9" />
      <Path d="M3 9a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0" />
      <Path d="M5 11.5V21h14v-9.5" />
      <Path d="M10 21v-5h4v5" />
    </>
  ),
  bag: (
    <>
      <Path d="M5 7h14l-1 14H6z" />
      <Path d="M9 10V6a3 3 0 0 1 6 0v4" />
    </>
  ),
  clock: (
    <>
      <Circle cx={12} cy={12} r={10} />
      <Polyline points="12 6.5 12 12 15.5 14" />
    </>
  ),
  search: (
    <>
      <Circle cx={11} cy={11} r={7} />
      <Line x1={16.5} y1={16.5} x2={21} y2={21} />
    </>
  ),
  logout: (
    <>
      <Path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <Polyline points="16 17 21 12 16 7" />
      <Line x1={21} y1={12} x2={9} y2={12} />
    </>
  ),
  chevronRight: <Polyline points="9 5 16 12 9 19" />,
  chevronLeft: <Polyline points="15 5 8 12 15 19" />,
  bills: (
    <>
      <Path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <Polyline points="14 2 14 8 20 8" />
      <Line x1={8} y1={13} x2={16} y2={13} />
      <Line x1={8} y1={17} x2={13} y2={17} />
    </>
  ),
  send: (
    <>
      <Path d="M22 2L11 13" />
      <Path d="M22 2l-7 20-4-9-9-4z" />
    </>
  ),
  trash: (
    <>
      <Polyline points="3 6 5 6 21 6" />
      <Path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
      <Path d="M10 11v6M14 11v6" />
      <Path d="M9 6V4h6v2" />
    </>
  ),
  alert: (
    <>
      <Path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
      <Line x1={12} y1={9} x2={12} y2={13} />
      <Line x1={12} y1={17} x2={12.01} y2={17} />
    </>
  ),
  help: (
    <>
      <Circle cx={12} cy={12} r={10} />
      <Path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3" />
      <Line x1={12} y1={17} x2={12.01} y2={17} />
    </>
  ),
  share: (
    <>
      <Circle cx={18} cy={5} r={3} />
      <Circle cx={6} cy={12} r={3} />
      <Circle cx={18} cy={19} r={3} />
      <Line x1={8.6} y1={13.5} x2={15.4} y2={17.5} />
      <Line x1={15.4} y1={6.5} x2={8.6} y2={10.5} />
    </>
  ),
  qr: (
    <>
      <Rect x={3} y={3} width={7} height={7} rx={1} />
      <Rect x={14} y={3} width={7} height={7} rx={1} />
      <Rect x={3} y={14} width={7} height={7} rx={1} />
      <Path d="M14 14h3v3h-3zM20 14v.01M14 20h.01M17 20h4v-3" />
    </>
  ),
  cash: (
    <>
      <Rect x={2} y={6} width={20} height={12} rx={2} />
      <Circle cx={12} cy={12} r={2.5} />
      <Path d="M6 12h.01M18 12h.01" />
    </>
  ),
  book: (
    <>
      <Path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5z" />
      <Path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5" />
    </>
  ),
  inbox: (
    <>
      <Polyline points="22 12 16 12 14 15 10 15 8 12 2 12" />
      <Path d="M5.5 5.1L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.5-6.9A2 2 0 0 0 16.7 4H7.3a2 2 0 0 0-1.8 1.1z" />
    </>
  ),
  user: (
    <>
      <Circle cx={12} cy={8} r={4} />
      <Path d="M4 21a8 8 0 0 1 16 0" />
    </>
  ),
  mapPin: (
    <>
      <Path d="M12 22s7-6.2 7-12a7 7 0 0 0-14 0c0 5.8 7 12 7 12z" />
      <Circle cx={12} cy={10} r={2.5} />
    </>
  ),
  sparkle: (
    <Path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z" />
  ),
  box: (
    <>
      <Path d="M3.5 7.5 12 3l8.5 4.5v9L12 21l-8.5-4.5z" />
      <Polyline points="3.5 7.5 12 12 20.5 7.5" />
      <Line x1={12} y1={12} x2={12} y2={21} />
    </>
  ),
  settings: (
    <>
      <Circle cx={12} cy={12} r={3} />
      <Path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </>
  ),
  camera: (
    <>
      <Path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
      <Circle cx={12} cy={13} r={4} />
    </>
  ),
  calendar: (
    <>
      <Rect x={3} y={4} width={18} height={18} rx={2} />
      <Line x1={16} y1={2} x2={16} y2={6} />
      <Line x1={8} y1={2} x2={8} y2={6} />
      <Line x1={3} y1={10} x2={21} y2={10} />
    </>
  ),
  truck: (
    <>
      <Rect x={1.5} y={5} width={13} height={11} rx={1.5} />
      <Path d="M14.5 9h4l3 3.5V16h-7z" />
      <Circle cx={6} cy={18} r={2} />
      <Circle cx={18} cy={18} r={2} />
    </>
  ),
  minus: <Line x1={5} y1={12} x2={19} y2={12} />,
  play: <Path d="M7 4.5v15l12-7.5z" />,
  stop: <Rect x={6} y={6} width={12} height={12} rx={2} />,
  arrowLeft: (
    <>
      <Line x1={19} y1={12} x2={5} y2={12} />
      <Polyline points="12 19 5 12 12 5" />
    </>
  ),
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof ICONS;

export interface IconProps {
  name: IconName;
  size?: number;
  color?: string;
  strokeWidth?: number;
}

export function Icon({ name, size = 24, color = colors.text, strokeWidth = 2.25 }: IconProps) {
  return (
    <Svg
      width={ms(size)}
      height={ms(size)}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      pointerEvents="none"
    >
      {ICONS[name]}
    </Svg>
  );
}

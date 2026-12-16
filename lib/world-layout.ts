import type { Country } from "@/types";

export interface WorldPoint {
  /** Horizontal position in world percentage (0..100 of the world track width) */
  x: number;
  /** Vertical position in viewport percentage (0..100 of the meadow height) */
  y: number;
}

export interface WorldLayout {
  /** Total world width as a percentage of viewport width (100 for <=4 countries, expands for 5+) */
  worldWidthVw: number;
  /** Whether horizontal scrolling / camera panning is active */
  isScrollable: boolean;
  /** Initial starting point for the chibi backpacker */
  startPoint: WorldPoint;
  /** Folder coordinates indexed by country ID */
  folderPositions: Record<string, WorldPoint>;
}

const SINGLE_SCREEN_MAX = 4;
const STEP_VW = 30;
const EDGE_PADDING_VW = 18;
const TRAIL_Y_WAVE = [39, 67, 43, 63];

export function computeWorldLayout(countries: Country[]): WorldLayout {
  const count = countries.length;

  if (count <= SINGLE_SCREEN_MAX) {
    const presets: Record<number, WorldPoint[]> = {
      0: [],
      1: [{ x: 64, y: 54 }],
      2: [
        { x: 26, y: 54 },
        { x: 74, y: 54 },
      ],
      3: [
        { x: 22, y: 42 },
        { x: 78, y: 44 },
        { x: 56, y: 74 },
      ],
      4: [
        { x: 22, y: 40 },
        { x: 76, y: 40 },
        { x: 25, y: 73 },
        { x: 74, y: 73 },
      ],
    };

    const coords = presets[count] ?? [];
    const folderPositions: Record<string, WorldPoint> = {};
    countries.forEach((country, idx) => {
      folderPositions[country.id] = coords[idx] ?? { x: 50, y: 54 };
    });

    return {
      worldWidthVw: 100,
      isScrollable: false,
      startPoint: { x: 50, y: 58 },
      folderPositions,
    };
  }

  // 5+ countries: auto-expand horizontally along an alternating meadow trail
  const worldWidthVw = EDGE_PADDING_VW * 2 + (count - 1) * STEP_VW;
  const folderPositions: Record<string, WorldPoint> = {};

  countries.forEach((country, idx) => {
    const xVw = EDGE_PADDING_VW + idx * STEP_VW;
    const xPct = (xVw / worldWidthVw) * 100;
    const yPct = TRAIL_Y_WAVE[idx % TRAIL_Y_WAVE.length];
    folderPositions[country.id] = {
      x: Number(xPct.toFixed(3)),
      y: yPct,
    };
  });

  // Start the chibi near the entrance of the first screen (around 12vw)
  const startXPct = Number(((Math.min(34, EDGE_PADDING_VW + STEP_VW * 0.5) / worldWidthVw) * 100).toFixed(3));

  return {
    worldWidthVw,
    isScrollable: true,
    startPoint: { x: startXPct, y: 56 },
    folderPositions,
  };
}

/** Compute where the chibi should stand beside a folder so he doesn't cover it */
export function getFolderStandPoint(folderPt: WorldPoint, worldWidthVw: number): WorldPoint {
  // Keep horizontal offset ~9vw in screen space regardless of total world width
  const offsetPct = (9.5 / Math.max(100, worldWidthVw)) * 100;
  const minEdge = (6 / Math.max(100, worldWidthVw)) * 100;
  const maxEdge = 100 - minEdge;
  const preferLeft = folderPt.x > 50;
  const x = preferLeft
    ? Math.max(minEdge, folderPt.x - offsetPct)
    : Math.min(maxEdge, folderPt.x + offsetPct);
  const y = Math.min(82, folderPt.y + 8);
  return { x, y };
}

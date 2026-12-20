import type { TankGeometry } from '../types';

interface Props {
  geometry: TankGeometry;
  waterHeightPercent: number | null;
  volumePercent: number | null;
  label: string;
}

export default function WaterTankGraphic({ geometry, waterHeightPercent, volumePercent, label }: Props) {
  const fillHeight = waterHeightPercent === null ? 0 : `${Math.max(0, Math.min(100, waterHeightPercent))}%`;
  const shapeClass = geometry === 'horizontal-cylinder'
    ? 'h-24 w-40 rounded-[2rem]'
    : geometry === 'vertical-cylinder'
      ? 'h-40 w-24 rounded-[3rem]'
      : 'h-40 w-32 rounded-xl';

  return (
    <div
      className={`relative overflow-hidden border-4 border-neutral-300 bg-neutral-100 dark:border-neutral-700 dark:bg-neutral-800 ${shapeClass}`}
      role="img"
      aria-label={volumePercent === null ? `${label}: calibration required` : `${label}: ${volumePercent.toFixed(1)} percent full`}
    >
      {waterHeightPercent !== null && (
        <div
          className="absolute inset-x-0 bottom-0 bg-sky-500/75 transition-[height] duration-500"
          style={{ height: fillHeight }}
        />
      )}
      {waterHeightPercent !== null && (
        <div className="absolute inset-x-0 bottom-0 h-2 bg-sky-400/80" style={{ bottom: fillHeight }} />
      )}
      <div className="absolute inset-0 flex items-center justify-center">
        <span className="rounded-lg bg-white/80 px-2 py-1 text-sm font-bold text-neutral-800 dark:bg-neutral-950/70 dark:text-neutral-100">
          {volumePercent === null ? '—' : `${volumePercent.toFixed(1)}%`}
        </span>
      </div>
    </div>
  );
}

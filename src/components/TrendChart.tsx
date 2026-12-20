import { useId } from 'react';
import { LineChart as LineChartIcon } from 'lucide-react';
import {
  Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis, type TooltipProps,
} from 'recharts';
import { formatIst, type ChartPoint } from '../lib/tankAnalytics';

/** Water-themed series colours shared by Dashboard and Analytics. */
export const CHART_COLORS = {
  volume: '#0891b2', // cyan-600
  percent: '#0284c7', // sky-600
  raw: '#2563eb', // blue-600
  battery: '#d97706', // amber-600
} as const;

/**
 * Time-scaled area chart for genuine readings. Expects data from `toChartSeries`, which
 * inserts null points at reading gaps; `connectNulls` is off so the line and fill break
 * there. Nothing is interpolated. Theme colours follow the surrounding text colour, so
 * light and dark mode work without reading the theme context.
 */
export function TrendChart({ data, format, color, label, emptyMessage, heightClass = 'h-72' }: {
  data: ChartPoint[];
  format: (value: number) => string;
  color: string;
  /** Series name shown in the tooltip, including the unit. */
  label: string;
  emptyMessage: string;
  heightClass?: string;
}) {
  const gradientId = `trend-fill-${useId().replace(/:/g, '')}`;
  const readings = data.filter((point) => point.value !== null).length;

  if (data.length === 0) {
    return (
      <div className={`mt-4 flex ${heightClass} flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-neutral-300 bg-neutral-50/60 px-5 text-center text-sm text-neutral-500 dark:border-neutral-700 dark:bg-neutral-800/30 dark:text-neutral-400`}>
        <LineChartIcon className="h-6 w-6 opacity-50" aria-hidden />
        <p className="max-w-md">{emptyMessage}</p>
      </div>
    );
  }

  return (
    <div
      className={`mt-4 ${heightClass} w-full min-w-0 text-neutral-500 dark:text-neutral-400`}
      role="img"
      aria-label={`${label} chart, ${readings} readings`}
    >
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity={0.32} />
              <stop offset="100%" stopColor={color} stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <CartesianGrid strokeDasharray="4 4" vertical={false} stroke="currentColor" strokeOpacity={0.18} />
          <XAxis
            dataKey="timestamp" type="number" scale="time" domain={['dataMin', 'dataMax']}
            tick={{ fontSize: 11, fill: 'currentColor' }} tickLine={false} axisLine={{ stroke: 'currentColor', strokeOpacity: 0.25 }}
            minTickGap={40} tickMargin={8}
            tickFormatter={(value: number) => formatIst(value).replace(/ \d{4},/, ',').replace(' IST', '')}
          />
          <YAxis
            tick={{ fontSize: 11, fill: 'currentColor' }} tickLine={false} axisLine={false} width={64} tickMargin={4}
            tickFormatter={(value: number) => format(value)}
          />
          <Tooltip
            content={<ChartTooltip format={format} seriesLabel={label} color={color} />}
            cursor={{ stroke: color, strokeOpacity: 0.4, strokeDasharray: '3 3' }}
          />
          <Area
            type="linear" dataKey="value" name={label}
            stroke={color} strokeWidth={2.25} fill={`url(#${gradientId})`}
            connectNulls={false} isAnimationActive={false}
            dot={readings < 40 ? { r: 2.5, fill: color, strokeWidth: 0 } : false}
            activeDot={{ r: 5, fill: color, stroke: '#ffffff', strokeWidth: 2 }}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

function ChartTooltip({ active, payload, label: timestamp, format, seriesLabel, color }: TooltipProps<number, string> & {
  format: (value: number) => string;
  seriesLabel: string;
  color: string;
}) {
  if (!active || !payload?.length) return null;
  const value = payload[0]?.value;
  return (
    <div className="rounded-xl border border-neutral-200 bg-white/95 px-3 py-2 text-xs shadow-lg backdrop-blur dark:border-neutral-700 dark:bg-neutral-900/95">
      <p className="font-medium text-neutral-500 dark:text-neutral-400">{formatIst(Number(timestamp), true)}</p>
      <p className="mt-1 flex items-center gap-2 text-sm font-semibold text-neutral-900 dark:text-neutral-100">
        <span className="h-2.5 w-2.5 rounded-full" style={{ background: color }} aria-hidden />
        {value === null || value === undefined ? 'No reading (gap)' : format(Number(value))}
      </p>
      <p className="mt-0.5 text-neutral-500 dark:text-neutral-400">{seriesLabel}</p>
    </div>
  );
}

import { useTimeRange } from '../contexts/TimeRangeContext';
import { TIME_RANGE_SHORT_LABELS } from '../utils/timeRange';

import type { TimeRange } from '../types';

interface TimeRangeOption {
  value: TimeRange;
  label: string;
  description: string;
}

const timeRangeOptions: TimeRangeOption[] = [
  { value: '1d', label: TIME_RANGE_SHORT_LABELS['1d'], description: 'Today (intraday)' },
  { value: '7d', label: TIME_RANGE_SHORT_LABELS['7d'], description: 'Last 7 sessions' },
  { value: '30d', label: TIME_RANGE_SHORT_LABELS['30d'], description: 'Last 30 sessions' },
  { value: '90d', label: TIME_RANGE_SHORT_LABELS['90d'], description: 'Last 3 months (daily)' },
  { value: '180d', label: TIME_RANGE_SHORT_LABELS['180d'], description: 'Last 6 months (daily)' },
  { value: '365d', label: TIME_RANGE_SHORT_LABELS['365d'], description: 'Last 1 year (daily)' },
];

export function TimeRangeToggle() {
  const { timeRange, setTimeRange } = useTimeRange();

  return (
    <div className="flex items-center gap-0.5 sm:gap-2 bg-dark-800 rounded-lg p-1 border border-dark-700">
      {timeRangeOptions.map((option) => (
        <button
          key={option.value}
          onClick={() => { setTimeRange(option.value); }}
          className={`
            px-1.5 sm:px-3 py-1.5 text-xs sm:text-sm font-medium rounded-md transition-all duration-200
            ${timeRange === option.value
          ? 'bg-neon-blue text-dark-900 shadow-lg shadow-neon-blue/20'
          : 'text-gray-400 hover:text-white hover:bg-dark-700'
        }
          `}
          title={option.description}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

import { MARKET_OPEN_HOUR, MARKET_OPEN_MINUTE, getMarketCloseTime, getTimestampForET } from '@aipulse/shared';
import { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';

import { checkMarketOpen } from '../utils/format';
import { isMarketHoliday, subscribe } from '../utils/marketHolidayCache';

import type { ReactNode } from 'react';

interface MarketStatusContextType {
  isMarketOpen: boolean;
}

const MarketStatusContext = createContext<MarketStatusContextType | undefined>(undefined);

/**
 * Calculate the exact timestamp (ms since epoch) of the next market open or close transition.
 */
function getNextTransitionTimestamp(): number | null {
  const now = new Date();
  const timezone = 'America/New_York';

  // Current ET date/time
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: 'numeric',
    minute: 'numeric',
    hour12: false,
  });
  const parts = formatter.formatToParts(now);
  const year = parseInt(parts.find((p) => p.type === 'year')?.value || '0', 10);
  const month = parseInt(parts.find((p) => p.type === 'month')?.value || '0', 10);
  const day = parseInt(parts.find((p) => p.type === 'day')?.value || '0', 10);
  const hour = parseInt(parts.find((p) => p.type === 'hour')?.value || '0', 10);
  const minute = parseInt(parts.find((p) => p.type === 'minute')?.value || '0', 10);

  const timeDecimal = hour + minute / 60;
  const openDecimal = MARKET_OPEN_HOUR + MARKET_OPEN_MINUTE / 60;
  // The day's close: 4:00 PM ET, or 1:00 PM ET on an early-close day.
  const close = getMarketCloseTime(now);
  const closeDecimal = close.hour + close.minute / 60;

  // Day of week in ET
  const dayFormatter = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    weekday: 'short',
  });
  const dayName = dayFormatter.format(now);
  const dayMap: Record<string, number> = {
    Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 0,
  };
  const dayOfWeek = dayMap[dayName] ?? 0;
  const isWeekday = dayOfWeek >= 1 && dayOfWeek <= 5;
  const isHoliday = isMarketHoliday();
  const currentlyOpen = isWeekday && !isHoliday && timeDecimal >= openDecimal && timeDecimal < closeDecimal;

  let targetYear = year;
  let targetMonth = month;
  let targetDay = day;
  let targetHour: number;
  let targetMinute: number;

  if (currentlyOpen) {
    // Next transition: market close today (1:00 PM ET on early-close days)
    targetHour = close.hour;
    targetMinute = close.minute;
  } else if (isWeekday && !isHoliday && timeDecimal < openDecimal) {
    // Before open today
    targetHour = MARKET_OPEN_HOUR;
    targetMinute = MARKET_OPEN_MINUTE;
  } else {
    // After close or weekend — find next weekday
    let daysToAdd = 1;
    if (dayOfWeek === 5) {
      daysToAdd = 3; // Friday -> Monday
    } else if (dayOfWeek === 6) {
      daysToAdd = 2; // Saturday -> Monday
    }
    // Sunday (0) -> +1 to Monday, weekdays after close -> +1 to next day

    const nextDate = new Date(now);
    nextDate.setDate(nextDate.getDate() + daysToAdd);

    const nextDateFormatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    const nextParts = nextDateFormatter.formatToParts(nextDate);
    targetYear = parseInt(nextParts.find((p) => p.type === 'year')?.value || '0', 10);
    targetMonth = parseInt(nextParts.find((p) => p.type === 'month')?.value || '0', 10);
    targetDay = parseInt(nextParts.find((p) => p.type === 'day')?.value || '0', 10);

    targetHour = MARKET_OPEN_HOUR;
    targetMinute = MARKET_OPEN_MINUTE;
  }

  return getTimestampForET(targetYear, targetMonth, targetDay, targetHour, targetMinute).getTime();
}

export function MarketStatusProvider({ children }: { children: ReactNode }) {
  const [isOpen, setIsOpen] = useState(() => checkMarketOpen('NASDAQ'));
  const timeoutRef = useRef<NodeJS.Timeout | null>(null);

  const scheduleNext = useCallback(() => {
    const nextTs = getNextTransitionTimestamp();
    if (!nextTs) { return; }

    const delay = nextTs - Date.now();

    // If we somehow missed the transition (e.g., tab was backgrounded), update now and reschedule
    if (delay <= 0) {
      setIsOpen(checkMarketOpen('NASDAQ'));
      // Use a micro-delay to avoid infinite synchronous loops
      timeoutRef.current = setTimeout(() => {
        scheduleNext();
      }, 0);
      return;
    }

    timeoutRef.current = setTimeout(() => {
      setIsOpen(checkMarketOpen('NASDAQ'));
      scheduleNext();
    }, delay);
  }, []);

  useEffect(() => {
    scheduleNext();

    const unsubscribe = subscribe(() => {
      setIsOpen(checkMarketOpen('NASDAQ'));
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
      }
      scheduleNext();
    });

    // Safety net: when tab becomes visible, re-check and reschedule
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        setIsOpen(checkMarketOpen('NASDAQ'));
        if (timeoutRef.current) {
          clearTimeout(timeoutRef.current);
        }
        scheduleNext();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      unsubscribe();
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
      }
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [scheduleNext]);

  return (
    <MarketStatusContext.Provider value={{ isMarketOpen: isOpen }}>
      {children}
    </MarketStatusContext.Provider>
  );
}

export function useMarketStatus(): MarketStatusContextType {
  const context = useContext(MarketStatusContext);
  if (context === undefined) {
    throw new Error('useMarketStatus must be used within a MarketStatusProvider');
  }
  return context;
}

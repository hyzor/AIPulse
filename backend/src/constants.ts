export const TRACKED_STOCKS = [
  // AI / Semiconductor
  'NVDA', // NVIDIA - AI chips leader
  'AMD', // AMD - CPUs/GPUs
  'AVGO', // Broadcom - semiconductors
  'TSM', // TSMC - chip manufacturing
  'ASML', // ASML - lithography equipment
  'ARM', // ARM Holdings - chip architecture
  'MU', // Micron - AI memory/HBM
  'SNDK', // SanDisk - AI flash storage

  // AI Software / Tech
  'MSFT', // Microsoft - Azure AI, OpenAI
  'GOOGL', // Google - AI research, Gemini
  'META', // Meta - Llama AI, AI glasses
  'AMZN', // Amazon - AWS AI services
  'AAPL', // Apple - Apple Intelligence
  'ORCL', // Oracle - AI cloud, Autonomous DB
  'TSLA', // Tesla - AI/robotics, FSD
] as const;

export const STOCK_DISPLAY_NAMES: Record<string, string> = {
  NVDA: 'NVIDIA',
  AMD: 'AMD',
  AVGO: 'Broadcom',
  TSM: 'TSMC',
  ASML: 'ASML',
  ARM: 'ARM Holdings',
  MU: 'Micron',
  SNDK: 'SanDisk',
  MSFT: 'Microsoft',
  GOOGL: 'Alphabet',
  META: 'Meta',
  AMZN: 'Amazon',
  AAPL: 'Apple',
  ORCL: 'Oracle',
  TSLA: 'Tesla',
};

export type TrackedStock = (typeof TRACKED_STOCKS)[number];

/** True when `symbol` (case-insensitive) is one of the tracked stocks. */
export function isTrackedStock(symbol: string): symbol is TrackedStock {
  return (TRACKED_STOCKS as readonly string[]).includes(symbol.toUpperCase());
}

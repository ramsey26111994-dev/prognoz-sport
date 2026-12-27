export const SPORTSCORE_PROVIDER = "sportscore" as const;
export const SPORTSCORE_NAME = "SportScore" as const;
export const SPORTSCORE_ATTRIBUTION_TEXT = "Powered by SportScore" as const;
export const SPORTSCORE_ATTRIBUTION_URL = "https://sportscore.com/" as const;

export interface SportScoreAttribution {
  text: typeof SPORTSCORE_ATTRIBUTION_TEXT;
  url: typeof SPORTSCORE_ATTRIBUTION_URL;
}

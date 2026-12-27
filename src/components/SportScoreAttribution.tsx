import { SPORTSCORE_ATTRIBUTION_TEXT, SPORTSCORE_ATTRIBUTION_URL } from "@/lib/sportscoreAttribution";

/** Видимая ссылка, Required by the SportScore free attribution terms. */
export function SportScoreAttribution({ compact = false }: { compact?: boolean }) {
  return (
    <a
      href={SPORTSCORE_ATTRIBUTION_URL}
      target="_blank"
      rel="dofollow noreferrer"
      data-provider="sportscore"
      style={
        compact
          ? {
              display: "inline-flex",
              alignItems: "center",
              color: "#64748b",
              fontSize: 10,
              fontWeight: 600,
              lineHeight: 1.2,
              textDecoration: "underline",
              whiteSpace: "nowrap",
            }
          : {
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              padding: "6px 10px",
              borderRadius: 4,
              background: "#0a1e3d",
              color: "#fff",
              fontSize: 12,
              fontWeight: 600,
              lineHeight: 1.2,
              textDecoration: "none",
            }
      }
    >
      {SPORTSCORE_ATTRIBUTION_TEXT}
    </a>
  );
}

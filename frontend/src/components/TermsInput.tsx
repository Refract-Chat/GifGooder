import { useState } from "react";

const MAX_TERMS = 30;

/** Chip editor for search terms: Enter or comma adds, Backspace on empty removes the last. */
export function TermsInput({
  value,
  onChange,
  disabled,
  placeholder = "Add search terms…",
}: {
  value: string[];
  onChange: (terms: string[]) => void;
  disabled?: boolean;
  placeholder?: string;
}) {
  const [draft, setDraft] = useState("");

  const commit = (raw: string) => {
    const added = raw
      .split(",")
      .map((t) => t.trim().toLowerCase().replace(/\s+/g, " "))
      .filter(Boolean);
    if (added.length) onChange([...new Set([...value, ...added])].slice(0, MAX_TERMS));
    setDraft("");
  };

  return (
    <div className={`terms${disabled ? " terms-disabled" : ""}`}>
      {value.map((t) => (
        <span key={t} className="chip">
          {t}
          {!disabled && (
            <button type="button" aria-label={`Remove ${t}`} onClick={() => onChange(value.filter((x) => x !== t))}>
              ×
            </button>
          )}
        </span>
      ))}
      {!disabled && (
        <input
          value={draft}
          placeholder={value.length ? "" : placeholder}
          onChange={(e) => (e.target.value.includes(",") ? commit(e.target.value) : setDraft(e.target.value))}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commit(draft);
            } else if (e.key === "Backspace" && !draft && value.length) {
              onChange(value.slice(0, -1));
            }
          }}
          onBlur={() => commit(draft)}
        />
      )}
    </div>
  );
}

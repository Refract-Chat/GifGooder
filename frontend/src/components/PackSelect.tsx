/** A pack picker. With `allLabel` it also offers "no pack" as an empty value, for filters and suggestions. */
export function PackSelect({
  id,
  value,
  packs,
  onChange,
  disabled,
  allLabel,
}: {
  id?: string;
  value: string;
  packs: { id: string; name: string; nsfw?: boolean }[];
  onChange: (pack: string) => void;
  disabled?: boolean;
  allLabel?: string;
}) {
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
      {allLabel !== undefined && <option value="">{allLabel}</option>}
      {packs.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
          {p.nsfw ? " (NSFW)" : ""}
        </option>
      ))}
    </select>
  );
}

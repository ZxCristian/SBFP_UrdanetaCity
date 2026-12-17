import { useState, type InputHTMLAttributes } from "react";
import { formatDateMDY, parseDateMDY } from "@/lib/sbfp-domain";

type Props = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  "type" | "value" | "onChange" | "placeholder" | "inputMode" | "maxLength"
> & {
  value: string;
  onChange: (iso: string) => void;
};

/**
 * A date field that shows and reads MM/DD/YYYY.
 *
 * The value stays an ISO date (YYYY-MM-DD) so the database and the rest of the
 * app keep the same stored format. A legacy stored value that is not ISO is
 * shown as-is and is left unchanged unless the user types a valid new date.
 */
export function DateMDYInput({ value, onChange, onBlur, ...rest }: Props) {
  const shown = formatDateMDY(value);
  // null while not editing: the field shows the stored value in MM/DD/YYYY.
  const [draft, setDraft] = useState<string | null>(null);

  return (
    <input
      {...rest}
      type="text"
      inputMode="numeric"
      placeholder="MM/DD/YYYY"
      maxLength={10}
      value={draft ?? shown}
      onChange={(event) => {
        const next = event.target.value;
        setDraft(next);
        const iso = parseDateMDY(next);
        if (iso) {
          if (iso !== value) onChange(iso);
        } else if (!next.trim() && value) {
          onChange("");
        }
      }}
      onBlur={(event) => {
        setDraft(null);
        onBlur?.(event);
      }}
    />
  );
}

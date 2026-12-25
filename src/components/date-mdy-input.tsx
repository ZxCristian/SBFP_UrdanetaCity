import type { InputHTMLAttributes } from "react";

type Props = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  "type" | "value" | "onChange" | "placeholder" | "inputMode" | "maxLength"
> & {
  value: string;
  onChange: (iso: string) => void;
};

/**
 * A date field that uses the browser's own date input.
 *
 * The value stays an ISO date (YYYY-MM-DD) so the database and the rest of the
 * app keep the same stored format. An empty value is allowed.
 */
export function DateMDYInput({ value, onChange, ...rest }: Props) {
  return (
    <input
      {...rest}
      type="date"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

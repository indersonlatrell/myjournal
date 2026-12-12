import { TextArea, TextField } from "react-aria-components";
import { Label } from "@/components/base/input/label";
import { cx } from "@/utils/cx";

export function Field({ label, hint, value, onChange, rows = 4, className, children }) {
  return (
    <TextField className={cx("flex min-w-0 flex-col gap-1.5", className)} value={value} onChange={onChange}>
      <div className="flex items-center justify-between gap-2">
        <Label>{label}</Label>
        {children}
      </div>
      {hint && <p className="text-body-2-regular text-text-tertiary">{hint}</p>}
      <TextArea
        rows={rows}
        maxLength={4000}
        className="w-full resize-y rounded-xl border border-border-button-default bg-background-primary-default p-3 text-body-regular text-text-primary outline-none placeholder:text-text-placeholder focus-visible:ring-2 focus-visible:ring-border-focus-ring"
      />
    </TextField>
  );
}

import type { ComponentPropsWithRef } from "react";
import { Field, Textarea } from "@markiro/ui";

type Props = Omit<ComponentPropsWithRef<"textarea">, "rows" | "onKeyDown"> & {
  label?: string;
  error?: string;
};

/** A single-line value that can wrap visually, including in narrow drawers. */
export function WrappingInput({ label, error, onChange, ...props }: Props) {
  const control = (
    <Textarea
      {...props}
      rows={1}
      onChange={(event) => {
        const field = event.currentTarget;
        if (field.value.includes("\n")) field.value = field.value.replace(/[\r\n]+/g, " ");
        onChange?.(event);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          event.currentTarget.form?.requestSubmit();
        }
      }}
    />
  );
  if (!label) return control;
  return (
    <Field label={label} {...(props.id ? { htmlFor: props.id } : {})} {...(error ? { error } : {})}>
      {control}
    </Field>
  );
}

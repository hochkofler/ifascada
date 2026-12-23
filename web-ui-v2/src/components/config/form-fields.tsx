import { useId, type ComponentProps, type ReactNode } from "react";
import {
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

export type Option = { value: string; label: string };

export function NativeSelect({
  options,
  value,
  className,
  ...props
}: ComponentProps<"select"> & { options: readonly Option[]; value: string }) {
  // Un valor guardado que no está en la lista se muestra igual, para no cambiarlo sin querer.
  const known = options.some((option) => option.value === value);
  return (
    <select
      value={value}
      className={cn(
        "h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50",
        className
      )}
      {...props}
    >
      {!known && <option value={value}>{value}</option>}
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

type FieldProps = { name: string; label: string; hint?: ReactNode };

export function TextField({
  name,
  label,
  hint,
  readOnly,
  numeric,
  mono,
  list,
}: FieldProps & { readOnly?: boolean; numeric?: boolean; mono?: boolean; list?: string[] }) {
  const listId = useId();
  return (
    <FormField
      name={name}
      render={({ field }) => (
        <FormItem className="content-start">
          <FormLabel>{label}</FormLabel>
          <FormControl>
            <Input
              {...field}
              readOnly={readOnly}
              inputMode={numeric ? "numeric" : undefined}
              autoComplete="off"
              spellCheck={false}
              list={list && listId}
              className={cn(mono && "font-mono", readOnly && "bg-muted text-muted-foreground")}
            />
          </FormControl>
          {list && (
            <datalist id={listId}>
              {list.map((value) => (
                <option key={value} value={value} />
              ))}
            </datalist>
          )}
          {hint && <FormDescription>{hint}</FormDescription>}
          <FormMessage />
        </FormItem>
      )}
    />
  );
}

export function SelectField({
  name,
  label,
  hint,
  options,
  disabled,
  onPick,
}: FieldProps & {
  options: readonly Option[];
  disabled?: boolean;
  /** Reemplaza la escritura normal, para cambios que arrastran otros campos. */
  onPick?: (value: string) => void;
}) {
  return (
    <FormField
      name={name}
      render={({ field }) => (
        <FormItem className="content-start">
          <FormLabel>{label}</FormLabel>
          <FormControl>
            <NativeSelect
              {...field}
              options={options}
              disabled={disabled}
              onChange={(e) => (onPick ? onPick(e.target.value) : field.onChange(e))}
            />
          </FormControl>
          {hint && <FormDescription>{hint}</FormDescription>}
          <FormMessage />
        </FormItem>
      )}
    />
  );
}

/** Campo que no es del formulario sino parte de otro, como los de la dirección. */
export function PartField({
  label,
  children,
}: {
  label: string;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="grid content-start gap-2">
      <Label htmlFor={id}>{label}</Label>
      {children(id)}
    </div>
  );
}

export function FieldGrid({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <fieldset className="grid gap-4 sm:grid-cols-2">
      {title && <legend className="mb-3 text-sm font-semibold">{title}</legend>}
      {children}
    </fieldset>
  );
}

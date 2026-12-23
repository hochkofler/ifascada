import { useState } from "react";
import { useFormContext, useWatch } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { Input } from "@/components/ui/input";
import type { DriverType } from "./connection-patch";
import { FieldGrid, NativeSelect, PartField, TextField } from "./form-fields";
import type { FormValues } from "./form-rules";
import {
  changeAddress,
  formatAddress,
  MODBUS_AREAS,
  MODBUS_REGISTER_TYPES,
  parseAddress,
  S7_AREAS,
  S7_TYPES,
  SCALE_OUTPUTS,
  type AddressFields as Fields,
} from "./tag-address";

type PartsProps = { fields: Fields; change: (key: keyof Fields, value: string) => void };

const T = "config.form.address";

function PartSelect({
  label,
  value,
  options,
  labels,
  onChange,
}: {
  label: string;
  value: string;
  options: readonly string[];
  /** Prefijo de las claves de texto de las opciones. */
  labels: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <PartField label={label}>
      {(id) => (
        <NativeSelect
          id={id}
          value={value}
          options={options.map((option) => ({ value: option, label: t(`${labels}.${option}`) }))}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </PartField>
  );
}

function PartInput({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string | undefined;
  onChange: (value: string) => void;
}) {
  return (
    <PartField label={label}>
      {(id) => (
        <Input
          id={id}
          value={value ?? ""}
          autoComplete="off"
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </PartField>
  );
}

function S7Parts({ fields, change }: PartsProps) {
  const { t } = useTranslation();
  const db = /^db(.*)$/.exec(fields.area);
  return (
    <>
      <PartSelect
        label={t(`${T}.area`)}
        value={db ? "db" : fields.area}
        options={S7_AREAS}
        labels={`${T}.s7Areas`}
        onChange={(area) => change("area", area === "db" ? "db1" : area)}
      />
      {db && (
        <PartInput
          label={t(`${T}.dbNumber`)}
          value={db[1]}
          onChange={(number) => change("area", `db${number}`)}
        />
      )}
      <PartInput
        label={t(`${T}.byte`)}
        value={fields.offset}
        onChange={(offset) => change("offset", offset)}
      />
      <PartSelect
        label={t(`${T}.type`)}
        value={fields.type}
        options={S7_TYPES}
        labels={`${T}.types`}
        onChange={(type) => change("type", type)}
      />
    </>
  );
}

function ModbusParts({ fields, change }: PartsProps) {
  const { t } = useTranslation();
  const bits = fields.type === "bool";
  return (
    <>
      <PartSelect
        label={t(`${T}.area`)}
        value={fields.area}
        options={MODBUS_AREAS}
        labels={`${T}.modbusAreas`}
        onChange={(area) => change("area", area)}
      />
      <PartInput
        label={t(`${T}.register`)}
        value={fields.address}
        onChange={(address) => change("address", address)}
      />
      {!bits && (
        <PartSelect
          label={t(`${T}.type`)}
          value={fields.type}
          options={MODBUS_REGISTER_TYPES}
          labels={`${T}.types`}
          onChange={(type) => change("type", type)}
        />
      )}
      {fields.type.endsWith("32") && (
        <PartSelect
          label={t(`${T}.wordOrder`)}
          value={fields.wordOrder ?? "high_first"}
          options={["high_first", "low_first"]}
          labels={`${T}.wordOrders`}
          onChange={(order) => change("wordOrder", order)}
        />
      )}
      {!bits && (
        <>
          <PartInput
            label={t(`${T}.scale`)}
            value={fields.scale}
            onChange={(scale) => change("scale", scale)}
          />
          <PartInput
            label={t(`${T}.scaleOffset`)}
            value={fields.scaleOffset}
            onChange={(offset) => change("scaleOffset", offset)}
          />
        </>
      )}
    </>
  );
}

function SerialParts({ fields, change }: PartsProps) {
  const { t } = useTranslation();
  return (
    <>
      <PartSelect
        label={t(`${T}.area`)}
        value={fields.area}
        options={["scale", "field"]}
        labels={`${T}.serialAreas`}
        onChange={(area) => change("area", area)}
      />
      {fields.area === "field" ? (
        <PartInput
          label={t(`${T}.fieldName`)}
          value={fields.type}
          onChange={(name) => change("type", name)}
        />
      ) : (
        <PartSelect
          label={t(`${T}.output`)}
          value={fields.type}
          options={SCALE_OUTPUTS}
          labels={`${T}.outputs`}
          onChange={(output) => change("type", output)}
        />
      )}
    </>
  );
}

const PARTS: Partial<Record<DriverType, typeof S7Parts>> = {
  S7: S7Parts,
  ModbusTCP: ModbusParts,
  ModbusRTU: ModbusParts,
  SerialAscii: SerialParts,
};

/** Arma la dirección con campos y muestra el texto resultante, que también se puede escribir. */
export function AddressFields({ driver, initial }: { driver: DriverType; initial: Fields | null }) {
  const { t } = useTranslation();
  const { setValue, formState } = useFormContext<FormValues>();
  const { isSubmitted } = formState;
  const source = useWatch<FormValues>({ name: "source" }) as string;
  /** Lo último armado con campos: mientras esté incompleto, el texto no se puede separar. */
  const [draft, setDraft] = useState(initial);
  const drafted = draft && formatAddress(driver, draft) === source ? draft : null;
  const fields = drafted ?? parseAddress(driver, source);
  const Parts = PARTS[driver];

  function change(key: keyof Fields, value: string) {
    if (!fields) return;
    const next = changeAddress(driver, fields, key, value);
    setDraft(next);
    setValue("source", formatAddress(driver, next), {
      shouldDirty: true,
      shouldValidate: isSubmitted,
    });
  }

  return (
    <FieldGrid title={t(`${T}.title`)}>
      {Parts && fields && <Parts fields={fields} change={change} />}
      {Parts && !fields && (
        <p className="text-sm text-muted-foreground sm:col-span-2">{t(`${T}.textOnly`)}</p>
      )}
      <div className="sm:col-span-2">
        <TextField name="source" label={t(`${T}.full`)} mono />
      </div>
    </FieldGrid>
  );
}

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@openbot/ui";
import { createMemo, createUniqueId, Show, useContext } from "solid-js";
import { FieldContext } from "../../../form";

export interface UiBlockSelectProps {
  label: string;
  options: readonly string[];
  value: string;
  emptyLabel?: string | undefined;
  required?: boolean | undefined;
  disabled?: boolean | undefined;
  inline?: boolean | undefined;
  format?: ((option: string) => string) | undefined;
  onChange(value: string): void;
}

const optionKey = (option: string) => `option-${encodeURIComponent(option)}`;

export function UiBlockSelect(props: UiBlockSelectProps) {
  const field = useContext(FieldContext);
  const ownId = createUniqueId();
  const options = createMemo(() => {
    const unique = new Set(props.options);
    return props.emptyLabel !== undefined && !props.required ? ["", ...unique] : [...unique];
  });
  const selected = () => (options().includes(props.value) && props.value ? props.value : null);
  const shown = (option: string) => (option ? (props.format?.(option) ?? option) : (props.emptyLabel ?? option));
  return (
    <Select<string>
      class={props.inline ? "ui-block-select-inline" : "ui-block-select"}
      options={options()}
      optionValue={optionKey}
      optionTextValue={shown}
      value={selected()}
      placeholder={props.emptyLabel}
      disabled={props.disabled === true}
      placement="bottom-start"
      sameWidth={!props.inline}
      onChange={(option) => {
        if (option !== null && option !== props.value) props.onChange(option);
      }}
      itemComponent={(item) => <SelectItem item={item.item}>{shown(item.item.rawValue)}</SelectItem>}
    >
      <SelectTrigger
        id={field?.controlId ?? ownId}
        aria-label={props.label}
        aria-describedby={field?.describedBy}
        aria-invalid={field?.invalid ? "true" : undefined}
      >
        <SelectValue<string>>
          {(state) => <Show when={state.selectedOption()}>{shown(state.selectedOption())}</Show>}
        </SelectValue>
      </SelectTrigger>
      <SelectContent />
    </Select>
  );
}

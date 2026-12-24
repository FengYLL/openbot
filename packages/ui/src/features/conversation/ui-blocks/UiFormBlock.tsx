import {
  isSecretFormField,
  UI_API_KEY_SCOPE_FIELD_ID,
  UI_BLOCK_LIMITS,
  UI_BLOCK_SUBMIT_ACTION_ID,
  type UiFormField,
  type UiFormOptionsField,
  type UiFormBlock as UiFormSpec,
} from "@openbot/contracts/ui-blocks";
import { sourceText } from "@openbot/i18n";
import { Button, Field, Input, KeyRound, ListChecks, Lock, Textarea } from "@openbot/ui";
import { createEffect, createSignal, createStore, createUniqueId, For, Show, untrack } from "solid-js";
import { useText } from "../../../text";
import { cx } from "../../../utils";
import { bindSecretFieldFocus } from "./secret-field-focus";
import { UiBlockCard } from "./UiBlockCard";
import { UiBlockSelect } from "./UiBlockSelect";
import { createBlockInteraction, textColumns, type UiBlockProps } from "./ui-block-support";

const SEGMENT_ROW_COLUMNS = 44;

const API_KEY_SCOPE_TEXTS: ReadonlySet<string> = new Set([
  sourceText("status.agent.apiKeyScope.label"),
  sourceText("status.agent.apiKeyScope.vault"),
  sourceText("status.agent.apiKeyScope.agent"),
]);

function isApiKeyScopeField(spec: UiFormSpec, field: UiFormField): boolean {
  return (
    field.id === UI_API_KEY_SCOPE_FIELD_ID &&
    (field.kind === "segmented" || field.kind === "select") &&
    field.options.every((option) => API_KEY_SCOPE_TEXTS.has(option)) &&
    spec.fields.some(isSecretFormField)
  );
}

interface AnswerRow {
  label: string;
  value?: string;
}

function HiddenValue() {
  const { t } = useText();
  return (
    <span class="ui-block-answer-hidden">
      <Lock aria-hidden="true" />
      <span aria-hidden="true">••••••••</span>
      <span class="sr-only">{t("uiBlock.form.hiddenValue")}</span>
    </span>
  );
}

function FormAnswerRows(props: { rows: AnswerRow[] }) {
  return (
    <dl class="ui-block-fields">
      <For each={props.rows}>
        {(row) => (
          <>
            <dt>{row.label}</dt>
            <dd>{row.value ?? <HiddenValue />}</dd>
          </>
        )}
      </For>
    </dl>
  );
}

function FormIcon(props: { secret: boolean }) {
  return (
    <Show when={props.secret} fallback={<ListChecks />}>
      <KeyRound />
    </Show>
  );
}

type FormProps = UiBlockProps<UiFormSpec>;

function createFormDraft(props: FormProps) {
  const interaction = createBlockInteraction(props);
  const [draft, update] = createStore<{ entries: Record<string, string>; missing: string[]; invalid: boolean }>({
    entries: untrack(() => Object.fromEntries(props.spec.fields.map(({ id, value }) => [id, value ?? ""]))),
    missing: [],
    invalid: false,
  });
  function currentValue({ id }: UiFormField) {
    const saved = interaction.frozen() && interaction.state().response?.values?.[id];
    return typeof saved === "string" ? saved : (draft.entries[id] ?? "");
  }
  function change({ id }: UiFormField, text: string) {
    update((data) => {
      data.entries[id] = text;
      data.invalid = false;
      if (text.trim()) data.missing = data.missing.filter((key) => key !== id);
    });
  }
  function submit(event: SubmitEvent) {
    event.preventDefault();
    if (interaction.locked()) return;
    const missing: string[] = [];
    const values: Record<string, string> = {};
    for (const field of props.spec.fields) {
      const raw = currentValue(field);
      const text = raw.trim();
      if (text) values[field.id] = field.kind === "date" ? text : raw;
      else if (field.required) missing.push(field.id);
    }
    const invalid = !missing.length && !interaction.respond({ values, actionId: UI_BLOCK_SUBMIT_ACTION_ID });
    update((data) => {
      data.missing = missing;
      if (!missing.length) data.invalid = invalid;
    });
  }
  return { ...interaction, draft, currentValue, change, submit };
}

export function UiFormBlock(props: FormProps) {
  const { t, format, sourceText: localize } = useText();
  const formId = createUniqueId();
  const { card, frozen, locked, state, draft, currentValue, change: setValue, submit } = createFormDraft(props);
  const [cardElement, setCardElement] = createSignal<HTMLElement>();
  const asksSecret = () => props.spec.fields.some(isSecretFormField);

  createEffect(
    () => (asksSecret() && !frozen() && props.disabled !== true ? cardElement() : undefined),
    (card) => {
      if (!card) return;
      return bindSecretFieldFocus(card, () =>
        document.getElementById(formId)?.querySelector<HTMLInputElement>("input[type=password]"),
      );
    },
  );

  const summarized = () => state().status === "answered";
  const shownFields = () =>
    frozen() ? props.spec.fields.filter((field) => !isSecretFormField(field)) : props.spec.fields;
  const shownText = (field: UiFormField, text: string): string =>
    API_KEY_SCOPE_TEXTS.has(text) && isApiKeyScopeField(props.spec, field) ? localize(text) : text;
  const shownLabel = (field: UiFormField): string => shownText(field, field.label ?? field.id);
  const answerRows = (): AnswerRow[] =>
    props.spec.fields.flatMap((field): AnswerRow[] => {
      if (isSecretFormField(field)) return [{ label: shownLabel(field) }];
      const value = state().response?.values?.[field.id];
      return typeof value === "string" && value.trim() !== ""
        ? [{ label: shownLabel(field), value: shownText(field, value) }]
        : [];
    });
  const summarizedRows = () => (summarized() ? answerRows() : []);
  const outcome = () => {
    if (!summarized() || !asksSecret()) return state().outcome;
    return format.list(answerRows().flatMap(({ label, value }) => (value === undefined ? [] : [`${label}: ${value}`])));
  };
  const errorOf = ({ id }: UiFormField) => (draft.missing.includes(id) ? t("uiBlock.form.required") : undefined);
  const cardError = () => (draft.invalid ? t("uiBlock.form.invalid") : props.error);
  const register = (element: HTMLElement) => {
    setCardElement(element);
    props.elementRef?.(element);
  };

  function renderSegments(field: UiFormOptionsField) {
    const invalid = () => (errorOf(field) ? "" : undefined);
    const stacked = () => {
      const widest = Math.max(0, ...field.options.map((option) => textColumns(shownText(field, option))));
      return widest * field.options.length > SEGMENT_ROW_COLUMNS ? "" : undefined;
    };
    function segment(value: string) {
      const selected = () => currentValue(field) === value;
      const pressed = (): "true" | "false" => (selected() ? "true" : "false");
      function choose() {
        if (locked()) return;
        const clear = !field.required && selected();
        setValue(field, clear ? "" : value);
      }
      return (
        <Button
          type="button"
          class="ui-block-segment"
          aria-pressed={pressed()}
          disabled={locked()}
          onClick={choose}
          variant="ghost"
          size="sm"
        >
          {shownText(field, value)}
        </Button>
      );
    }
    return (
      <fieldset class="ui-block-field" data-invalid={invalid()}>
        <legend class="ui-block-field-label">
          {shownLabel(field)}
          <Show when={field.required}>
            <span class="ui-block-required" aria-hidden="true">
              *
            </span>
          </Show>
        </legend>
        <div class="ui-block-segmented" data-stacked={stacked()}>
          <For each={field.options}>{segment}</For>
        </div>
        <Show when={errorOf(field)}>
          <p class="ui-block-field-error" role="alert">
            {errorOf(field)}
          </p>
        </Show>
      </fieldset>
    );
  }

  function renderField(field: UiFormField) {
    return (
      <Show
        keyed
        when={field.kind === "segmented" ? field : undefined}
        fallback={
          <Field label={shownLabel(field)} required={field.required === true} error={errorOf(field)}>
            {renderInput(field)}
          </Field>
        }
      >
        {renderSegments}
      </Show>
    );
  }

  function renderInput(field: UiFormField) {
    const input = {
      get value() {
        return currentValue(field);
      },
      get disabled() {
        return locked();
      },
      onValueChange: (value: string) => setValue(field, value),
    };
    const placeholder = () => ("placeholder" in field ? field.placeholder : undefined);
    const emptyOption = () => t(field.required ? "uiBlock.form.choose" : "uiBlock.form.notSet");
    const type = () => (isSecretFormField(field) ? "password" : "text");
    const autocomplete = () => (isSecretFormField(field) ? ("off" as const) : undefined);
    switch (field.kind) {
      case "textarea":
        return <Textarea {...input} placeholder={placeholder()} maxlength={UI_BLOCK_LIMITS.fieldValue} />;
      case "date":
        return <Input {...input} type="date" />;
      case "select":
        return (
          <UiBlockSelect
            label={shownLabel(field)}
            options={field.options}
            value={currentValue(field)}
            emptyLabel={emptyOption()}
            required={field.required}
            disabled={locked()}
            format={(option) => shownText(field, option)}
            onChange={(value) => setValue(field, value)}
          />
        );
      case "text":
        return (
          <Input
            {...input}
            type={type()}
            autocomplete={autocomplete()}
            placeholder={placeholder()}
            maxlength={UI_BLOCK_LIMITS.fieldValue}
          />
        );
      case "segmented":
        return null;
    }
  }

  return (
    <UiBlockCard
      {...card}
      icon={<FormIcon secret={asksSecret()} />}
      class={cx("ui-block-form", props.class)}
      error={cardError()}
      outcome={outcome()}
      elementRef={register}
      actions={
        <Button form={formId} disabled={locked()} size="sm" type="submit">
          {props.spec.submit ?? t("uiBlock.form.submit")}
        </Button>
      }
    >
      <Show
        when={!summarized() && shownFields().length > 0}
        fallback={summarizedRows().length > 0 ? <FormAnswerRows rows={summarizedRows()} /> : undefined}
      >
        <form onSubmit={submit} class="ui-block-form-fields" novalidate id={formId}>
          <For each={shownFields()}>{renderField}</For>
        </form>
      </Show>
    </UiBlockCard>
  );
}

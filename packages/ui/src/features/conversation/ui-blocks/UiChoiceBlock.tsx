import {
  UI_BLOCK_LIMITS,
  UI_BLOCK_SUBMIT_ACTION_ID,
  UI_BLOCK_TEXT_ACTION_ID,
  UI_CHOICE_VALUES_KEY,
  type UiBlockSpec,
  type UiChoiceOption,
} from "@openbot/contracts/ui-blocks";
import { Button, Input, MessageCircleQuestionMark, Pencil } from "@openbot/ui";
import { createMemo, createStore, createUniqueId, For, Show, untrack } from "solid-js";
import { useText } from "../../../text";
import { cx } from "../../../utils";
import { type OptionAnswer, OptionAnswers } from "./OptionAnswers";
import { OptionMark } from "./OptionMark";
import { UiBlockCard } from "./UiBlockCard";
import { createBlockInteraction, lastOptionShortcut, optionIndexForKey, type UiBlockProps } from "./ui-block-support";

type Selection = Extract<UiBlockSpec, { type: "choice" | "quick_replies" }>;

const answerRow = (item: UiChoiceOption, index: number): OptionAnswer => ({
  number: index + 1,
  text: item.label,
  meta: item.meta,
});

function createSelection(props: UiBlockProps<Selection>) {
  const interaction = createBlockInteraction(props);
  const { state, frozen, locked, respond } = interaction;
  const quick = () => props.spec.type === "quick_replies";
  const custom = () => props.spec.type === "quick_replies" && !!props.spec.allowText;
  const multi = () => props.spec.type === "choice" && !!props.spec.multiple;
  const options = (): UiChoiceOption[] => props.spec.options;
  const [draft, update] = createStore({
    text: "",
    ids: untrack(() => (quick() ? [] : options().flatMap((item) => (item.selected ? [item.id] : [])))),
  });
  const selected = createMemo(() => {
    if (!frozen()) return new Set(draft.ids);
    const recorded = state().response;
    if (quick()) return new Set(recorded?.actionId ? [recorded.actionId] : []);
    const values = recorded?.values?.[UI_CHOICE_VALUES_KEY];
    return new Set(Array.isArray(values) ? values : []);
  });
  const ordered = createMemo(() => options().flatMap((item) => (selected().has(item.id) ? [item.id] : [])));
  const given = createMemo((): string[] => {
    if (state().status !== "answered") return [];
    const typed = quick() ? state().response?.text?.trim() : undefined;
    if (typed) return [typed];
    return options().flatMap((item) => (selected().has(item.id) ? [item.label] : []));
  });
  const canSubmit = () => !locked() && (quick() ? Boolean(draft.text.trim()) : ordered().length > 0);

  function choose(id: string) {
    if (locked()) return;
    const single = !multi();
    update((value) => {
      if (single) value.ids = [id];
      else {
        const index = value.ids.indexOf(id);
        if (index < 0) value.ids.push(id);
        else value.ids.splice(index, 1);
      }
    });
  }

  function activate(id: string) {
    choose(id);
    if (quick()) respond({ actionId: id });
  }

  function edit(text: string) {
    update((value) => {
      value.text = text;
      value.ids = [];
    });
  }

  function submit() {
    if (!canSubmit()) return;
    if (quick()) {
      edit(draft.text);
      respond({ actionId: UI_BLOCK_TEXT_ACTION_ID, text: draft.text.trim() });
    } else {
      respond({ actionId: UI_BLOCK_SUBMIT_ACTION_ID, values: { [UI_CHOICE_VALUES_KEY]: ordered() } });
    }
  }

  return {
    ...interaction,
    quick,
    multi,
    custom,
    options,
    draft,
    selected,
    given,
    canSubmit,
    choose,
    activate,
    edit,
    submit,
  };
}

export function UiChoiceBlock(props: UiBlockProps<Selection>) {
  const { t, format } = useText();
  const choice = createSelection(props);
  const hint = createUniqueId();
  const question = () => props.spec.title ?? t("uiBlock.quick.label");
  const buttonText = () => (props.spec.type === "choice" && props.spec.submit) || t("uiBlock.choice.submit");
  const instruction = () => (!choice.frozen() && choice.multi() ? t("prompt.question.chooseAll") : undefined);
  const answered = () => choice.given().length > 0;
  const type = () => (choice.multi() ? "checkbox" : "radio");
  const last = () => String(lastOptionShortcut(choice.options().length + Number(choice.custom())));
  const outcome = () => (answered() ? format.list(choice.given()) : choice.card.outcome);
  let input: HTMLInputElement | undefined;
  let navigating = false;

  function shortcut(event: KeyboardEvent, id: string) {
    if (event.ctrlKey || event.metaKey || event.altKey || choice.locked()) return;
    navigating = event.key.startsWith("Arrow");
    if (navigating) return;
    const position = optionIndexForKey(event.key);
    const target = choice.options()[position];
    if (target) {
      event.preventDefault();
      choice.activate(target.id);
    } else if (choice.custom() && position === choice.options().length) {
      event.preventDefault();
      input?.focus();
    } else if (choice.quick() && (event.key === " " || event.key === "Enter")) {
      event.preventDefault();
      choice.activate(id);
    }
  }

  function optionRow(item: UiChoiceOption, index: () => number) {
    const checked = () => choice.selected().has(item.id);
    return (
      <label
        class="ui-block-option"
        data-disabled={choice.locked() ? "" : undefined}
        data-checked={checked() ? "" : undefined}
      >
        <Input
          type={type()}
          name={`${hint}-choice`}
          class="ui-block-option-input"
          aria-label={item.label}
          disabled={choice.locked()}
          checked={checked()}
          onKeyDown={(event) => shortcut(event, item.id)}
          onKeyUp={() => {
            navigating = false;
          }}
          onClick={() => {
            if (choice.quick() && !navigating) choice.activate(item.id);
            navigating = false;
          }}
          onChange={() => choice.choose(item.id)}
        />
        <OptionMark number={index() + 1} checked={checked()} multiple={choice.multi()} />
        <span class="ui-block-option-text">
          <span class="ui-block-option-label">{item.label}</span>
          <Show when={item.meta}>
            <span class="ui-block-option-meta">{item.meta}</span>
          </Show>
        </span>
      </label>
    );
  }

  function customLine() {
    return (
      <Show when={choice.custom() && !choice.frozen()}>
        <label class="ui-block-other" data-disabled={choice.locked() ? "" : undefined}>
          <span class="ui-block-mark" aria-hidden="true">
            <Pencil />
          </span>
          <Input
            class="ui-block-other-input"
            size="sm"
            type="text"
            ref={(element) => {
              input = element;
            }}
            disabled={choice.locked()}
            aria-label={t("prompt.question.customAnswerFor", { question: question() })}
            placeholder={t("prompt.question.somethingElse")}
            maxlength={UI_BLOCK_LIMITS.fieldValue}
            value={choice.draft.text}
            onValueChange={choice.edit}
            onKeyDown={(event) => {
              if (event.isComposing || event.keyCode === 229) return;
              if (event.key !== "Enter") return;
              event.preventDefault();
              choice.submit();
            }}
          />
        </label>
      </Show>
    );
  }

  const typed = () => choice.draft.text.trim() !== "";
  const skip = () => (choice.custom() && typed() ? undefined : choice.card.onSkip);

  function actions() {
    if (choice.quick() && !typed()) return;
    return (
      <Button onClick={choice.submit} disabled={!choice.canSubmit()} size="sm" type="button">
        {buttonText()}
      </Button>
    );
  }

  return (
    <UiBlockCard
      {...choice.card}
      waiting={false}
      class={cx("ui-block-choice", props.class)}
      icon={<MessageCircleQuestionMark />}
      subtitle={instruction()}
      outcome={outcome()}
      footerStart={customLine()}
      onSkip={skip()}
      actions={actions()}
    >
      <Show
        when={!choice.frozen()}
        fallback={
          <Show when={!answered()}>
            <OptionAnswers rows={choice.options().map(answerRow)} />
          </Show>
        }
      >
        <fieldset class="ui-block-options" aria-describedby={hint} aria-label={question()}>
          <For each={choice.options()}>{optionRow}</For>
        </fieldset>
        <p class="sr-only" id={hint}>
          {t("uiBlock.choice.shortcutHint", { first: "1", last: last() })}
        </p>
      </Show>
    </UiBlockCard>
  );
}

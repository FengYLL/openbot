import { VAULT_API_KEY_LIMIT, type VaultItemKind, type VaultSaveInput } from "@openbot/contracts/ipc";
import {
  UI_API_KEY_SCOPE_FIELD_ID,
  type UiBlockStatus,
  type UiBlockValue,
  type UiVaultSavedItem,
} from "@openbot/contracts/ui-blocks";
import type { AppTextKey } from "@openbot/i18n";
import { Button, CreditCard, Field, KeyRound, UserRound } from "@openbot/ui";
import { createEffect, createSignal, createUniqueId, Match, onCleanup, Show, Switch, untrack } from "solid-js";
import { useText } from "../../text";
import { bindSecretFieldFocus } from "../conversation/ui-blocks/secret-field-focus";
import { UiBlockCard } from "../conversation/ui-blocks/UiBlockCard";
import { UiBlockSelect } from "../conversation/ui-blocks/UiBlockSelect";
import { VAULT_BRAND_NAME, VaultRequestDialog, type VaultRequestScope, VaultSecretInput } from "./VaultPanel";

export interface VaultRequestCardProps {
  kind: VaultItemKind;
  title: string;
  agentName?: string | undefined;
  prefill: Readonly<Record<string, string>>;
  scope?: VaultRequestScope | undefined;
  keyPlaceholder?: string | undefined;
  submitLabel?: string | undefined;
  status: UiBlockStatus;
  saved?: UiVaultSavedItem | undefined;
  closedOutcome?: string | undefined;
  values?: Readonly<Record<string, UiBlockValue>> | undefined;
  error?: string | undefined;
  busy?: boolean | undefined;
  onSave?: ((input: VaultSaveInput, scope?: string) => Promise<void>) | undefined;
  onSkip?: (() => void) | undefined;
  onUnsavedKeyChange?: ((save: (() => Promise<boolean>) | undefined) => void) | undefined;
  elementRef?: ((element: HTMLElement | undefined) => void) | undefined;
}

const ADD_LABEL = {
  login: "vault.request.addLogin",
  card: "vault.request.addCard",
  contact: "vault.request.addContact",
} as const satisfies Record<Exclude<VaultItemKind, "apiKey">, AppTextKey>;

const text = (values: Readonly<Record<string, UiBlockValue>> | undefined, key: string) => {
  const value = values?.[key];
  return typeof value === "string" ? value.trim() : "";
};

function KindIcon(props: { kind: VaultItemKind }) {
  return (
    <Switch>
      <Match when={props.kind === "card"}>
        <CreditCard aria-hidden="true" />
      </Match>
      <Match when={props.kind === "contact"}>
        <UserRound aria-hidden="true" />
      </Match>
      <Match when={props.kind === "login" || props.kind === "apiKey"}>
        <KeyRound aria-hidden="true" />
      </Match>
    </Switch>
  );
}

function ApiKeyRequestForm(props: {
  formId: string;
  name: string;
  placeholder?: string | undefined;
  scope?: VaultRequestScope | undefined;
  apiKey: string;
  scopeChoice: string;
  onKeyChange: (key: string) => void;
  onScopeChange: (scope: string) => void;
  onSubmit: () => void;
}) {
  const { sourceText } = useText();
  return (
    <form
      id={props.formId}
      class="ui-block-form-fields"
      novalidate
      onSubmit={(event) => {
        event.preventDefault();
        props.onSubmit();
      }}
    >
      <Field label={props.name}>
        <VaultSecretInput
          field="key"
          saved={false}
          value={props.apiKey}
          maxlength={VAULT_API_KEY_LIMIT}
          placeholder={props.placeholder}
          onChange={props.onKeyChange}
          onReveal={() => Promise.resolve("")}
          onRevealFailed={() => undefined}
        />
      </Field>
      <Show when={props.scope}>
        {(choice) => (
          <Field label={sourceText(choice().label)}>
            <UiBlockSelect
              label={sourceText(choice().label)}
              options={choice().options}
              value={props.scopeChoice}
              format={sourceText}
              onChange={props.onScopeChange}
            />
          </Field>
        )}
      </Show>
    </form>
  );
}

export function VaultRequestCard(props: VaultRequestCardProps) {
  const { t, errorMessage, sourceText } = useText();
  const [dialogOpen, setDialogOpen] = createSignal(false);
  const formId = createUniqueId();
  const [apiKey, setApiKey] = createSignal("");
  const [scopeChoice, setScopeChoice] = createSignal(untrack(() => props.scope?.value ?? ""));
  const [saveFailure, setSaveFailure] = createSignal<string>();
  const [cardElement, setCardElement] = createSignal<HTMLElement>();
  onCleanup(() => {
    props.elementRef?.(undefined);
    props.onUnsavedKeyChange?.(undefined);
  });
  const pending = () => props.status === "pending";
  const keyForm = () => props.kind === "apiKey" && pending();

  createEffect(
    () => keyForm() && Boolean(props.onSave) && apiKey().trim() !== "",
    (unsaved) => props.onUnsavedKeyChange?.(unsaved ? saveApiKey : undefined),
  );

  createEffect(
    () => (keyForm() && props.onSave ? cardElement() : undefined),
    (card) => {
      if (!card) return;
      return bindSecretFieldFocus(card, () => document.getElementById(formId)?.querySelector("input"));
    },
  );

  async function saveApiKey(): Promise<boolean> {
    const save = props.onSave;
    if (!save || !keyForm() || props.busy || apiKey().trim() === "") return false;
    setSaveFailure(undefined);
    try {
      await save(
        { kind: "apiKey", id: null, name: props.prefill.name ?? "", notes: "", key: apiKey() },
        props.scope ? scopeChoice() : undefined,
      );
      setApiKey("");
      return true;
    } catch (cause) {
      setSaveFailure(errorMessage(cause, t("vault.failed")));
      return false;
    }
  }

  const saved = () => props.status === "answered" && (props.saved !== undefined || props.kind === "apiKey");

  const savedDetail = (saved: UiVaultSavedItem | undefined) => {
    switch (props.kind) {
      case "apiKey": {
        const scope = text(props.values, UI_API_KEY_SCOPE_FIELD_ID);
        return [props.prefill.name, scope && sourceText(scope)].filter(Boolean).join(" · ");
      }
      case "card": {
        if (!saved) return "";
        const masked =
          saved.last4 === undefined
            ? ""
            : t("vault.maskedCard", {
                brand: saved.brand ? VAULT_BRAND_NAME[saved.brand] : t("vault.kind.card"),
                last4: saved.last4,
              });
        return [masked, text(props.values, "expiry")].filter(Boolean).join(" · ");
      }
      case "login":
        return text(props.values, "username") || text(props.values, "website");
      case "contact":
        return (
          [text(props.values, "address"), text(props.values, "city"), text(props.values, "postalCode")]
            .filter(Boolean)
            .join(", ") ||
          text(props.values, "email") ||
          text(props.values, "phone")
        );
    }
  };

  const subtitle = () => {
    if (pending() && props.kind === "apiKey") return t("vault.request.apiKeyPrivate");
    if (pending())
      return props.agentName
        ? t("vault.request.private", { agent: props.agentName })
        : t("vault.request.privateUnnamed");
    return saved() ? savedDetail(props.saved) || undefined : undefined;
  };

  return (
    <UiBlockCard
      elementRef={(element) => {
        setCardElement(element);
        props.elementRef?.(element);
      }}
      status={props.status}
      title={props.saved?.name || props.title}
      subtitle={subtitle()}
      icon={<KindIcon kind={props.kind} />}
      outcome={saved() ? t("vault.request.saved") : props.status === "closed" ? props.closedOutcome : undefined}
      busy={props.busy}
      error={props.error ?? saveFailure()}
      onSkip={props.onSkip}
      actions={
        <Show
          when={props.kind !== "apiKey" ? props.kind : undefined}
          fallback={
            <Button
              type="submit"
              size="sm"
              form={formId}
              disabled={!props.onSave || props.busy || apiKey().trim() === ""}
            >
              {props.submitLabel ?? t("common.save")}
            </Button>
          }
        >
          {(kind) => (
            <Button size="sm" disabled={!props.onSave || props.busy} onClick={() => setDialogOpen(true)}>
              {t(ADD_LABEL[kind()])}
            </Button>
          )}
        </Show>
      }
    >
      <Show when={keyForm()}>
        <ApiKeyRequestForm
          formId={formId}
          name={props.prefill.name ?? ""}
          placeholder={props.keyPlaceholder}
          scope={props.scope}
          apiKey={apiKey()}
          scopeChoice={scopeChoice()}
          onKeyChange={setApiKey}
          onScopeChange={setScopeChoice}
          onSubmit={() => void saveApiKey()}
        />
      </Show>
      <Show when={dialogOpen() && pending() ? props.onSave : undefined}>
        {(save) => (
          <VaultRequestDialog
            kind={props.kind}
            title={props.title}
            prefill={props.prefill}
            onSave={(input) => save()(input)}
            onClose={() => setDialogOpen(false)}
          />
        )}
      </Show>
    </UiBlockCard>
  );
}

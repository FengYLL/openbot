import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import { ConfirmDialog, Input, Pencil } from "@openbot/ui";
import { createSignal, untrack } from "solid-js";
import { useText } from "../../text";

export interface StudioProjectActions {
  onRename?: ((id: string, name: string) => Promise<boolean>) | undefined;
  onDelete?: ((id: string) => Promise<boolean>) | undefined;
}

interface ProjectDialogProps {
  project: { id: string; name: string };
  onClose: () => void;
}

export function RenameProjectDialog(
  props: ProjectDialogProps & { onRename: NonNullable<StudioProjectActions["onRename"]> },
) {
  const { t } = useText();
  const [name, setName] = createSignal(untrack(() => props.project.name));
  const [pending, setPending] = createSignal(false);
  async function save() {
    const next = name().trim();
    if (pending() || !next) return;
    if (next === props.project.name) return props.onClose();
    setPending(true);
    const saved = await props.onRename(props.project.id, next);
    setPending(false);
    if (saved) props.onClose();
  }
  return (
    <ConfirmDialog
      open
      tone="default"
      icon={<Pencil />}
      initialFocus="field"
      pending={pending()}
      title={t("app.gameStudio.rename", { name: props.project.name })}
      confirmLabel={t("common.save")}
      onCancel={props.onClose}
      onConfirm={save}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <Input
          aria-label={t("app.gameStudio.gameName")}
          maxlength={INPUT_LIMITS.agentName}
          value={name()}
          onValueChange={setName}
        />
      </form>
    </ConfirmDialog>
  );
}

export function DeleteProjectDialog(
  props: ProjectDialogProps & { onDelete: NonNullable<StudioProjectActions["onDelete"]> },
) {
  const { t } = useText();
  async function remove() {
    if (await props.onDelete(props.project.id)) props.onClose();
  }
  return (
    <ConfirmDialog
      open
      initialFocus="cancel"
      title={t("sidebar.delete.title", { name: props.project.name })}
      description={t("app.gameStudio.deleteWarning")}
      confirmLabel={t("common.delete")}
      pendingLabel={t("sidebar.delete.pending")}
      onCancel={props.onClose}
      onConfirm={remove}
    />
  );
}

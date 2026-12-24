import type { BrowserLiveViewFileChooser } from "@openbot/contracts/ipc";
import { AlertDialog, Button, Globe2, Input } from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import { createSignal } from "solid-js";

interface BrowserFileChooserSheetProps {
  chooser: BrowserLiveViewFileChooser;
  site: string | undefined;
  onFiles: (files: File[]) => boolean;
  onCancel: () => void;
  onEscapeKeyDown: (event: KeyboardEvent) => void;
  onRestoreFocus: () => void;
}

function openPickerWhileActivated(input: HTMLInputElement): void {
  requestAnimationFrame(() => {
    if (input.isConnected && navigator.userActivation?.isActive) input.click();
  });
}

export function BrowserFileChooserSheet(props: BrowserFileChooserSheetProps) {
  const { t } = useText();
  const [uploading, setUploading] = createSignal(false);
  let input: HTMLInputElement | undefined;

  return (
    <AlertDialog.Root
      open
      modal={false}
      onOpenChange={(open) => {
        if (!open) props.onCancel();
      }}
    >
      <div class="browser-live-view-dialog-scrim">
        <AlertDialog.Content
          class="browser-live-view-dialog"
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            props.onRestoreFocus();
          }}
          onInteractOutside={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => props.onEscapeKeyDown(event)}
        >
          <AlertDialog.Title class="browser-live-view-dialog-site">
            <Globe2 aria-hidden="true" />
            {props.site ? t("browser.liveView.files.site", { site: props.site }) : t("browser.liveView.files.page")}
          </AlertDialog.Title>
          <Input
            ref={(element: HTMLInputElement) => {
              input = element;
              element.addEventListener("cancel", () => props.onCancel());
              openPickerWhileActivated(element);
            }}
            hidden
            type="file"
            tabindex={-1}
            aria-label={t("browser.liveView.files.choose")}
            accept={props.chooser.accept}
            multiple={props.chooser.multiple}
            onChange={(event: Event & { currentTarget: HTMLInputElement }) => {
              const files = [...(event.currentTarget.files ?? [])];
              event.currentTarget.value = "";
              if (files.length > 0) setUploading(props.onFiles(files));
            }}
          />
          <div class="browser-live-view-dialog-actions">
            <Button variant="ghost" size="sm" onClick={() => props.onCancel()}>
              {t("common.cancel")}
            </Button>
            <Button
              size="sm"
              disabled={uploading()}
              ref={(element: HTMLButtonElement) => {
                requestAnimationFrame(() => {
                  if (element.isConnected) element.focus({ preventScroll: true });
                });
              }}
              onClick={() => input?.click()}
            >
              {uploading() ? t("browser.action.uploadFiles") : t("browser.liveView.files.choose")}
            </Button>
          </div>
        </AlertDialog.Content>
      </div>
    </AlertDialog.Root>
  );
}

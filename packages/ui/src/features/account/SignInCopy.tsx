import type { CentralAuthState } from "@openbot/contracts/ipc";
import { Show } from "solid-js";
import { useText } from "../../text";
import { signInView } from "./sign-in-transition";

const EMAIL_MARKER = "\u0000";

export function SignInCopy(props: { state: CentralAuthState }) {
  const { t, sourceText } = useText();
  const title = () => {
    switch (signInView(props.state)) {
      case "connecting":
        return t("account.login.connectingTitle");
      case "unavailable":
        return t("account.login.unavailableTitle");
      case "verified":
        return t("account.login.signedInTitle");
      case "company":
        return t("account.login.companyTitle");
      case "code":
        return t("account.login.checkInboxTitle");
      case "email":
        return t("account.login.signInTitle");
    }
  };
  const description = () => {
    const state = props.state;
    if (state.status === "loading") return t("account.login.connectingDescription");
    if (state.status === "signed_in") return t("account.login.codeAccepted");
    if (state.status === "error" && signInView(state) === "unavailable") return sourceText(state.issue.message);
    if (state.status === "signed_out" && state.reason === "keyring_changed")
      return t("account.login.keyringChangedDescription");
    return t("account.login.emailStepDescription");
  };
  const sentTo = () => {
    const state = props.state;
    if (state.status !== "code_sent" && state.status !== "company_sign_in") return undefined;
    const key = state.status === "code_sent" ? "account.login.codeSent" : "account.login.companyDescription";
    const [before = "", after = ""] = t(key, { email: EMAIL_MARKER }).split(EMAIL_MARKER);
    return { before, email: state.email, after };
  };

  return (
    <>
      <h1 id="account-login-title">{title()}</h1>
      <p id="account-login-description" class="sign-in-description">
        <Show when={sentTo()} fallback={description()}>
          {(parts) => (
            <>
              {parts().before}
              <strong>{parts().email}</strong>
              {parts().after}
            </>
          )}
        </Show>
      </p>
    </>
  );
}

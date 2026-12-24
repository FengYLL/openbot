import { Errored, Loading, lazy } from "solid-js";

const FirstRunScene = lazy(() => import("./FirstRunScene").then((module) => ({ default: module.FirstRunScene })));

export function SignInScene() {
  return (
    <div class="setup-scene">
      <Errored fallback={null}>
        <Loading>
          <FirstRunScene step="plan" name="" focus={undefined} crew={[]} joined={() => false} />
        </Loading>
      </Errored>
    </div>
  );
}

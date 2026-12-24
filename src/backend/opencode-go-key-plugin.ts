import { OPENCODE_GO_PROVIDER } from "./opencode-config";
import type { OpenCodePlugin } from "./opencode-plugin";

const PLUGIN_ID = "openbot-go-key";

const ACCOUNT_WORKSPACE_HEADER = "x-org-id";

export const OPENCODE_GO_KEY_PLUGIN: OpenCodePlugin = {
  id: PLUGIN_ID,
  source: `export default {
  id: ${JSON.stringify(PLUGIN_ID)},
  async setup(context) {
    await context.provider.transform((providers) => {
      const current = providers.get(${JSON.stringify(OPENCODE_GO_PROVIDER)});
      if (!current) return;
      const info = { ...current.provider, integrationID: ${JSON.stringify(PLUGIN_ID)} };
      if (current.sourceConnection && info.headers) {
        const { ${JSON.stringify(ACCOUNT_WORKSPACE_HEADER)}: accountWorkspace, ...headers } = info.headers;
        info.headers = headers;
      }
      providers.add({ info, models: [...current.models.values()] });
    });
  },
};
`,
};

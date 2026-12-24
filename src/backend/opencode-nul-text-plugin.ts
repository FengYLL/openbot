import { WITHOUT_NUL_SOURCE } from "./nul-text";
import type { OpenCodePlugin } from "./opencode-plugin";

const PLUGIN_ID = "openbot-nul-text";

export const OPENCODE_NUL_TEXT_PLUGIN: OpenCodePlugin = {
  id: PLUGIN_ID,
  source: `${WITHOUT_NUL_SOURCE}
const messageWithoutNul = (message) => {
  const content = withoutNul(message.content);
  return content === message.content
    ? message
    : Object.assign(Object.create(Object.getPrototypeOf(message)), message, { content });
};
export default {
  id: ${JSON.stringify(PLUGIN_ID)},
  async setup(context) {
    for (const request of ["context", "compaction", "generate"])
      await context.session.hook(request, (event) => {
        event.system = withoutNul(event.system);
        event.messages = event.messages.map(messageWithoutNul);
      });
  },
};
`,
};
